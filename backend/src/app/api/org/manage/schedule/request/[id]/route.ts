import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator } from "@/lib/audit";

const archiveSchema = z.object({
  active: z.boolean(),
  archiveReason: z.string().trim().max(100).optional(),
});

/** 归档/恢复日程状态变化申请（恢复清空归档原因；已关闭的申请也可归档以便清理队列） */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = archiveSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { active, archiveReason } = parsed.data;
    const { id } = await params;

    const request = await prisma.scheduleChangeRequest.findUnique({ where: { id } });
    if (!request) return fail("申请不存在", 404);
    const wr = await canWriteOrg(auth.user, request.orgId, "org.schedule.review");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织
    if (!active && !archiveReason) return fail("归档必须填写归档原因", 400);

    const updated = await prisma.scheduleChangeRequest.update({
      where: { id },
      data: { active, ...(active ? { archiveReason: null } : { archiveReason: archiveReason! }) },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: request.orgId,
      scope: "scheduleRequest",
      action: active ? "restore" : "archive",
      targetType: "日程申请",
      targetId: updated.id,
      detail: { archiveReason: active ? null : archiveReason ?? null },
    });
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/schedule/request/[id]");
  }
}
