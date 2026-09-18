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

/** 归档/恢复任务执行记录（记录只可归档，不可删除） */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string; runId: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = archiveSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { active, archiveReason } = parsed.data;
    const { id, runId } = await params;

    const run = await prisma.scheduledTaskRun.findUnique({ where: { id: runId } });
    if (!run || run.taskId !== id) return fail("执行记录不存在", 404);
    if (!run.orgId) return fail("系统级任务请在「系统设置 → 系统任务」中管理", 403);
    const wr = await canWriteOrg(auth.user, run.orgId, "org.task.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织
    if (!active && !archiveReason) return fail("归档必须填写归档原因", 400);

    const updated = await prisma.scheduledTaskRun.update({
      where: { id: runId },
      data: { active, ...(active ? { archiveReason: null } : { archiveReason: archiveReason! }) },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: run.orgId,
      scope: "task",
      action: active ? "restore" : "archive",
      targetType: "任务执行记录",
      targetId: updated.id,
      detail: { archiveReason: active ? null : archiveReason ?? null, taskId: run.taskId },
    });
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/task/[id]/runs/[runId]");
  }
}
