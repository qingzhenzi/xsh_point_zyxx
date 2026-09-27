import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg, canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { computeNextRun } from "@/lib/scheduler";
import { getTaskTimezone } from "@/lib/settings";
import { taskSchema, validateTaskTriggerAction, validateTaskRefs, buildTaskData, taskInclude, mergeTaskSlotIds, dedupeTaskTargets, attachTaskProxyNames } from "@/lib/task";

/** 任务详情 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const task = await prisma.scheduledTask.findUnique({ where: { id }, include: taskInclude });
    if (!task) return fail("任务不存在", 404);
    if (!task.orgId) return fail("系统级任务请在「系统设置 → 系统任务」中管理", 403);
    if (!(await canReadOrg(auth.user, task.orgId, ["org.task.manage"]))) return fail("无权查看该任务", 403);
    return ok((await attachTaskProxyNames([task]))[0]);
  } catch (e) {
    return handleError(e, "org/manage/task/[id]");
  }
}

/** 编辑任务（保存后重算下一次触发时间；执行记录不受影响） */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const task = await prisma.scheduledTask.findUnique({ where: { id }, include: { targets: true } });
    if (!task) return fail("任务不存在", 404);
    if (!task.orgId) return fail("系统级任务请在「系统设置 → 系统任务」中管理", 403);
    const body = (await req.json().catch(() => null)) ?? {};
    // 兼容：PATCH 未提交目标（targets 与 targetType 均缺省）时保持原目标不变，避免静默清空
    if (body.targets === undefined && body.targetType === undefined) {
      if (task.targets?.length && !task.targetUserId && !task.targetGroupId) {
        body.targets = task.targets; // 池任务（含单 member 的 targetType=user 聚合值）：从子表回填（多余字段被 schema strip）
      } else {
        body.targetType = task.targetType;
        body.targetUserId = task.targetUserId;
        body.targetGroupId = task.targetGroupId;
      }
    }
    // orgId 以 URL 资源为准（body 可省略）；其余字段全量提交
    const parsed = taskSchema.safeParse({ ...body, orgId: task.orgId });
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const data = parsed.data;
    const wr = await canWriteOrg(auth.user, task.orgId, "org.task.manage");
    const taskTz = await getTaskTimezone();
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

    const triggerError = validateTaskTriggerAction(data);
    if (triggerError) return fail(triggerError, 400);
    const refError = await validateTaskRefs(task.orgId, data);
    if (refError) return fail(refError, 400);

    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.scheduledTask.update({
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
            new Date(),
            taskTz
          ),
        },
      });
      if (data.actionType === "schedule") {
        // 多时段重建
        await tx.scheduledTaskSlot.deleteMany({ where: { taskId: id } });
        const slotIds = mergeTaskSlotIds(data);
        if (slotIds.length) {
          await tx.scheduledTaskSlot.createMany({
            data: slotIds.map((timeSlotId) => ({ taskId: id, timeSlotId })),
          });
        }
      }
      // 多目标池重建（提交 targets 时替换；未提交则保持不变）
      if (data.targets) {
        await tx.scheduledTaskTarget.deleteMany({ where: { taskId: id } });
        const rows = dedupeTaskTargets(data);
        if (rows.length) {
          await tx.scheduledTaskTarget.createMany({
            data: rows.map((t) => ({
              taskId: id,
              kind: t.kind,
              orgMemberId: t.kind === "member" ? t.orgMemberId ?? null : null,
              groupId: t.kind === "group" ? t.groupId ?? null : null,
              workTemplateId: t.workTemplateId || null,
              pointTemplateId: t.pointTemplateId || null,
              failPointTemplateId: t.failPointTemplateId || null,
            })),
          });
        }
      }
      return row;
    });
    const full = await prisma.scheduledTask.findUnique({ where: { id }, include: taskInclude });
    if (!full) return fail("任务不存在", 404);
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
    return ok((await attachTaskProxyNames([full]))[0]);
  } catch (e) {
    return handleError(e, "org/manage/task/[id]");
  }
}
