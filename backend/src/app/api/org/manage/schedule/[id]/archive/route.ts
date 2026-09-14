import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator } from "@/lib/audit";

const archiveSchema = z.object({
  active: z.boolean(),
  /** 归档时必填（≤100 字），恢复时忽略 */
  archiveReason: z.string().trim().max(100).optional(),
});

/** 归档/恢复日程（恢复清空归档原因；事件与申请不受影响） */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = archiveSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { active, archiveReason } = parsed.data;
    const { id } = await params;

    const schedule = await prisma.schedule.findUnique({ where: { id } });
    if (!schedule) return fail("日程不存在", 404);
    const wr = await canWriteOrg(auth.user, schedule.orgId, "org.schedule.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织
    if (!active && !archiveReason) return fail("归档必须填写归档原因", 400);

    const updated = await prisma.schedule.update({
      where: { id },
      data: {
        active,
        ...(active ? { archiveReason: null } : { archiveReason: archiveReason! }),
      },
      include: { orgMember: { select: { id: true, name: true, active: true } }, timeSlot: { select: { id: true, name: true } } },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: schedule.orgId,
      scope: "schedule",
      action: active ? "restore" : "archive",
      targetType: "日程",
      targetId: updated.id,
      targetLabel: updated.title,
      detail: { archiveReason: active ? null : archiveReason ?? null },
    });
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/schedule/[id]/archive");
  }
}
