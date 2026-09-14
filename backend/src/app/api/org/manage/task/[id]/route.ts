import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg, canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { computeNextRun } from "@/lib/scheduler";
import { taskSchema, validateTaskTriggerAction, validateTaskRefs, buildTaskData, taskInclude } from "@/lib/task";

/** 任务详情 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const task = await prisma.scheduledTask.findUnique({ where: { id }, include: taskInclude });
    if (!task) return fail("任务不存在", 404);
    if (!(await canReadOrg(auth.user, task.orgId, ["org.task.manage"]))) return fail("无权查看该任务", 403);
    return ok(task);
  } catch (e) {
    return handleError(e, "org/manage/task/[id]");
  }
}

/** 编辑任务（保存后重算下一次触发时间；执行记录不受影响） */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = taskSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const data = parsed.data;
    const { id } = await params;

    const task = await prisma.scheduledTask.findUnique({ where: { id } });
    if (!task) return fail("任务不存在", 404);
    const wr = await canWriteOrg(auth.user, task.orgId, "org.task.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

    const triggerError = validateTaskTriggerAction(data);
    if (triggerError) return fail(triggerError, 400);
    const refError = await validateTaskRefs(task.orgId, data);
    if (refError) return fail(refError, 400);

    const updated = await prisma.scheduledTask.update({
      where: { id },
      data: {
        ...buildTaskData(data, task.orgId),
        nextRunAt: computeNextRun(
          {
            triggerType: data.triggerType,
            runTime: data.runTime,
            weekday: data.weekday,
            dayOfMonth: data.dayOfMonth,
            month: data.month,
            onceAt: data.onceAt ? new Date(data.onceAt) : null,
          },
          new Date()
        ),
      },
      include: taskInclude,
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: updated.orgId,
      scope: "task",
      action: "update",
      targetType: "定时任务",
      targetId: updated.id,
      targetLabel: updated.name,
      detail: briefDetail({ ...(data as Record<string, unknown>) }),
    });
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/task/[id]");
  }
}
