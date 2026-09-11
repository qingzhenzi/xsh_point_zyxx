import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ok, fail, handleError } from "@/lib/response";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";

const completeSchema = z.object({
  /** 覆盖加分数（默认 = 绑定的积分模板分值）；仅在未绑模板或想调整时使用 */
  point: z.number().int().optional(),
  note: z.string().max(200).optional(),
});

/**
 * POST /org/manage/duty/[id]/complete 完成值日：
 * - 实际执行人 = actualUserId（临时替换后为顶班人）
 * - 绑定积分模板 → 产生积分流水（模板 + 时段 + 值日快照），余额随事务更新
 * - 未绑积分模板但显式传 point → 按传入分数产生流水
 * - 绑定工作模板 → 流水快照记录工作模板名（工作完成记录，可从流水追溯）
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const plan = await prisma.dutyPlan.findUnique({
      where: { id },
      include: {
        timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
        pointTemplate: { select: { id: true, name: true, point: true, active: true } },
        workTemplate: { select: { id: true, name: true } },
        orgUser: { select: { name: true } },
      },
    });
    if (!plan) return fail("值日安排不存在", 404);
    if (!(await canManageOrg(auth.user, plan.orgId))) return fail("无权操作该组织", 403);
    if (plan.status === "done") return fail("该值日已完成，请勿重复操作", 400);
    if (plan.status === "skipped") return fail("该值日已被移除，不可完成", 400);
    // pending 正常完成 / expired 允许补完成（过期记录保留，完成后转为 done）

    const body = await req.json().catch(() => ({}));
    const parsed = completeSchema.safeParse(body ?? {});
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "参数错误");
    const { point: pointOverride, note: noteOverride } = parsed.data;

    const actor = await prisma.orgUser.findFirst({ where: { id: plan.actualUserId, orgId: plan.orgId } });
    if (!actor) return fail("执行人不存在", 404);
    if (!actor.active) return fail("执行人已归档，无法完成值日", 400);

    // 分值：显式覆盖 > 绑定模板分 > 0（未绑模板则仅标记完成，不产生流水）
    const tpl = plan.pointTemplate;
    const delta = pointOverride ?? (tpl ? tpl.point : 0);
    const orgId = plan.orgId;

    // 快照所需的成员组信息（与 exec 一致）
    const groupMembers = await prisma.groupMember.findMany({
      where: { orgUserId: actor.id },
      include: {
        groupPreset: { select: { name: true } },
        workTemplate: { select: { name: true } },
      },
    });

    const result = await prisma.$transaction(async (tx) => {
      let logId: string | null = null;
      if (delta !== 0 || tpl) {
        const current = await tx.point.findUnique({ where: { orgUserId: actor.id } });
        const balance = current?.point ?? 0;
        const snapshot = {
          memberName: actor.name,
          groups: groupMembers.map((gm) => ({ name: gm.groupPreset.name, work: gm.workTemplate?.name ?? null })),
          ...(tpl && { templateName: tpl.name, templatePoint: tpl.point }),
          ...(plan.timeSlot && {
            timeSlotName: plan.timeSlot.name,
            ...(plan.timeSlot.startTime && plan.timeSlot.endTime && { timeSlotRange: `${plan.timeSlot.startTime}~${plan.timeSlot.endTime}` }),
          }),
          ...(plan.workTemplate && { dutyWorkName: plan.workTemplate.name }),
          duty: { planId: plan.id, date: plan.date },
          balanceBefore: balance,
          balanceAfter: balance + delta,
        };
        const note = noteOverride ?? `值日 ${plan.date}${plan.timeSlot ? ` ${plan.timeSlot.name}` : ""}${plan.workTemplate ? ` · ${plan.workTemplate.name}` : ""}`;
        const log = await tx.pointLog.create({
          data: {
            orgId,
            orgUserId: actor.id,
            point: delta,
            note,
            active: true,
            snapshot: snapshot as unknown as Prisma.InputJsonValue,
            ...(tpl && { pointTemplateId: tpl.id }),
            ...(plan.timeSlotId && { timeSlotId: plan.timeSlotId }),
          },
        });
        logId = log.id;
        await tx.point.upsert({
          where: { orgUserId: actor.id },
          create: { orgId, orgUserId: actor.id, point: delta },
          update: { point: { increment: delta } },
        });
      }
      return tx.dutyPlan.update({
        where: { id },
        data: { status: "done", doneAt: new Date(), ...(logId && { doneLogId: logId }) },
      });
    });

    return ok({ plan: result, point: delta, hasLog: !!result.doneLogId });
  } catch (e) {
    return handleError(e, "org/manage/duty/[id]/complete");
  }
}
