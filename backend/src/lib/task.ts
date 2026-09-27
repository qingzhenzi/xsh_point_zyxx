import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { validateScheduleRefs } from "@/lib/schedule";

/** 触发时刻归一化：全角冒号/前后空格/单数字小时/带秒 → HH:MM；无法解析则原样返回交由 regex 报错 */
function normalizeRunTime(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const s = v.trim().replace(/：/g, ":");
  const m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (!m) return s;
  return `${m[1].padStart(2, "0")}:${m[2]}`;
}

/** 定时/条件任务创建/编辑共用 schema（orgId 空 = 系统级任务，仅超管） */
export const taskSchema = z.object({
  orgId: z.string().min(1).nullish(),
  name: z.string().trim().min(1, "请输入任务名称").max(50),
  /** once 特定时间 / daily 每天 / weekly 每周 / monthly 每月 / yearly 每年 / member_created 条件：新成员加入时 */
  triggerType: z.enum(["once", "daily", "weekly", "monthly", "yearly", "member_created"]),
  /** 触发时刻 HH:MM（once 可空；兼容全角冒号/单数字小时/带秒） */
  runTime: z.preprocess(normalizeRunTime, z.string().regex(/^\d{2}:\d{2}$/, "触发时刻格式为 HH:MM").nullish()),
  /** weekly：0=周日 … 6=周六 */
  weekday: z.number().int().min(0).max(6).nullish(),
  /** monthly/yearly：几号（1-31，超出按当月最后一天） */
  dayOfMonth: z.number().int().min(1).max(31).nullish(),
  /** yearly：几月（1-12） */
  month: z.number().int().min(1).max(12).nullish(),
  /** once：具体触发时间（ISO 字符串） */
  onceAt: z.string().nullish(),
  /** schedule 创建日程 / point 发放积分 / backup 邮件备份导出 */
  actionType: z.enum(["schedule", "point", "backup"]),
  /** 旧单目标（兼容）：user 指定成员 / group 指定组（展开）/ all 全体 active 成员；与 targets 二选一 */
  targetType: z.enum(["user", "group", "all"]).nullish(),
  targetUserId: z.string().nullish(),
  targetGroupId: z.string().nullish(),
  /** 多目标池：固定成员 + 动态组混合（组执行时展开）；kind=member 时 orgMemberId 必填，kind=group 时 groupId 必填 */
  targets: z
    .array(
      z.object({
        kind: z.enum(["member", "group"]),
        orgMemberId: z.string().nullish(),
        groupId: z.string().nullish(),
        /** 逐目标模板覆盖（空 = 跟随任务全局） */
        workTemplateId: z.string().nullish(),
        pointTemplateId: z.string().nullish(),
        failPointTemplateId: z.string().nullish(),
      })
    )
    .nullish(),
  // ---- 建日程内容（actionType=schedule）----
  title: z.string().trim().max(100).nullish(),
  content: z.string().trim().max(2000).nullish(),
  /** 主时段（兼容单时段；与 timeSlotIds 合并去重） */
  timeSlotId: z.string().nullish(),
  /** 多时段：生成日程包含多个时段，每时段独立发奖励/负奖励各一次 */
  timeSlotIds: z.array(z.string()).nullish(),
  workTemplateId: z.string().nullish(),
  pointTemplateId: z.string().nullish(),
  failPointTemplateId: z.string().nullish(),
  /** actionType=point：实际发放分值（空 = 模板默认分；0 合法 = 仅记录；执行时按模板范围强校验） */
  point: z.number().int().nullish(),
  /** 生成日程的过期时长（触发后 N 小时过期） */
  expireHours: z.number().int().min(1).max(8760).nullish(),
  /** actionType=schedule：触发生成的日程统一写入的代打卡授权（多个组织成员 id；可选，最多 50 人） */
  proxyMemberIds: z.array(z.string()).max(50, "代打卡人最多 50 人").nullish(),
  // ---- 邮件备份内容（actionType=backup）----
  /** all 全部 / org 指定组织 / users 系统用户 / public 公共统计 / archive 存档 */
  backupScope: z.enum(["all", "org", "users", "public", "archive"]).nullish(),
  /** xlsx / json / csv */
  backupFormat: z.enum(["xlsx", "json", "csv"]).nullish(),
  /** scope=org 时的目标组织 id */
  backupOrgId: z.string().nullish(),
  /** format=csv 时的数据集表名 */
  backupDataset: z.string().nullish(),
  /** 备份收件范围：system / org / both */
  backupTargetScope: z.enum(["system", "org", "both"]).nullish(),
});

