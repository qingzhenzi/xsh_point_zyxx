import { prisma } from "@/lib/prisma";
import { requireAccess } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { runTaskNow } from "@/lib/scheduler";

/** 手动立即执行一次系统级任务（测试/补发用；写入执行记录并滚动下一次触发时间） */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAccess("system.config", "superadmin", "仅超级管理员可执行系统任务");
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const task = await prisma.scheduledTask.findUnique({ where: { id } });
    if (!task) return fail("任务不存在", 404);
    if (task.orgId) return fail("组织级任务请在组织「定时任务」中执行", 403);
    if (!task.active) return fail("已归档任务不可执行", 400);
    if (task.triggerType === "member_created") return fail("条件任务不可手动执行", 400);

    const { run, nextRunAt } = await runTaskNow(id, { id: auth.user.id, name: auth.user.name });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: null,
      scope: "task",
      action: "run",
      targetType: "系统任务",
      targetId: task.id,
      targetLabel: task.name,
      detail: briefDetail({ ...(run.detail as Record<string, unknown> | null), runId: run.id, result: run.result, scheduledAt: run.scheduledAt, nextRunAt: nextRunAt?.toISOString() ?? null }),
    });
    return ok({ run, nextRunAt });
  } catch (e) {
    return handleError(e, "system/task/[id]/run");
  }
}
