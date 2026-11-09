import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "./prisma";
import { BizError } from "./response";
import { notifyPointLogTx } from "./notify";
import { lockBalance } from "./pglock";
import { roundPoint } from "./point";

type Client = Prisma.TransactionClient | PrismaClient;

/** 日程内容（创建/修改/快照共用）；timeSlotIds = 多时段（主时段取第一个，同步写入 timeSlotId） */
export interface ScheduleContent {
  title: string;
  content?: string | null;
  timeSlotId?: string | null;
  timeSlotIds?: string[];
  orgMemberId?: string | null;
  workTemplateId?: string | null;
  pointTemplateId?: string | null;
  failPointTemplateId?: string | null;
  expireTime?: Date | null;
}

/**
 * 校验日程多时段归属与状态（不属于该组织/已归档则返回错误文案，否则返回 null）。
 * 去重后返回主时段 id（第一个）。
 */
export async function validateScheduleSlots(
  orgId: string,
  timeSlotIds: string[] | undefined | null
): Promise<{ error: string | null; mainTimeSlotId: string | null; uniqueIds: string[] }> {
  const ids = [...new Set((timeSlotIds ?? []).filter(Boolean))];
  if (!ids.length) return { error: null, mainTimeSlotId: null, uniqueIds: [] };
  const slots = await prisma.timeSlot.findMany({ where: { id: { in: ids }, orgId } });
  if (slots.length !== ids.length) return { error: "时段不存在", mainTimeSlotId: null, uniqueIds: ids };
  if (slots.some((s) => !s.active)) return { error: "所选时段已归档", mainTimeSlotId: null, uniqueIds: ids };
  return { error: null, mainTimeSlotId: ids[0], uniqueIds: ids };
}

/** 解析任务/创建目标为组织成员 id 列表（user 单人 / group 组内 active 成员 / all 全体 active 成员） */
export async function resolveTargetOrgMemberIds(
  orgId: string,
  targetType: string,
  targetUserId?: string | null,
  targetGroupId?: string | null
): Promise<string[]> {
  if (targetType === "user") {
    if (!targetUserId) return [];
    const u = await prisma.orgMember.findFirst({ where: { id: targetUserId, orgId }, select: { id: true } });
    return u ? [u.id] : [];
  }
  if (targetType === "group") {
    if (!targetGroupId) return [];
    const members = await prisma.groupMember.findMany({
      where: { groupId: targetGroupId, orgId, orgMember: { active: true } },
      select: { orgMemberId: true },
    });
    return [...new Set(members.map((m) => m.orgMemberId))];
  }
  if (targetType === "all") {
    const all = await prisma.orgMember.findMany({ where: { orgId, active: true }, select: { id: true } });
    return all.map((u) => u.id);
  }
  return [];
}

/** 任务目标行（含逐目标模板覆盖） */
export interface TaskTargetItem {
  kind: "member" | "group";
  orgMemberId?: string | null;
  groupId?: string | null;
  workTemplateId?: string | null;
  pointTemplateId?: string | null;
  failPointTemplateId?: string | null;
}

/**
 * 解析任务目标为成员列表（多目标池：固定成员 + 动态组展开，去重保序）。
 * targets 为空时回落旧单目标字段（targetType/user/group/all 兼容历史任务）。
 */
export async function resolveTaskTargets(
  orgId: string,
  task: {
    targetType?: string | null;
    targetUserId?: string | null;
    targetGroupId?: string | null;
    targets?: TaskTargetItem[];
  }
): Promise<{ orgMemberIds: string[]; overrides: Record<string, { workTemplateId?: string | null; pointTemplateId?: string | null; failPointTemplateId?: string | null }> }> {
  if (task.targets?.length) {
    const ids: string[] = [];
    const seen = new Set<string>();
    const overrides: Record<string, { workTemplateId?: string | null; pointTemplateId?: string | null; failPointTemplateId?: string | null }> = {};
    for (const t of task.targets) {
      if (t.kind === "member" && t.orgMemberId) {
        const u = await prisma.orgMember.findFirst({ where: { id: t.orgMemberId, orgId, active: true }, select: { id: true } });
        if (u && !seen.has(u.id)) {
          seen.add(u.id);
          ids.push(u.id);
          if (t.workTemplateId || t.pointTemplateId || t.failPointTemplateId) {
            overrides[u.id] = {
              workTemplateId: t.workTemplateId || null,
              pointTemplateId: t.pointTemplateId || null,
              failPointTemplateId: t.failPointTemplateId || null,
            };
          }
        }
      } else if (t.kind === "group" && t.groupId) {
        const members = await prisma.groupMember.findMany({
          where: { groupId: t.groupId, orgId, orgMember: { active: true } },
          select: { orgMemberId: true },
        });
        for (const m of members) {
          if (!seen.has(m.orgMemberId)) {
            seen.add(m.orgMemberId);
            ids.push(m.orgMemberId);
          }
        }
      }
    }
    return { orgMemberIds: ids, overrides };
  }
  return { orgMemberIds: await resolveTargetOrgMemberIds(orgId, task.targetType ?? "", task.targetUserId, task.targetGroupId), overrides: {} };
}