export type TaskInput = z.infer<typeof taskSchema>;

/** 组织级备份任务允许的范围（与 backup.ts 的 ORG_BACKUP_SCOPES 一致；避免循环引用在此内联） */
const ORG_TASK_BACKUP_SCOPES = ["org", "archive", "public"];

/** 按触发类型/动作类型补全校验，返回错误文案或 null */
export function validateTaskTriggerAction(data: TaskInput): string | null {
  // 系统级任务（orgId 空）仅允许备份动作：日程/积分动作均依赖组织上下文（成员/模板）
  if (!data.orgId && data.actionType !== "backup") return "系统级任务仅支持“邮件备份”动作";
  // 备份任务：不支持条件触发；需指定范围与格式
  if (data.actionType === "backup") {
    if (data.triggerType === "member_created") return "备份任务不支持“新成员加入”条件触发";
    if (!data.backupScope) return "请选择备份范围";
    if (!data.backupFormat) return "请选择备份文件格式";
    if (data.backupScope === "org" && !data.orgId && !data.backupOrgId) return "备份范围为组织时请选择目标组织";
    if (data.backupFormat === "csv" && !data.backupDataset) return "CSV 格式请选择数据集";
    if (data.backupTargetScope && !["system", "org", "both"].includes(data.backupTargetScope)) return "无效的收件范围";
    return null;
  }
  // 条件任务：新成员加入时触发，无时刻/星期等时间配置，目标 = 触发时新加入的成员
  if (data.triggerType === "member_created") {
    if (data.actionType === "schedule" && !data.title) return "请填写生成的日程标题";
    if (data.actionType === "point" && !data.pointTemplateId) return "请选择积分模板";
    return null;
  }
  if (data.triggerType !== "once" && !data.runTime) return "请填写触发时刻";
  if (data.triggerType === "once") {
    if (!data.onceAt) return "请填写触发时间";
    const d = new Date(data.onceAt);
    if (isNaN(d.getTime())) return "触发时间格式无效";
  }
  if (data.triggerType === "weekly" && data.weekday == null) return "请选择星期";
  if (data.triggerType === "monthly" && data.dayOfMonth == null) return "请选择日期";
  if (data.triggerType === "yearly") {
    if (data.month == null) return "请选择月份";
    if (data.dayOfMonth == null) return "请选择日期";
  }
  if (data.actionType === "schedule" && !data.title) return "请填写生成的日程标题";
  if (data.actionType === "point") {
    const hasOverride = !!data.targets?.some((t) => t.pointTemplateId);
    if (!data.pointTemplateId && !hasOverride) return "请选择积分模板";
  }
  if (data.targets?.length) {
    for (const t of data.targets) {
      if (t.kind === "member" && !t.orgMemberId) return "多选池中存在未指定成员的目标";
      if (t.kind === "group" && !t.groupId) return "多选池中存在未指定组的目标";
    }
  } else if (!data.targetType) {
    return "请选择目标成员/组或全体";
  } else {
    if (data.targetType === "user" && !data.targetUserId) return "请选择目标成员";
    if (data.targetType === "group" && !data.targetGroupId) return "请选择目标组";
  }
  return null;
}

