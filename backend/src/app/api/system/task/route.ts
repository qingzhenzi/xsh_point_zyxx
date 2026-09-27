import { prisma } from "@/lib/prisma";
import { requireAccess } from "@/lib/auth";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { computeNextRun } from "@/lib/scheduler";
import { getTaskTimezone } from "@/lib/settings";
import { taskSchema, validateTaskTriggerAction, validateTaskRefs, buildTaskData, taskInclude } from "@/lib/task";

/**
 * 系统级定时任务（orgId = null，仅超管可管理，动作仅支持 backup 邮件备份）：
 * GET  /api/system/task?page=&pageSize=&active= → 分页列表
 * POST /api/system/task  → 创建（body 不带 orgId / orgId=null）
 */
export async function GET(req: Request) {
  try {
    const auth = await requireAccess("system.config", "superadmin", "仅超级管理员可管理系统任务");
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const archivedOnly = searchParams.get("active") === "false";
    const where = { orgId: null, ...(archivedOnly ? { active: false } : { active: true }) };
    const { page, pageSize, skip, take } = getPagination(searchParams);
    const [total, list] = await Promise.all([
      prisma.scheduledTask.count({ where }),
      prisma.scheduledTask.findMany({
        where,
        include: { ...taskInclude, _count: { select: { runs: true } } },
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
    ]);
    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "system/task");
  }
}

export async function POST(req: Request) {
  try {
    const auth = await requireAccess("system.config", "superadmin", "仅超级管理员可创建系统任务");
    if (!auth.ok) return fail(auth.error, auth.status);
    const raw = (await req.json().catch(() => null)) ?? {};
    // 系统级任务：强制 orgId = null
    const parsed = taskSchema.safeParse({ ...raw, orgId: null });
    const taskTz = await getTaskTimezone();
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const data = parsed.data;
    if (data.actionType !== "backup") return fail("系统级任务仅支持「邮件备份」动作", 400);

    const triggerError = validateTaskTriggerAction(data);
    if (triggerError) return fail(triggerError, 400);
    const refError = await validateTaskRefs(null, data);
    if (refError) return fail(refError, 400);

    // once 触发时间允许过去：nextRunAt=null 不自动执行，可手动执行（run-now）

    const task = await prisma.scheduledTask.create({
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
      include: { ...taskInclude, _count: { select: { runs: true } } },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: null,
      scope: "task",
      action: "create",
      targetType: "系统任务",
      targetId: task.id,
      targetLabel: task.name,
      detail: briefDetail({ triggerType: task.triggerType, actionType: task.actionType, backupScope: task.backupScope, backupFormat: task.backupFormat }),
    });
    return ok(task);
  } catch (e) {
    return handleError(e, "system/task");
  }
}