/**
 * 校验日程关联字段归属与状态（不属于该组织/已归档则返回错误文案，否则返回 null）。
 * checkActive=true 时额外要求模板/时段处于启用中。
 */
export async function validateScheduleRefs(
  orgId: string,
  refs: {
    timeSlotId?: string | null;
    workTemplateId?: string | null;
    pointTemplateId?: string | null;
    failPointTemplateId?: string | null;
  },
  opts?: { checkActive?: boolean }
): Promise<string | null> {
  const active = opts?.checkActive ?? true;
  if (refs.timeSlotId) {
    const slot = await prisma.timeSlot.findFirst({ where: { id: refs.timeSlotId, orgId } });
    if (!slot) return "时段不存在";
    if (active && !slot.active) return "时段已归档";
  }
  if (refs.workTemplateId) {
    const work = await prisma.workTemplate.findFirst({ where: { id: refs.workTemplateId, orgId } });
    if (!work) return "工作模板不存在";
    if (active && !work.active) return "工作模板已归档";
  }
  for (const [key, label] of [
    ["pointTemplateId", "奖励积分模板"],
    ["failPointTemplateId", "失败积分模板"],
  ] as const) {
    const id = refs[key];
    if (!id) continue;
    const tpl = await prisma.pointTemplate.findFirst({ where: { id, orgId } });
    if (!tpl) return `${label}不存在`;
    if (active && !tpl.active) return `${label}已归档`;
  }
  return null;
}

/** 收集日程展示快照（成员/时段/模板名，审计不受后续改名影响） */
export async function buildScheduleSnapshot(
  client: Client,
  data: {
    orgMemberId?: string | null;
    timeSlotId?: string | null;
    workTemplateId?: string | null;
    pointTemplateId?: string | null;
    failPointTemplateId?: string | null;
  }
) {
  const [user, slot, work, tpl, failTpl] = await Promise.all([
    data.orgMemberId
      ? client.orgMember.findFirst({ where: { id: data.orgMemberId }, select: { name: true } })
      : Promise.resolve(null),
    data.timeSlotId
      ? client.timeSlot.findFirst({ where: { id: data.timeSlotId }, select: { name: true, startTime: true, endTime: true } })
      : Promise.resolve(null),
    data.workTemplateId
      ? client.workTemplate.findFirst({ where: { id: data.workTemplateId }, select: { name: true } })
      : Promise.resolve(null),
    data.pointTemplateId
      ? client.pointTemplate.findFirst({ where: { id: data.pointTemplateId }, select: { name: true, point: true } })
      : Promise.resolve(null),
    data.failPointTemplateId
      ? client.pointTemplate.findFirst({ where: { id: data.failPointTemplateId }, select: { name: true, point: true } })
      : Promise.resolve(null),
  ]);
  return {
    memberName: user?.name ?? null,
    timeSlotName: slot?.name ?? null,
    timeSlotRange: slot?.startTime && slot?.endTime ? `${slot.startTime}~${slot.endTime}` : null,
    workTemplateName: work?.name ?? null,
    pointTemplateName: tpl?.name ?? null,
    pointTemplatePoint: tpl?.point ?? null,
    failPointTemplateName: failTpl?.name ?? null,
    failPointTemplatePoint: failTpl?.point ?? null,
  };
}

