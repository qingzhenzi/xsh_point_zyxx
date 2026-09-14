import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { validateScheduleRefs } from "@/lib/schedule";

/** 定时任务创建/编辑共用 schema */
export const taskSchema = z.object({
  orgId: z.string().min(1),
  name: z.string().trim().min(1, "请输入任务名称").max(50),
  /** once 特定时间 / daily 每天 / weekly 每周 / monthly 每月 / yearly 每年 */
  triggerType: z.enum(["once", "daily", "weekly", "monthly", "yearly"]),
  /** 触发时刻 HH:MM（once 可空） */
  runTime: z.string().regex(/^\d{1,2}:\d{2}$/, "触发时刻格式为 HH:MM").nullish(),
  /** weekly：0=周日 … 6=周六 */
  weekday: z.number().int().min(0).max(6).nullish(),
  /** monthly/yearly：几号（1-31，超出按当月最后一天） */
  dayOfMonth: z.number().int().min(1).max(31).nullish(),
  /** yearly：几月（1-12） */
  month: z.number().int().min(1).max(12).nullish(),
  /** once：具体触发时间（ISO 字符串） */
  onceAt: z.string().nullish(),
  /** schedule 创建日程 / point 发放积分 */
  actionType: z.enum(["schedule", "point"]),
  /** user 指定成员 / group 指定组（展开）/ all 全体 active 成员 */
  targetType: z.enum(["user", "group", "all"]),
  targetUserId: z.string().nullish(),
  targetGroupId: z.string().nullish(),
  // ---- 建日程内容（actionType=schedule）----
  title: z.string().trim().max(100).nullish(),
  content: z.string().trim().max(2000).nullish(),
  timeSlotId: z.string().nullish(),
  workTemplateId: z.string().nullish(),
  pointTemplateId: z.string().nullish(),
  failPointTemplateId: z.string().nullish(),
  /** 生成日程的过期时长（触发后 N 小时过期） */
  expireHours: z.number().int().min(1).max(8760).nullish(),
});

export type TaskInput = z.infer<typeof taskSchema>;

/** 按触发类型/动作类型补全校验，返回错误文案或 null */
export function validateTaskTriggerAction(data: TaskInput): string | null {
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
  if (data.actionType === "point" && !data.pointTemplateId) return "请选择积分模板";
  if (data.targetType === "user" && !data.targetUserId) return "请选择目标成员";
  if (data.targetType === "group" && !data.targetGroupId) return "请选择目标组";
  return null;
}

/** 校验任务目标与引用归属，返回错误文案或 null */
export async function validateTaskRefs(orgId: string, data: TaskInput): Promise<string | null> {
  if (data.targetType === "user" && data.targetUserId) {
    const u = await prisma.orgMember.findFirst({ where: { id: data.targetUserId, orgId } });
    if (!u) return "目标成员不存在";
    if (!u.active) return "目标成员已归档";
  }
  if (data.targetType === "group" && data.targetGroupId) {
    const g = await prisma.groupPreset.findFirst({ where: { id: data.targetGroupId, orgId } });
    if (!g) return "目标组不存在";
  }
  return validateScheduleRefs(orgId, {
    timeSlotId: data.timeSlotId,
    workTemplateId: data.workTemplateId,
    pointTemplateId: data.pointTemplateId,
    failPointTemplateId: data.failPointTemplateId,
  });
}

/** 由校验后的输入组装落库字段（触发无关字段置空） */
export function buildTaskData(data: TaskInput, orgId: string) {
  const onceAt = data.triggerType === "once" && data.onceAt ? new Date(data.onceAt) : null;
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
    targetType: data.targetType,
    targetUserId: data.targetType === "user" ? data.targetUserId ?? null : null,
    targetGroupId: data.targetType === "group" ? data.targetGroupId ?? null : null,
    title: data.actionType === "schedule" ? data.title ?? null : null,
    content: data.actionType === "schedule" ? data.content ?? null : null,
    timeSlotId: data.actionType === "schedule" ? data.timeSlotId ?? null : null,
    workTemplateId: data.actionType === "schedule" ? data.workTemplateId ?? null : null,
    pointTemplateId: data.pointTemplateId ?? null,
    failPointTemplateId: data.actionType === "schedule" ? data.failPointTemplateId ?? null : null,
    expireHours: data.actionType === "schedule" ? data.expireHours ?? null : null,
  };
}

/** 任务详情常用 include */
export const taskInclude = {
  targetUser: { select: { id: true, name: true } },
  targetGroup: { select: { id: true, name: true } },
  timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
  workTemplate: { select: { id: true, name: true } },
  pointTemplate: { select: { id: true, name: true, point: true } },
  failPointTemplate: { select: { id: true, name: true, point: true } },
};