/** 校验任务目标与引用归属，返回错误文案或 null */
export async function validateTaskRefs(orgId: string | null, data: TaskInput): Promise<string | null> {
  // 备份任务：校验目标组织与数据集，无需成员/模板/时段校验
  if (data.actionType === "backup") {
    // 组织级任务权限边界：不可备份全站/系统用户；备份范围 org 时只能备自己
    if (orgId) {
      if (!ORG_TASK_BACKUP_SCOPES.includes(data.backupScope ?? ""))
        return "组织级任务仅支持备份范围：本组织 / 存档数据 / 公共统计";
      if (data.backupScope === "org" && data.backupOrgId && data.backupOrgId !== orgId)
        return "组织任务只能备份本组织数据";
    }
    if (data.backupScope === "org" && data.backupOrgId) {
      const org = await prisma.org.findUnique({ where: { id: data.backupOrgId }, select: { id: true, active: true } });
      if (!org) return "备份目标组织不存在";
      if (!org.active) return "备份目标组织已归档";
    }
    if (data.backupFormat === "csv" && data.backupDataset) {
      const { DATASET_CATALOG } = await import("@/lib/export");
      const def = DATASET_CATALOG[data.backupDataset];
      if (!def) return "数据集不存在";
      const scope = data.backupScope ?? "all";
      if (!def.scopes.includes(scope as "all" | "org" | "users" | "public" | "archive")) return `数据集 ${def.title} 不支持备份范围 ${scope}`;
    }
    return null;
  }
  if (!orgId) return "无效的任务归属";
  // 条件任务：目标 = 触发时新加入的成员，无需校验目标；时段/模板引用照常校验
  if (data.triggerType !== "member_created") {
    if (data.targets?.length) {
      const memberIds = data.targets.filter((t) => t.kind === "member" && t.orgMemberId).map((t) => t.orgMemberId!);
      if (memberIds.length) {
        const found = await prisma.orgMember.findMany({ where: { id: { in: memberIds }, orgId }, select: { id: true, active: true } });
        if (found.length !== memberIds.length) return "目标成员不存在";
        if (found.some((u) => !u.active)) return "目标成员已归档";
      }
      const groupIds = data.targets.filter((t) => t.kind === "group" && t.groupId).map((t) => t.groupId!);
      if (groupIds.length) {
        const found = await prisma.groupPreset.count({ where: { id: { in: groupIds }, orgId } });
        if (found !== groupIds.length) return "目标组不存在";
      }
      // 逐目标模板覆盖校验
      const workOv = [...new Set(data.targets.filter((t) => t.workTemplateId).map((t) => t.workTemplateId!))];
      const pointOv = [...new Set(data.targets.flatMap((t) => [t.pointTemplateId, t.failPointTemplateId].filter(Boolean) as string[]))];
      if (workOv.length) {
        const cnt = await prisma.workTemplate.count({ where: { id: { in: workOv }, orgId } });
        if (cnt !== workOv.length) return "覆盖工作模板不存在";
      }
      if (pointOv.length) {
        const cnt = await prisma.pointTemplate.count({ where: { id: { in: pointOv }, orgId } });
        if (cnt !== pointOv.length) return "覆盖积分模板不存在";
      }
    } else {
      if (data.targetType === "user" && data.targetUserId) {
        const u = await prisma.orgMember.findFirst({ where: { id: data.targetUserId, orgId } });
        if (!u) return "目标成员不存在";
        if (!u.active) return "目标成员已归档";
      }
      if (data.targetType === "group" && data.targetGroupId) {
        const g = await prisma.groupPreset.findFirst({ where: { id: data.targetGroupId, orgId } });
        if (!g) return "目标组不存在";
      }
    }
  }
  // 多时段校验（含单个 timeSlotId 兼容）
  const slotIds = [...new Set([...(data.timeSlotIds ?? []), ...(data.timeSlotId ? [data.timeSlotId] : [])].filter(Boolean))];
  if (slotIds.length) {
    const slots = await prisma.timeSlot.findMany({ where: { id: { in: slotIds }, orgId } });
    if (slots.length !== slotIds.length) return "时段不存在";
    if (slots.some((s) => !s.active)) return "所选时段已归档";
  }
  // 实际分 × 任务级模板范围校验（逐目标覆盖模板的组合在执行时由 issueTemplatePoints 强校验，单人失败不影响他人）
  if (data.actionType === "point" && data.point != null && data.pointTemplateId) {
    const tpl = await prisma.pointTemplate.findFirst({
      where: { id: data.pointTemplateId, orgId },
      select: { name: true, point: true, minPoint: true, maxPoint: true },
    });
    if (tpl) {
      if (tpl.minPoint == null && tpl.maxPoint == null) {
        if (data.point !== tpl.point) return `模板「${tpl.name}」为固定分模板（${tpl.point} 分），实际分需与模板一致或留空`;
      } else {
        if (tpl.minPoint != null && data.point < tpl.minPoint) return `实际分低于模板「${tpl.name}」下限 ${tpl.minPoint}`;
        if (tpl.maxPoint != null && data.point > tpl.maxPoint) return `实际分超过模板「${tpl.name}」上限 ${tpl.maxPoint}`;
      }
    }
  }
  // 代打卡人校验（仅创建日程任务）：需为本组织启用中成员
  if (orgId && data.actionType === "schedule" && data.proxyMemberIds?.length) {
    const proxyIds = [...new Set(data.proxyMemberIds)];
    const proxyFound = await prisma.orgMember.findMany({ where: { id: { in: proxyIds }, orgId, active: true }, select: { id: true } });
    if (proxyFound.length !== proxyIds.length) return "代打卡人不存在或已归档";
  }
  return validateScheduleRefs(orgId, {
    workTemplateId: data.workTemplateId,
    pointTemplateId: data.pointTemplateId,
    failPointTemplateId: data.failPointTemplateId,
  });
}

