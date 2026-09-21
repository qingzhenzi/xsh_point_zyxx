import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { runTaskNow } from "@/lib/scheduler";

/** 手动立即执行一次任务（管理端测试/补发用；写入执行记录并滚动下一次触发时间） */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const task = await prisma.scheduledTask.findUnique({ where: { id } });
    if (!task) return fail("任务不存在", 404);
    if (!task.orgId) return fail("系统级任务请在「系统设置 → 系统任务」中管理", 403);
    const wr = await canWriteOrg(auth.user, task.orgId, "org.task.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织
    if (!task.active) return fail("已归档任务不可执行", 400);
    if (task.triggerType === "member_created") return fail("条件任务由新成员加入事件自动触发，无固定目标，不可手动执行", 400);

    const { run, nextRunAt } = await runTaskNow(id, { id: auth.user.id, name: auth.user.name });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: task.orgId,
      scope: "task",
      action: "run",
      targetType: "定时任务",
      targetId: task.id,
      targetLabel: task.name,
      detail: briefDetail({ ...(run.detail as Record<string, unknown> | null), runId: run.id, result: run.result, scheduledAt: run.scheduledAt, nextRunAt: nextRunAt?.toISOString() ?? null }),
    });
    return ok({ run, nextRunAt });
  } catch (e) {
    return handleError(e, "org/manage/task/[id]/run");
  }
}