/** 收集日程多时段名称快照（供事件 slots 字段展示，不受后续改名影响） */
export async function buildSlotsSnapshot(
  client: Client,
  timeSlotIds: string[]
): Promise<{ timeSlotId: string; name: string; range: string | null }[]> {
  if (!timeSlotIds.length) return [];
  const slots = await client.timeSlot.findMany({
    where: { id: { in: timeSlotIds } },
    select: { id: true, name: true, startTime: true, endTime: true },
  });
  const byId = new Map(slots.map((s) => [s.id, s]));
  return timeSlotIds
    .map((id) => byId.get(id))
    .filter((s): s is NonNullable<typeof s> => !!s)
    .map((s) => ({
      timeSlotId: s.id,
      name: s.name,
      range: s.startTime && s.endTime ? `${s.startTime}~${s.endTime}` : null,
    }));
}

/**
 * 为一批成员创建日程 + 基础 pending 事件（应在事务内调用）。
 * 目标成员已提前解析（组/全体展开由调用方完成）。
 * memberOverrides：逐成员模板覆盖（空 = 跟随全局 content 配置）。
 */
export async function createSchedulesWithEvents(
  client: Client,
  args: {
    orgId: string;
    orgMemberIds: string[];
    content: ScheduleContent;
    /** 逐成员模板覆盖（多选池中个别成员独立配置奖励/工作模板） */
    memberOverrides?: Record<string, { workTemplateId?: string | null; pointTemplateId?: string | null; failPointTemplateId?: string | null }>;
    /** create 手动创建 / task 定时任务生成 */
    eventType?: "create" | "task";
    /** 批次 id：追加成员到既有“组日程”时传入；缺省时多成员创建自动生成新批次 */
    batchId?: string | null;
    operatorUserId?: string | null;
    operatorName?: string | null;
  }
): Promise<string[]> {
  // 多时段：合并单个/多选并去重，主时段 = 第一个（兼容旧展示字段 timeSlotId）
  const slotIds = [...new Set([...(args.content.timeSlotIds ?? []), ...(args.content.timeSlotId ? [args.content.timeSlotId] : [])].filter(Boolean))];
  const slotsSnapshot = await buildSlotsSnapshot(client, slotIds);
  // 批次 id：显式传入（追加成员）优先；多成员创建自动生成，单成员不设批次
  const batchId = args.batchId?.trim() || (args.orgMemberIds.length > 1 ? randomUUID() : null);
  const created: string[] = [];
  for (const orgMemberId of args.orgMemberIds) {
    const ov = args.memberOverrides?.[orgMemberId] ?? {};
    const effWork = ov.workTemplateId ?? args.content.workTemplateId ?? null;
    const effPoint = ov.pointTemplateId ?? args.content.pointTemplateId ?? null;
    const effFail = ov.failPointTemplateId ?? args.content.failPointTemplateId ?? null;
    const schedule = await client.schedule.create({
      data: {
        orgId: args.orgId,
        title: args.content.title,
        content: args.content.content ?? null,
        timeSlotId: slotIds[0] ?? null,
        orgMemberId,
        batchId,
        workTemplateId: effWork,
        pointTemplateId: effPoint,
        failPointTemplateId: effFail,
        expireTime: args.content.expireTime ?? null,
        status: "pending",
        ...(slotIds.length && {
          slots: { create: slotIds.map((timeSlotId) => ({ orgId: args.orgId, timeSlotId })) },
        }),
      },
    });
    const snapshot = await buildScheduleSnapshot(client, { ...args.content, timeSlotId: slotIds[0] ?? null, orgMemberId, workTemplateId: effWork, pointTemplateId: effPoint, failPointTemplateId: effFail });
    await client.scheduleEvent.create({
      data: {
        orgId: args.orgId,
        scheduleId: schedule.id,
        type: args.eventType ?? "create",
        title: args.content.title,
        content: args.content.content ?? null,
        timeSlotId: slotIds[0] ?? null,
        orgMemberId,
        workTemplateId: effWork,
        pointTemplateId: effPoint,
        failPointTemplateId: effFail,
        expireTime: args.content.expireTime ?? null,
        status: "pending",
        snapshot: snapshot as unknown as Prisma.InputJsonValue,
        ...(slotsSnapshot.length && { slots: slotsSnapshot as unknown as Prisma.InputJsonValue }),
        operatorUserId: args.operatorUserId ?? null,
        operatorName: args.operatorName ?? null,
      },
    });
    created.push(schedule.id);
  }
  return created;
}

