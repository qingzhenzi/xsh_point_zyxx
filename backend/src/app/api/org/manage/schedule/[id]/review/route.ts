import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { buildScheduleSnapshot, issueTemplatePoints } from "@/lib/schedule";
import { notifyScheduleMarked } from "@/lib/notify";
import type { Prisma } from "@prisma/client";

const reviewSchema = z.object({
  /** 管理者直接标记的结论：done 完成 / failed 失败 */
  targetType: z.enum(["done", "failed"]),
  /** 覆盖模板分值（需在模板 min/max 范围内）；缺省按模板分值 */
  point: z.number().int().refine((v) => v !== 0, "积分不能为 0").optional(),
  /** 状态自定义内容 */
  content: z.string().trim().max(500).optional(),
});

/**
 * 管理者直接标记完成/失败。
 * 若该日程存在未决状态申请：回写审核结论（getActive=targetType、审核人、备注）并关闭申请，不再另建合并记录；
 * 否则自提自批：一次性创建申请 + 提交审核合并事件。
 * done → 按 target_template_point_id 发分（可覆盖，走模板范围校验）；
 * failed → 仅在标记失败时触发 fail_point_template_id；
 * 过期不在此流程内（仅前端展示，不改状态）。
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = reviewSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { targetType, point, content } = parsed.data;
    const { id } = await params;

    const schedule = await prisma.schedule.findUnique({ where: { id } });
    if (!schedule) return fail("日程不存在", 404);
    const wr = await canWriteOrg(auth.user, schedule.orgId, "org.schedule.review");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织
    if (!schedule.active) return fail("已归档日程不可操作", 400);
    if (schedule.status !== "pending") return fail("该日程已处理，不可重复操作", 400);

    const result = await prisma.$transaction(async (tx) => {
      // 0. 已有待审的成员申请 → 本次直审即审核：回写结论并关闭，不再另建合并记录
      const openRequests = await tx.scheduleChangeRequest.findMany({
        where: { scheduleId: id, status: "open" },
        select: { id: true },
      });
      let mergedEventId: string | null = null;
      let closedRequests = 0;
      if (openRequests.length) {
        await tx.scheduleChangeEvent.updateMany({
          where: { requestId: { in: openRequests.map((r) => r.id) }, active: true, getActive: null },
          data: {
            getActive: targetType,
            reviewerUserId: auth.user.id,
            reviewerName: auth.user.name,
            reviewContent: content ?? null,
          },
        });
        await tx.scheduleChangeRequest.updateMany({
          where: { id: { in: openRequests.map((r) => r.id) } },
          data: { status: "closed" },
        });
        closedRequests = openRequests.length;
      } else {
        // 1. 申请单（直接审核 → 立即关闭）
        const request = await tx.scheduleChangeRequest.create({
          data: { orgId: schedule.orgId, scheduleId: id, status: "closed" },
        });
        // 2. 提交 + 审核合并事件
        const merged = await tx.scheduleChangeEvent.create({
          data: {
            orgId: schedule.orgId,
            requestId: request.id,
            putActive: targetType,
            getActive: "done",
            reviewContent: content ?? null,
            point: point ?? null,
            submitterUserId: auth.user.id,
            submitterName: auth.user.name,
            reviewerUserId: auth.user.id,
            reviewerName: auth.user.name,
          },
        });
        mergedEventId = merged.id;
      }
      // 3. 落地日程状态 + 事件
      await tx.schedule.update({ where: { id }, data: { status: targetType } });
      const snapshot = await buildScheduleSnapshot(tx, schedule);
      await tx.scheduleEvent.create({
        data: {
          orgId: schedule.orgId,
          scheduleId: id,
          type: "status",
          title: schedule.title,
          content: schedule.content,
          timeSlotId: schedule.timeSlotId,
          orgMemberId: schedule.orgMemberId,
          workTemplateId: schedule.workTemplateId,
          pointTemplateId: schedule.pointTemplateId,
          failPointTemplateId: schedule.failPointTemplateId,
          expireTime: schedule.expireTime,
          status: targetType,
          statusNote: content ?? null,
          snapshot: snapshot as unknown as Prisma.InputJsonValue,
          operatorUserId: auth.user.id,
          operatorName: auth.user.name,
        },
      });
      // 4. 积分（走模板流程）
      let issued: { point: number; logId: string } | null = null;
      if (targetType === "done" && schedule.pointTemplateId) {
        issued = await issueTemplatePoints(tx, {
          orgId: schedule.orgId,
          orgMemberId: schedule.orgMemberId!,
          templateId: schedule.pointTemplateId,
          amountOverride: point ?? null,
          note: `日程完成：${schedule.title}`,
          timeSlotId: schedule.timeSlotId,
          operator: { id: auth.user.id, name: auth.user.name },
          notify: true,
        });
      } else if (targetType === "failed" && schedule.failPointTemplateId) {
        issued = await issueTemplatePoints(tx, {
          orgId: schedule.orgId,
          orgMemberId: schedule.orgMemberId!,
          templateId: schedule.failPointTemplateId,
          amountOverride: point ?? null,
          note: `日程失败：${schedule.title}`,
          timeSlotId: schedule.timeSlotId,
          operator: { id: auth.user.id, name: auth.user.name },
          notify: true,
        });
      }
      // 回写实际发放分：被审核的成员申请事件 / 自提自批合并事件
      if (mergedEventId) {
        await tx.scheduleChangeEvent.update({ where: { id: mergedEventId }, data: { issuedPoint: issued?.point ?? null } });
      } else if (closedRequests) {
        await tx.scheduleChangeEvent.updateMany({
          where: { requestId: { in: openRequests.map((r) => r.id) }, active: true, getActive: targetType },
          data: { issuedPoint: issued?.point ?? null },
        });
      }
      return { issuedPoint: issued?.point ?? null, closedRequests };
    });

    const updated = await prisma.schedule.findUnique({
      where: { id },
      include: {
        orgMember: { select: { id: true, name: true, active: true } },
        timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
        pointTemplate: { select: { id: true, name: true, point: true } },
        failPointTemplate: { select: { id: true, name: true, point: true } },
      },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: schedule.orgId,
      scope: "schedule",
      action: "review",
      targetType: "日程直审",
      targetId: schedule.id,
      targetLabel: schedule.title,
      detail: briefDetail({ targetType, point: point ?? null, issuedPoint: result.issuedPoint, content: content ?? null, closedRequests: result.closedRequests }),
    });
    // 邮件通知：日程被直接标记 → 目标成员绑定账号（积分变动通知已由 issueTemplatePoints 同事务入队）
    if (updated?.orgMember) {
      const target = await prisma.orgMember.findUnique({ where: { id: updated.orgMember.id }, select: { userId: true } });
      notifyScheduleMarked(target?.userId ?? null, schedule.title, targetType, result.issuedPoint, auth.user.name).catch(
        (err) => console.error("[notify] 直审标记邮件入队失败:", err)
      );
    }
    return ok({ schedule: updated, issuedPoint: result.issuedPoint, closedRequests: result.closedRequests });
  } catch (e) {
    return handleError(e, "org/manage/schedule/[id]/review");
  }
}