/** 由校验后的输入组装落库字段（触发无关字段置空）；多目标池时 targetType 存聚合值（user/group/mixed）供列表展示 */
export function buildTaskData(data: TaskInput, orgId: string | null) {
  const onceAt = data.triggerType === "once" && data.onceAt ? new Date(data.onceAt) : null;
  // 备份任务：落库备份字段，清空日程/积分字段
  if (data.actionType === "backup") {
    return {
      orgId,
      name: data.name,
      triggerType: data.triggerType,
      runTime: data.triggerType === "once" ? null : data.runTime ?? null,
      weekday: data.triggerType === "weekly" ? data.weekday ?? null : null,
      dayOfMonth: ["monthly", "yearly"].includes(data.triggerType) ? data.dayOfMonth ?? null : null,
      month: data.triggerType === "yearly" ? data.month ?? null : null,
      onceAt,
      actionType: data.actionType,
      targetType: "user",
      targetUserId: null,
      targetGroupId: null,
      title: null,
      content: null,
      timeSlotId: null,
      workTemplateId: null,
      pointTemplateId: null,
      failPointTemplateId: null,
      point: null,
      expireHours: null,
      proxyMemberIds: [],
      backupScope: data.backupScope ?? "all",
      backupFormat: data.backupFormat ?? "xlsx",
      backupOrgId: data.backupScope === "org" ? (orgId ?? data.backupOrgId ?? null) : null,
      backupDataset: data.backupFormat === "csv" ? data.backupDataset ?? "point_logs" : null,
      backupTargetScope: data.backupTargetScope ?? (orgId ? "org" : "system"),
    };
  }
  // 条件任务（member_created）：目标 = 触发时新加入的成员，落库占位（user + 空 id）供列表展示
  if (data.triggerType === "member_created") {
    return {
      orgId,
      name: data.name,
      triggerType: data.triggerType,
      runTime: null,
      weekday: null,
      dayOfMonth: null,
      month: null,
      onceAt: null,
      actionType: data.actionType,
      targetType: "user",
      targetUserId: null,
      targetGroupId: null,
      title: data.actionType === "schedule" ? data.title ?? null : null,
      content: data.actionType === "schedule" ? data.content ?? null : null,
      timeSlotId:
        data.actionType === "schedule"
          ? ([...new Set([...(data.timeSlotIds ?? []), ...(data.timeSlotId ? [data.timeSlotId] : [])].filter(Boolean))][0] ?? null)
          : null,
      workTemplateId: data.actionType === "schedule" ? data.workTemplateId ?? null : null,
      pointTemplateId: data.pointTemplateId ?? null,
      failPointTemplateId: data.actionType === "schedule" ? data.failPointTemplateId ?? null : null,
      point: data.actionType === "point" ? data.point ?? null : null,
      expireHours: data.actionType === "schedule" ? data.expireHours ?? null : null,
      proxyMemberIds: data.actionType === "schedule" ? [...new Set(data.proxyMemberIds ?? [])] : [],
    };
  }
  const useTargets = !!data.targets?.length;
  const hasMember = useTargets && data.targets!.some((t) => t.kind === "member");
  const hasGroup = useTargets && data.targets!.some((t) => t.kind === "group");
  return {
    orgId,
    name: data.name,
    triggerType: data.triggerType,
    runTime: data.triggerType === "once" ? null : data.runTime ?? null,
    weekday: data.triggerType === "weekly" ? data.weekday ?? null : null,
    dayOfMonth: ["monthly", "yearly"].includes(data.triggerType) ? data.dayOfMonth ?? null : null,
    month: data.triggerType === "yearly" ? data.month ?? null : null,
    onceAt,
    actionType: data.actionType,
    targetType: useTargets ? (hasMember && hasGroup ? "mixed" : hasGroup ? "group" : "user") : data.targetType ?? "user",
    targetUserId: useTargets ? null : data.targetType === "user" ? data.targetUserId ?? null : null,
    targetGroupId: useTargets ? null : data.targetType === "group" ? data.targetGroupId ?? null : null,
    title: data.actionType === "schedule" ? data.title ?? null : null,
    content: data.actionType === "schedule" ? data.content ?? null : null,
    // 主时段 = 多时段合并去重后的第一个（兼容旧展示字段）
    timeSlotId:
      data.actionType === "schedule"
        ? ([...new Set([...(data.timeSlotIds ?? []), ...(data.timeSlotId ? [data.timeSlotId] : [])].filter(Boolean))][0] ?? null)
        : null,
    workTemplateId: data.actionType === "schedule" ? data.workTemplateId ?? null : null,
    pointTemplateId: data.pointTemplateId ?? null,
    failPointTemplateId: data.actionType === "schedule" ? data.failPointTemplateId ?? null : null,
    point: data.actionType === "point" ? data.point ?? null : null,
    expireHours: data.actionType === "schedule" ? data.expireHours ?? null : null,
    proxyMemberIds: data.actionType === "schedule" ? [...new Set(data.proxyMemberIds ?? [])] : [],
  };
}

