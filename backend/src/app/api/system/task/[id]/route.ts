import { prisma } from "@/lib/prisma";
import { requireAccess } from "@/lib/auth";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { computeNextRun } from "@/lib/scheduler";
import { getTaskTimezone } from "@/lib/settings";
import { taskSchema, validateTaskTriggerAction, validateTaskRefs, buildTaskData, taskInclude } from "@/lib/task";

/** 系统级任务详情 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAccess("system.config", "superadmin", "仅超级管理员可查看系统任务");
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const task = await prisma.scheduledTask.findUnique({ where: { id }, include: taskInclude });
    if (!task) return fail("任务不存在", 404);
    if (task.orgId) return fail("组织级任务请在组织「定时任务」中查看", 403);
    return ok(task);
  } catch (e) {
    return handleError(e, "system/task/[id]");
  }
}

/** 编辑系统级任务（保存后重算下一次触发时间） */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAccess("system.config", "superadmin", "仅超级管理员可编辑系统任务");
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const task = await prisma.scheduledTask.findUnique({ where: { id } });
    if (!task) return fail("任务不存在", 404);
    if (task.orgId) return fail("组织级任务请在组织「定时任务」中管理", 403);

    const body = (await req.json().catch(() => null)) ?? {};
    const parsed = taskSchema.safeParse({ ...body, orgId: null });
    const taskTz = await getTaskTimezone();
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const data = parsed.data;
    if (data.actionType !== "backup") return fail("系统级任务仅支持「邮件备份」动作", 400);
    const triggerError = validateTaskTriggerAction(data);
    if (triggerError) return fail(triggerError, 400);
    const refError = await validateTaskRefs(null, data);
    if (refError) return fail(refError, 400);

    const updated = await prisma.scheduledTask.update({
      where: { id },
      data: {
        ...buildTaskData(data, null),
        nextRunAt: computeNextRun(
          {
            triggerType: data.triggerType,
            runTime: data.runTime,
            weekday: data.weekday,
            dayOfMonth: data.dayOfMonth,
            month: data.month,
            onceAt: data.onceAt ? new Date(data.onceAt) : null,
          },
          new Date(),
          taskTz
        ),
      },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: null,
      scope: "task",
      action: "update",
      targetType: "系统任务",
      targetId: updated.id,
      targetLabel: updated.name,
      detail: briefDetail({ ...(data as Record<string, unknown>) }),
    });
    const full = await prisma.scheduledTask.findUnique({ where: { id }, include: taskInclude });
    return ok(full);
  } catch (e) {
    return handleError(e, "system/task/[id]");
  }
}