/**
 * 按模板发放积分（走模板流程：流水带模板/时段/组快照，余额同步）。
 * amountOverride 覆盖模板分值：范围分模板（min/max 有任一）需在范围内；
 * 固定分模板（min/max 均为空）不允许覆盖为其他分值。
 * 应在事务内调用；失败抛错回滚。
 */
export async function issueTemplatePoints(
  client: Client,
  args: {
    orgId: string;
    orgMemberId: string;
    templateId: string;
    amountOverride?: number | null;
    note?: string | null;
    /** 业务发生日期（考勤=打卡日、日程=提交日等；空 = 入账时间） */
    logDate?: Date | null;
    timeSlotId?: string | null;
    /** 操作人（用户 or 系统），写入流水快照供审计展示 */
    operator?: { id?: string | null; name?: string | null } | null;
    /** 通知开关：传 true 则向成员账号入队「积分变动」邮件（mailJob 与流水同事务） */
    notify?: boolean;
  }
): Promise<{ point: number; logId: string }> {
  const tpl = await client.pointTemplate.findFirst({ where: { id: args.templateId, orgId: args.orgId } });
  if (!tpl) throw new BizError("积分模板不存在");
  if (!tpl.active) throw new BizError("积分模板已归档，无法发放");
  const delta = args.amountOverride ?? tpl.point;
  if (tpl.minPoint == null && tpl.maxPoint == null) {
    // 固定分模板：分值由模板唯一确定，不允许覆盖
    if (args.amountOverride != null && args.amountOverride !== tpl.point) {
      throw new BizError(`模板「${tpl.name}」为固定分模板（${tpl.point} 分），不允许覆盖为其他分值`);
    }
  } else {
    if (tpl.minPoint != null && delta < tpl.minPoint) throw new BizError(`分值 ${delta} 低于模板下限 ${tpl.minPoint}`);
    if (tpl.maxPoint != null && delta > tpl.maxPoint) throw new BizError(`分值 ${delta} 超过模板上限 ${tpl.maxPoint}`);
  }

  const orgMember = await client.orgMember.findFirst({ where: { id: args.orgMemberId, orgId: args.orgId } });
  if (!orgMember) throw new BizError("组织成员不存在");
  if (!orgMember.active) throw new BizError("成员已归档，无法发放积分");

  // 快照：成员当时的组及组内工作（含已归档组，记录历史事实）
  const groupMembers = await client.groupMember.findMany({
    where: { orgMemberId: args.orgMemberId },
    include: { groupPreset: { select: { name: true } }, workTemplate: { select: { name: true } } },
  });
  const slot = args.timeSlotId
    ? await client.timeSlot.findFirst({ where: { id: args.timeSlotId }, select: { name: true, startTime: true, endTime: true } })
    : null;

  // 余额以流水为准：先按成员加锁（与发分/归档路径互斥，PG 并发安全），再聚合 SUM(active 流水)（不含本次），写流水、覆盖式回写余额
  await lockBalance(client, args.orgMemberId);
  const sumAgg = await client.pointLog.aggregate({
    _sum: { point: true },
    where: { orgMemberId: args.orgMemberId, active: true },
  });
  const balance = roundPoint(sumAgg._sum.point ?? 0);
  const snapshot = {
    memberName: orgMember.name,
    groups: groupMembers.map((gm) => ({ name: gm.groupPreset.name, work: gm.workTemplate?.name ?? null })),
    templateName: tpl.name,
    templatePoint: tpl.point,
    ...(slot && {
      timeSlotName: slot.name,
      ...(slot.startTime && slot.endTime && { timeSlotRange: `${slot.startTime}~${slot.endTime}` }),
    }),
    balanceBefore: balance,
    balanceAfter: roundPoint(balance + delta),
    ...(args.operator && { operator: { id: args.operator.id ?? null, name: args.operator.name ?? null } }),
  };
  const log = await client.pointLog.create({
    data: {
      orgId: args.orgId,
      orgMemberId: args.orgMemberId,
      point: delta,
      note: args.note ?? null,
      ...(args.logDate && { logDate: args.logDate }),
      active: true,
      snapshot: snapshot as unknown as Prisma.InputJsonValue,
      pointTemplateId: tpl.id,
      ...(args.timeSlotId && { timeSlotId: args.timeSlotId }),
    },
  });
  const newBalance = roundPoint(balance + delta);
  await client.point.upsert({
    where: { orgMemberId: args.orgMemberId },
    create: { orgId: args.orgId, orgMemberId: args.orgMemberId, point: newBalance },
    update: { point: newBalance },
  });
  // 积分变动通知（与流水同事务入队；订阅开关/免打扰在 notify 内处理；失败不阻断发分）
  if (args.notify) {
    await notifyPointLogTx(client, {
      orgId: args.orgId,
      orgMemberId: args.orgMemberId,
      point: delta,
      note: args.note ?? null,
      templateName: tpl.name,
      slotName: slot?.name ?? null,
      logDate: args.logDate ?? null,
      balanceBefore: balance,
      balanceAfter: newBalance,
      operatorName: args.operator?.name ?? null,
    });
  }
  return { point: delta, logId: log.id };
}