/** 任务详情常用 include */
export const taskInclude = {
  targetUser: { select: { id: true, name: true } },
  targetGroup: { select: { id: true, name: true } },
  targets: {
    orderBy: { createdAt: "asc" as const },
    include: {
      orgMember: { select: { id: true, name: true, active: true } },
      group: { select: { id: true, name: true } },
    },
  },
  timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
  slots: { orderBy: { createdAt: "asc" as const }, include: { timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } } } },
  workTemplate: { select: { id: true, name: true } },
  pointTemplate: { select: { id: true, name: true, point: true } },
  failPointTemplate: { select: { id: true, name: true, point: true } },
};

/** 任务时段去重合并（主时段 = 第一个） */
export function mergeTaskSlotIds(data: TaskInput): string[] {
  return [...new Set([...(data.timeSlotIds ?? []), ...(data.timeSlotId ? [data.timeSlotId] : [])].filter(Boolean))];
}

/** 多目标池去重（同 kind 同 id 只保留首个） */
export function dedupeTaskTargets(data: TaskInput) {
  const seen = new Set<string>();
  return (data.targets ?? []).filter((t) => {
    const key = `${t.kind}:${t.kind === "member" ? t.orgMemberId : t.groupId}`;
    if (!t.orgMemberId && !t.groupId) return false;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 拼装任务的代打卡人名字（proxyMemberIds 为标量数组无法 include 关联；批量一次查询后回填 proxySubmitters 供表单回显） */
export async function attachTaskProxyNames<T extends { orgId: string | null; proxyMemberIds?: string[] | null }>(tasks: T[]) {
  const allIds = [...new Set(tasks.flatMap((t) => t.proxyMemberIds ?? []))];
  if (!allIds.length) return tasks.map((t) => ({ ...t, proxySubmitters: [] as { id: string; name: string }[] }));
  const members = await prisma.orgMember.findMany({ where: { id: { in: allIds } }, select: { id: true, name: true } });
  const nameMap = new Map(members.map((m) => [m.id, m.name]));
  return tasks.map((t) => ({
    ...t,
    proxySubmitters: (t.proxyMemberIds ?? []).map((id) => ({ id, name: nameMap.get(id) ?? id })),
  }));
}
