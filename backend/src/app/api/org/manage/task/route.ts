import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg, canWriteOrg } from "@/lib/org";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { computeNextRun } from "@/lib/scheduler";
import { getTaskTimezone } from "@/lib/settings";
import { taskSchema, validateTaskTriggerAction, validateTaskRefs, buildTaskData, taskInclude, mergeTaskSlotIds, dedupeTaskTargets, attachTaskProxyNames } from "@/lib/task";

/** 定时任务列表（active=false 查归档） */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);
    if (!(await canReadOrg(auth.user, orgId, ["org.task.manage"]))) return fail("无权操作该组织", 403);
    const archivedOnly = searchParams.get("active") === "false";

    const where = { orgId, ...(archivedOnly ? { active: false } : { active: true }) };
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
    return ok({ total, page, pageSize, list: await attachTaskProxyNames(list) });
  } catch (e) {
    return handleError(e, "org/manage/task");
  }
}

/** 创建定时任务（保存时即计算下一次触发时间） */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = taskSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const data = parsed.data;
    if (!data.orgId) return fail("缺少组织 id", 400); // 系统级任务走 /api/system/task
    const wr = await canWriteOrg(auth.user, data.orgId, "org.task.manage");
    const taskTz = await getTaskTimezone();
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

    const triggerError = validateTaskTriggerAction(data);
    if (triggerError) return fail(triggerError, 400);
    const refError = await validateTaskRefs(data.orgId, data);
    if (refError) return fail(refError, 400);

    // once 触发时间允许过去：nextRunAt=null 不自动执行，可手动执行（run-now）

    const task = await prisma.scheduledTask.create({
      data: {
        ...buildTaskData(data, data.orgId),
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
        ...(data.actionType === "schedule" && mergeTaskSlotIds(data).length && {
          slots: { create: mergeTaskSlotIds(data).map((timeSlotId) => ({ timeSlotId })) },
        }),
        ...(dedupeTaskTargets(data).length && {
          targets: {
            create: dedupeTaskTargets(data).map((t) => ({
              kind: t.kind,
              orgMemberId: t.kind === "member" ? t.orgMemberId ?? null : null,
              groupId: t.kind === "group" ? t.groupId ?? null : null,
              workTemplateId: t.workTemplateId || null,
              pointTemplateId: t.pointTemplateId || null,
              failPointTemplateId: t.failPointTemplateId || null,
            })),
          },
        }),
      },
      include: { ...taskInclude, _count: { select: { runs: true } } },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: task.orgId,
      scope: "task",
      action: "create",
      targetType: "定时任务",
      targetId: task.id,
      targetLabel: task.name,
      detail: briefDetail({ triggerType: task.triggerType, actionType: task.actionType, targetType: task.targetType, title: task.title, orgId: data.orgId, proxyCount: task.proxyMemberIds?.length || null }),
    });
    return ok((await attachTaskProxyNames([task]))[0], 201);
  } catch (e) {
    return handleError(e, "org/manage/task");
  }
}