/**
 * 附加「被驳回待重提」标记：进行中的日程存在未决申请，
 * 且该申请最新一条有效事件已被驳回（getActive=failed）。
 * 仅做展示（列表行 openRejected 字段），不改变日程本身状态。
 */
/** 待审申请状态：openAwaiting = 最新事件待审核；openRejected = 最新事件被驳回；openRequestId = 受理中申请单 id */
export async function attachOpenRequestState<T extends { id: string; status: string }>(
  rows: T[]
): Promise<(T & { openAwaiting: boolean; openRejected: boolean; openRequestId: string | null; pendingSlotIds: string[] })[]> {
  const pendingIds = rows.filter((r) => r.status === "pending").map((r) => r.id);
  if (!pendingIds.length)
    return rows.map((r) => ({ ...r, openAwaiting: false, openRejected: false, openRequestId: null, pendingSlotIds: [] }));
  const opens = await prisma.scheduleChangeRequest.findMany({
    where: { scheduleId: { in: pendingIds }, status: "open", active: true },
    select: {
      id: true,
      scheduleId: true,
      events: {
        where: { active: true },
        orderBy: { createdAt: "desc" },
        select: { getActive: true, scheduleSlotId: true },
      },
    },
  });
  return rows.map((r) => {
    const open = opens.find((o) => o.scheduleId === r.id);
    const pendingEvents = open?.events.filter((e) => e.getActive === null) ?? [];
    const lastEvent = open?.events[0];
    return {
      ...r,
      openAwaiting: pendingEvents.length > 0,
      openRejected: lastEvent?.getActive === "failed",
      openRequestId: open?.id ?? null,
      // 时段级待审核集合：多时段日程中仅这些时段被锁，其余时段可单独打卡
      pendingSlotIds: [...new Set(pendingEvents.map((e) => e.scheduleSlotId).filter((v): v is string => !!v))],
    };
  });
}

/**
 * 日程时段发分防重检查：每个时段最多一次奖励 + 一次负奖励。
 * kind=done → 奖励；failed → 负奖励。已在事务内调用（依赖行锁/串行）。
 */
export async function assertSlotIssueable(
  slot: { rewardIssuedAt: Date | null; punishIssuedAt: Date | null },
  kind: "done" | "failed"
): Promise<void> {
  if (kind === "done" && slot.rewardIssuedAt) throw new BizError("该时段已发放过奖励分，不可重复发放");
  if (kind === "failed" && slot.punishIssuedAt) throw new BizError("该时段已发放过负奖励分，不可重复发放");
}

/**
 * 全部时段已有结论（奖励或负奖励任一已发）→ 日程整体置 done。
 * 无时段日程不适用（由调用方保持原逻辑）。
 */
export async function maybeCompleteSchedule(client: Client, scheduleId: string): Promise<boolean> {
  const slots = await client.scheduleSlot.findMany({ where: { scheduleId } });
  if (!slots.length) return false;
  const allConcluded = slots.every((s) => s.rewardIssuedAt || s.punishIssuedAt);
  if (allConcluded) {
    await client.schedule.update({ where: { id: scheduleId }, data: { status: "done" } });
    return true;
  }
  return false;
}
