/**
 * 上班打卡（考勤）核心逻辑：
 * - 配置：每组织一条 AttendanceSetting。
 *   两种模式：固定班次（workdays/workStart/workEnd）或时间段模式（useTimeSlots，按组织 TimeSlot 逐段打卡）。
 *   requireNote 控制打卡是否必须填写原因；retroDays 限制补登范围。
 * - 记录：AttendanceRecord 固定班次每成员每日一条（slotKey="-"），时段模式每成员每日每时段一条（slotKey=时段 id）。
 * - 审核：打卡后由持考勤审核权限者标记 done（完成）或 questioned（未完成）。下班打卡「完成」必发分；「未完成」选了模板即发分（可配扣分模板）；上班审核仅标记状态不发分。
 * - 事件流：打卡/补登/审核全动作写 AttendanceEvent（支持附件），审核发分走 issueTemplatePoints（流水+余额）。
 * - 邮件：审核结果统一由 notifyAttendanceReview 发送（含发分/归档/余额说明），发分不再重复发积分变动邮件。
 * - 代打卡：持 member.attendance.proxy 权限的成员可为本组织任意启用中成员打卡（写入操作人留痕）。
 * - 状态：打卡状态恒为 normal（迟到/早退系统判定已停用，完全依靠审核标注；历史 late/early 值保留不再展示）。
 * - 日期归属：按系统设置 task_timezone 的「本地日期」归档（与定时任务一致，服务器多为 UTC）。
 */
import { prisma } from "./prisma";
import { BizError } from "./response";
import { getTaskTimezone } from "./settings";
import { zonedParts } from "./tz";
import { issueTemplatePoints } from "./schedule";
import { roundPoint } from "./point";
import { notifyPointLogAdjusted } from "./notify";
import type { Prisma } from "@prisma/client";

/** 审核状态文案 */
export const ATTENDANCE_REVIEW_STATUS: Record<string, string> = {
  pending: "待审核",
  done: "完成",
  questioned: "未完成",
};

/** 事件类型文案 */
export const ATTENDANCE_EVENT_TYPE: Record<string, string> = {
  clock_in: "上班打卡",
  clock_out: "下班打卡",
  review_done: "审核完成",
  review_questioned: "审核未完成",
};

/** 固定班次记录的 slotKey 占位（时段模式存时段 id） */
export const FIXED_SLOT_KEY = "-";

/** "HH:MM" → 当日分钟数；非法返回 null */
export function parseHM(v: string | null | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec((v ?? "").trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh > 23 || mm > 59) return null;
  return hh * 60 + mm;
}

/** 解析工作日 CSV "0-6"（0=周日）为 Set；非法项忽略 */
export function parseWorkdays(csv: string | null | undefined): Set<number> {
  const out = new Set<number>();
  for (const part of (csv ?? "").split(",")) {
    const n = Number(part.trim());
    if (Number.isInteger(n) && n >= 0 && n <= 6) out.add(n);
  }
  if (!out.size) for (const d of [1, 2, 3, 4, 5]) out.add(d);
  return out;
}

/** 解析时段白名单 JSON（null/空数组 = 全部启用中时段） */
export function parseSlotIds(json: string | null | undefined): string[] {
  try {
    const arr = json ? (JSON.parse(json) as unknown) : [];
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string" && x.length > 0) : [];
  } catch {
    return [];
  }
}

/** yyyy-MM-dd +n 天 */
export function addDaysStr(date: string, n: number): string {
  const t = new Date(date + "T00:00:00Z");
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

/** 时区下 date 的本地日期 "yyyy-MM-dd" 与分钟数（当日 00:00 起算） */
export function localDateAndMinute(date: Date, tz: string): { date: string; minute: number; weekday: number } {
  const p = zonedParts(date, tz);
  const dateStr = `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
  return { date: dateStr, minute: p.hh * 60 + p.mm, weekday: p.weekday };
}

/** 获取组织考勤配置；无则返回 null */
export async function getAttendanceSetting(orgId: string) {
  return prisma.attendanceSetting.findUnique({ where: { orgId } });
}

/** 获取组织考勤配置 + 系统时区（考勤日期归属用 task_timezone，与定时任务一致） */
export async function getAttendanceContext(orgId: string) {
  const [setting, tz] = await Promise.all([getAttendanceSetting(orgId), getTaskTimezone()]);
  return { setting, tz: tz || "UTC" };
}

/** 配置可用性校验：返回错误文案或 null */
export function validateSettingInput(v: {
  workdays?: string;
  workStart?: string;
  workEnd?: string;
  lateAfterMin?: number;
  earlyLeaveMin?: number;
  retroDays?: number;
  useTimeSlots?: boolean;
  slotIds?: string[];
  requireNote?: boolean;
}): string | null {
  if (v.workdays != null) {
    const parts = v.workdays.split(",");
    if (!parts.length) return "工作日不能为空";
    for (const p of parts) {
      const n = Number(p.trim());
      if (!Number.isInteger(n) || n < 0 || n > 6) return "工作日格式不正确（0=周日 … 6=周六，逗号分隔）";
    }
  }
  if (v.workStart != null && parseHM(v.workStart) == null) return "上班时间格式应为 HH:MM";
  if (v.workEnd != null && parseHM(v.workEnd) == null) return "下班时间格式应为 HH:MM";
  if (v.workStart != null && v.workEnd != null && parseHM(v.workStart)! >= parseHM(v.workEnd)!) {
    return "下班时间需晚于上班时间";
  }
  if (v.slotIds != null) {
    if (!Array.isArray(v.slotIds) || v.slotIds.some((s) => typeof s !== "string")) return "时段配置不正确";
    if (v.slotIds.length > 50) return "打卡时段最多 50 个";
  }
  for (const [k, label, max] of [
    ["lateAfterMin", "迟到阈值", 240],
    ["earlyLeaveMin", "早退阈值", 240],
    ["retroDays", "补登天数", 30],
  ] as const) {
    const val = v[k];
    if (val != null && (!Number.isInteger(val) || val < 0 || val > max)) return `${label}需为 0~${max} 的整数`;
  }
  return null;
}

/**
 * 状态计算已停用（2026-10 需求）：迟到/早退不再由系统判定与展示，完全依靠审核标注。
 * 打卡状态恒为 normal（历史记录中已存的 late/early 值保留但不再展示）；
 * setting 的 lateAfterMin/earlyLeaveMin 字段保留（兼容旧数据），不参与任何判定。
 */

/**
 * 时段模式下可打卡的时段（按配置白名单过滤 + 仅启用中；按 sort/startTime 排序）。
 * 时段必须配置 startTime/endTime 才参与迟到/早退判定，但都允许打卡。
 */
export async function getAttendanceSlots(orgId: string, setting: { useTimeSlots: boolean; slotIds: string | null }) {
  if (!setting.useTimeSlots) return [];
  const allowed = parseSlotIds(setting.slotIds);
  const rows = await prisma.timeSlot.findMany({
    where: { orgId, active: true, ...(allowed.length ? { id: { in: allowed } } : {}) },
    select: { id: true, name: true, startTime: true, endTime: true, sort: true },
    orderBy: [{ sort: "asc" }, { startTime: "asc" }],
  });
  return rows;
}

/** 打卡配置摘要（时段模式返回时段列表；供前端选择器） */
export async function getAttendanceSnapshot(orgId: string) {
  const { setting, tz } = await getAttendanceContext(orgId);
  const slots = setting ? await getAttendanceSlots(orgId, setting) : [];
  return { setting, tz: tz || "UTC", slots };
}

/**
 * 打卡（上班/下班）。事务外校验 + 事务内 upsert（唯一键防并发重复）+ 写事件流。
 * 附件由调用方在事务内转正到事件上（先传后提或 multipart 直传）。
 * 返回 { record, eventId }。
 */
export async function clockAttendance(args: {
  orgId: string;
  /** 打卡对象成员 */
  orgMemberId: string;
  /** 操作人成员（本人 = 同 orgMemberId；代打卡 = 授权成员 id；管理账号无成员绑定时为 null，仅代打卡场景） */
  byMemberId: string | null;
  /** 操作人用户 id（事件留痕） */
  byUserId: string;
  /** 操作人姓名快照 */
  byName: string;
  /** 是否代操作 */
  proxy: boolean;
  /** 管理权限豁免：超出 retroDays 的超期补卡允许（须详细备注，由调用方按 org.attendance.manage 判定） */
  manageOverride?: boolean;
  /** in 上班 / out 下班 */
  action: "in" | "out";
  /** 归属日期 yyyy-MM-dd（默认今天；过去日期受 retroDays 限制） */
  date?: string;
  /** 时段 id（时段模式必填） */
  timeSlotId?: string;
  /** 打卡原因（requireNote 时必填，由调用方校验） */
  note?: string | null;
}): Promise<{ record: { id: string; date: string; slotKey: string; status: string }; eventId: string; round: number }> {
  const { setting, tz } = await getAttendanceContext(args.orgId);
  if (!setting || !setting.enabled) throw new BizError("该组织未启用上班打卡", 400);
  const today = localDateAndMinute(new Date(), tz).date;
  const date = args.date?.trim() || today;
  // 日期格式与范围校验：不允许未来日期；过去日期限补登范围内
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BizError("日期格式应为 yyyy-MM-dd", 400);
  if (date > today) throw new BizError("不能为未来日期打卡", 400);
  const isRetro = date < today;
  if (isRetro) {
    const days = (new Date(today + "T00:00:00Z").getTime() - new Date(date + "T00:00:00Z").getTime()) / 86400000;
    if (days > setting.retroDays) {
      // 超出常规补登范围：仅管理权限可超期补卡，且必须填写详细备注说明原因
      if (!args.manageOverride) throw new BizError(`仅允许补登最近 ${setting.retroDays} 天内的考勤`, 400);
      if (!args.note?.trim()) throw new BizError("超期补卡必须填写详细备注说明补卡原因", 400);
    }
  }

  const member = await prisma.orgMember.findFirst({ where: { id: args.orgMemberId, orgId: args.orgId } });
  if (!member) throw new BizError("打卡对象不存在", 404);
  if (!member.active) throw new BizError("打卡对象已归档", 400);

  // 时段解析：时段模式必须带有效时段；固定模式 slotKey="-"
  let slotKey = FIXED_SLOT_KEY;
  let slotName: string | null = null;
  let timeSlotId: string | null = null;
  if (setting.useTimeSlots) {
    const slot = (await getAttendanceSlots(args.orgId, setting)).find((s) => s.id === args.timeSlotId);
    if (!slot) throw new BizError("请选择有效的打卡时段", 400);
    slotKey = slot.id;
    slotName = slot.name;
    timeSlotId = slot.id;
  } else {
    if (args.timeSlotId) throw new BizError("该组织未启用时段打卡", 400);
    // 固定模式：校验工作日（补登也校验；时段模式不校验工作日，时段本身即活动日）
    const wd = parseWorkdays(setting.workdays);
    const weekday = new Date(date + "T00:00:00Z").getUTCDay();
    if (!wd.has(weekday)) throw new BizError("该日期不是工作日，无需打卡", 400);
  }

  const now = new Date();

  // 打卡状态校验：同成员同日同时段允许多轮打卡（每轮一条记录）；
  // 同一时刻只能有一个未闭合轮次：上一轮未打下班前不允许再打上班
  const dayRecords = await prisma.attendanceRecord.findMany({
    where: { orgMemberId: args.orgMemberId, date, slotKey, active: true },
    select: { id: true, clockInAt: true, clockOutAt: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });
  const openRound = dayRecords.find((r) => r.clockInAt && !r.clockOutAt);
  const closedRounds = dayRecords.filter((r) => r.clockInAt && r.clockOutAt);
  if (args.action === "in" && openRound) {
    throw new BizError("已打过上班卡，请先打下班卡", 400);
  }
  if (args.action === "in" && closedRounds.length > 0) {
    // 第 N 轮（N≥2）上班：备注必填且不得与此前轮次的打卡原因重复，便于审核区分
    const note = args.note?.trim();
    if (!note) throw new BizError("再次打卡需填写备注说明额外打卡原因", 400);
    const prevNotes = await prisma.attendanceEvent.findMany({
      where: { recordId: { in: closedRounds.map((r) => r.id) }, type: "clock_in" },
      select: { content: true },
    });
    if (prevNotes.some((e) => (e.content ?? "").trim() === note)) {
      throw new BizError("打卡原因与此前打卡重复，请填写不同的备注说明情况", 400);
    }
  }
  if (args.action === "out") {
    if (openRound?.clockOutAt) throw new BizError("已打过下班卡，请勿重复打卡", 400);
    // 打下班目标 = 最新未闭合轮次（多轮时打最新一轮的下班）
    if (!openRound) {
      // 当日无未闭合轮次；跨零点下班例外（昨日有上班未下班的未闭合记录则放行，打卡时刻归属当日）
      const open = await prisma.attendanceRecord.findFirst({
        where: {
          orgMemberId: args.orgMemberId,
          date: { lt: date },
          clockInAt: { not: null },
          clockOutAt: null,
          active: true,
        },
        select: { id: true },
        orderBy: { date: "desc" },
      });
      if (!open) throw new BizError("请先打上班卡", 400);
    }
  }

  // 第 N≥2 轮上班建新记录；首轮上班建新记录（前面校验已排除开放轮，无重复风险）；
  // 下班始终落在开放轮上（当日最新未闭合轮次，否则跨零点昨日开放轮）
  const record =
    args.action === "in" ?
      await prisma.attendanceRecord.create({
        data: {
          orgId: args.orgId,
          orgMemberId: args.orgMemberId,
          date,
          slotKey,
          ...(timeSlotId && { timeSlotId, slotName }),
          clockInAt: now,
          clockInByMemberId: args.byMemberId,
          status: "normal",
        },
        select: { id: true, date: true, slotKey: true, clockInAt: true, clockOutAt: true, createdAt: true },
      })
    : await (async () => {
        const target =
          (openRound && { id: openRound.id }) ??
          (await prisma.attendanceRecord.findFirst({
            // 跨零点：昨日的开放轮（clockOutAt null）——打卡时刻归属昨日记录
            where: { orgMemberId: args.orgMemberId, date: { lt: date }, clockInAt: { not: null }, clockOutAt: null, active: true },
            select: { id: true },
            orderBy: { date: "desc" },
          }));
        if (!target) throw new BizError("请先打上班卡", 400);
        return prisma.attendanceRecord.update({
          where: { id: target.id },
          data: { clockOutAt: now, clockOutByMemberId: args.byMemberId },
          select: { id: true, date: true, slotKey: true, clockInAt: true, clockOutAt: true, createdAt: true },
        });
      })();

  // 下班先于上班：数据矛盾，拒绝（含补登场景）
  if (record.clockInAt && record.clockOutAt && record.clockOutAt < record.clockInAt) {
    throw new BizError("下班打卡需晚于上班打卡", 400);
  }

  // 迟到/早退判定已停用：状态恒为 normal，迟到与否由审核人标注（见 computeStatus 停用说明）
  const status = "normal";
  // 打卡动作推翻既有审核结论的场景（如审核后补打下班卡）：重置回待审核，需重新审核
  const round = closedRounds.length + 1; // 第几轮（上班=新建轮次序号；下班=当前闭合轮次序号）
  const final = await prisma.$transaction(async (tx) => {
    const updated = await tx.attendanceRecord.update({
      where: { id: record.id },
      data: { status },
      select: { id: true, orgMemberId: true, date: true, slotKey: true, status: true },
    });
    const event = await tx.attendanceEvent.create({
      data: {
        orgId: args.orgId,
        recordId: record.id,
        type: args.action === "in" ? "clock_in" : "clock_out",
        content: args.note?.trim() || null,
        operatorUserId: args.byUserId,
        operatorMemberId: args.byMemberId,
        operatorName: args.byName,
        proxy: args.proxy,
      },
      select: { id: true },
    });
    return { record: updated, eventId: event.id, round };
  });
  return final;
}

/**
 * 考勤审核：标记完成或未完成。下班「完成」必选模板发分；「未完成」可选模板发分（可扣分）；上班仅标记状态。
 * 事务内发分（issueTemplatePoints：流水 + 余额 + 通知）→ 写审核事件 → 回写记录审核字段。
 * 可重复审核（覆盖结论；每次独立事件与发分）。
 */
export async function reviewAttendance(args: {
  recordId: string;
  operatorUserId: string;
  operatorMemberId: string | null;
  operatorName: string;
  targetType: "done" | "questioned";
  pointTemplateId?: string;
  point?: number;
  content?: string | null;
  /** 审核针对的打卡：in 上班 / out 下班（缺省 = 整条记录） */
  target?: "in" | "out" | null;
  /** 业务发生日期（空 = 考勤日期） */
  logDate?: Date | null;
}): Promise<{ recordId: string; reviewStatus: string; issuedPoint: number | null; eventId: string; archivedPoint: number | null; balanceAfter: number | null }> {
  const record = await prisma.attendanceRecord.findUnique({
    where: { id: args.recordId },
    include: { orgMember: { select: { id: true, name: true, active: true } } },
  });
  if (!record) throw new BizError("考勤记录不存在", 404);
  if (!record.orgMember.active) throw new BizError("成员已归档，无法审核", 400);
  if (record.active === false) throw new BizError("记录已归档，无法审核", 400);
  if (!record.clockInAt) throw new BizError("该记录未打上班卡，无法审核", 400);

  // 审核即下班：仍在上班中（已打上班未打下班）的记录，审核结论落定后自动补下班
  // （时间=审核时刻，操作人=审核人），并单独写一条 clock_out 事件留痕；
  // 针对「上班」打卡的单项审核（target=in）不在此列。未完成结论同样关闭记录，
  // 保证「上班中」待处理队列审完即清。
  const autoClockOut = !record.clockOutAt && !!record.clockInAt && args.target !== "in";
  // 发分规则：上班打卡审核仅标记状态，永不产生积分流水；下班打卡「完成」必发分（模板必选）、
  // 「未完成」选了模板才发分（可配扣分模板，如缺勤扣 1 分）；无 target（桌面/批量缺省）保持旧语义。
  // 复审会归档旧流水并重算余额
  const willIssue = args.target === "in" ? false : !!args.pointTemplateId;
  if (args.targetType === "done" && args.target !== "in" && !args.pointTemplateId) {
    throw new BizError("下班审核标记完成需选择积分模板", 400);
  }
  if (!willIssue) {
    args.pointTemplateId = undefined;
    args.point = undefined;
  }

  const slotLabel = record.slotName ? `（时段：${record.slotName}）` : "";
  // 当时的打卡原因（打卡事件备注）+ 审核意见随发分写入流水备注
  const clockEvent = await prisma.attendanceEvent.findFirst({
    where: { recordId: args.recordId, type: args.target === "out" ? "clock_out" : "clock_in" },
    orderBy: { createdAt: "desc" },
    select: { content: true },
  });
  const logNote = [
    `考勤${args.targetType === "done" ? "完成" : "未完成"}${slotLabel}：${record.date}`,
    ...(clockEvent?.content?.trim() ? [`打卡原因：${clockEvent.content.trim()}`] : []),
    ...(args.content?.trim() ? [`审核意见：${args.content.trim()}`] : []),
  ].join("｜");
  // 归档旧流水 + 发分 + 通知写库多步操作，默认 5s 交互事务在慢库/并发下会超时
  const result = await prisma.$transaction(async (tx) => {
    let issuedPoint: number | null = null;
    let pointLogId: string | null = null;

    // 复审：归档上次发分流水（原因=复审：新意见），余额随后由发分/重算覆盖
    const archivedOld = await archivePreviousPointLog(tx, record, args.content?.trim() || null, args.targetType, {
      userId: args.operatorUserId,
      memberId: args.operatorMemberId,
      name: args.operatorName,
    });

    if (args.pointTemplateId) {
      const issued = await issueTemplatePoints(tx, {
        orgId: record.orgId,
        orgMemberId: record.orgMemberId,
        templateId: args.pointTemplateId,
        amountOverride: args.point ?? null,
        note: logNote,
        logDate: args.logDate ?? new Date(`${record.date}T00:00:00`),
        timeSlotId: record.timeSlotId,
        operator: { id: args.operatorUserId, name: args.operatorName },
        // 发分不再单独入队积分变动邮件：审核结果邮件（notifyAttendanceReview）已含发分/归档/余额，避免一事两封
        notify: false,
      });
      issuedPoint = issued.point;
      pointLogId = issued.logId;
    }
    const targetLabel = args.target ? `【${args.target === "in" ? "上班" : "下班"}打卡】` : "";
    const autoOutLabel = autoClockOut ? "【审核自动标记下班】" : "";
    if (autoClockOut) {
      await tx.attendanceEvent.create({
        data: {
          orgId: record.orgId,
          recordId: record.id,
          type: "clock_out",
          content: `审核自动标记下班（${args.targetType === "done" ? "完成" : "未完成"}）`,
          operatorUserId: args.operatorUserId,
          operatorMemberId: args.operatorMemberId,
          operatorName: args.operatorName,
        },
        select: { id: true },
      });
    }
    const event = await tx.attendanceEvent.create({
      data: {
        orgId: record.orgId,
        recordId: record.id,
        type: args.targetType === "done" ? "review_done" : "review_questioned",
        content: [autoOutLabel, targetLabel, args.content?.trim() || null].filter(Boolean).join("") || null,
        issuedPoint,
        pointLogId,
        operatorUserId: args.operatorUserId,
        operatorMemberId: args.operatorMemberId,
        operatorName: args.operatorName,
      },
      select: { id: true },
    });
    const updated = await tx.attendanceRecord.update({
      where: { id: record.id },
      data: {
        reviewStatus: args.targetType,
        reviewTarget: args.target ?? null,
        reviewNote: args.content?.trim() || null,
        reviewedByMemberId: args.operatorMemberId,
        reviewedByName: args.operatorName,
        reviewedAt: new Date(),
        pointLogId,
        ...(autoClockOut ? { clockOutAt: new Date(), clockOutByMemberId: args.operatorMemberId } : {}),
      },
      select: { id: true, reviewStatus: true },
    });
    return { issuedPoint, pointLogId, eventId: event.id, reviewStatus: updated.reviewStatus, archivedOld };
  }, { timeout: 15000 });
  // 审核后最新余额（供结果邮件展示；事务外读取，仅展示用途）
  const balanceAfter =
    result.issuedPoint != null || result.archivedOld != null
      ? (await prisma.point.findUnique({ where: { orgMemberId: record.orgMemberId }, select: { point: true } }))?.point ?? null
      : null;
  return { recordId: record.id, reviewStatus: result.reviewStatus, issuedPoint: result.issuedPoint, eventId: result.eventId, archivedPoint: result.archivedOld, balanceAfter };
}

/**
 * 复审时归档上次发分流水：active=false + 原因「复审：…」，并按 SUM(active) 重算余额。
 * 归档后若本次不发分（未选模板），余额重算在此完成；若随后发分，issueTemplatePoints 会再重算一次（结果一致）。
 */
function archivePreviousPointLog(
  tx: Prisma.TransactionClient,
  record: { id: string; orgId: string; orgMemberId: string; pointLogId: string | null },
  content: string | null,
  targetType: "done" | "questioned",
  operator: { userId: string | null; memberId: string | null; name: string | null }
): Promise<number | null> {
  if (!record.pointLogId) return Promise.resolve(null);
  const reason = `复审：${content || (targetType === "done" ? "重新审核，调整发放积分" : "标记未完成，撤回发放积分")}`;
  return archivePointLogTx(tx, record, reason, {
    userId: operator.userId,
    memberId: operator.memberId,
    name: operator.name,
  }).then((log) => (log ? log.point : null));
}

/** 重算成员积分余额（活跃流水合计） */
async function recalcMemberBalance(tx: Prisma.TransactionClient, record: { orgId: string; orgMemberId: string }) {
  const sum = await tx.pointLog.aggregate({ _sum: { point: true }, where: { orgMemberId: record.orgMemberId, active: true } });
  const balance = roundPoint(sum._sum.point ?? 0);
  await tx.point.upsert({
    where: { orgMemberId: record.orgMemberId },
    create: { orgId: record.orgId, orgMemberId: record.orgMemberId, point: balance },
    update: { point: balance },
  });
}

/** 事务内归档记录关联的活跃积分流水（reason ≤100 字）；返回被归档流水或 null。变动写入 PointLogEvent 留痕 */
async function archivePointLogTx(
  tx: Prisma.TransactionClient,
  record: { orgId: string; orgMemberId: string; pointLogId: string | null },
  reason: string,
  operator?: { userId: string | null; memberId: string | null; name: string | null }
): Promise<{ id: string; point: number } | null> {
  if (!record.pointLogId) return null;
  const oldLog = await tx.pointLog.findUnique({ where: { id: record.pointLogId }, select: { id: true, active: true, point: true } });
  if (!oldLog?.active) return null;
  await tx.pointLog.update({ where: { id: oldLog.id }, data: { active: false, archiveReason: reason.slice(0, 100) } });
  // 变动留痕：归档事件（对齐流水归档口径）
  await tx.pointLogEvent.create({
    data: {
      orgId: record.orgId,
      logId: oldLog.id,
      type: "archive",
      content: reason.slice(0, 100),
      operatorUserId: operator?.userId ?? null,
      operatorMemberId: operator?.memberId ?? null,
      operatorName: operator?.name ?? null,
    },
    select: { id: true },
  });
  await recalcMemberBalance(tx, record);
  return { id: oldLog.id, point: oldLog.point };
}

/** 记录关联查询（列表与详情共用）：含成员/操作人/时段/审核流水 */
const recordInclude = {
  orgMember: { select: { id: true, name: true, active: true } },
  clockInBy: { select: { id: true, name: true } },
  clockOutBy: { select: { id: true, name: true } },
  timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
  pointLog: { select: { id: true, point: true, note: true } },
} satisfies Prisma.AttendanceRecordInclude;

/**
 * 汇总一段日期范围的考勤记录。
 * 返回记录列表（含审核状态）+ 时段模式时段列表。
 */
export async function listAttendanceRecords(args: {
  orgId: string;
  /** yyyy-MM-dd */
  start: string;
  end: string;
  orgMemberIds?: string[];
  reviewStatus?: string;
  /** true = 仅看已归档记录；缺省 = 仅活跃记录 */
  archived?: boolean;
}) {
  const { setting, tz } = await getAttendanceContext(args.orgId);
  const today = localDateAndMinute(new Date(), tz).date;
  const records = await prisma.attendanceRecord.findMany({
    where: {
      orgId: args.orgId,
      date: { gte: args.start, lte: args.end },
      active: !args.archived,
      ...(args.orgMemberIds?.length ? { orgMemberId: { in: args.orgMemberIds } } : {}),
      ...(args.reviewStatus && args.reviewStatus !== "all" ? { reviewStatus: args.reviewStatus } : {}),
    },
    orderBy: [{ date: "desc" }, { createdAt: "desc" }],
    include: recordInclude,
  });
  const slots = setting ? await getAttendanceSlots(args.orgId, setting) : [];
  return { setting, tz, today, records, slots };
}

/**
 * 归档/恢复考勤记录（org.attendance.review；已归档记录的复审会被拒绝）：
 * - 归档：记录隐藏 + 同步归档其关联积分流水（余额重算）+ 事件留痕
 * - 恢复：记录回显 + 同步恢复其关联积分流水（备注=恢复原因，同流水恢复语义）
 * 已是目标状态时幂等返回 skipped；伴随积分流水变动时通知成员绑定账号（notifyPointLogAdjusted）
 */
export async function setAttendanceRecordActive(args: {
  orgId: string;
  recordId: string;
  operatorUserId: string;
  operatorMemberId: string | null;
  operatorName: string;
  active: boolean;
  reason: string;
}): Promise<{ recordId: string; skipped: boolean; pointArchived: number | null; pointRestored: number | null }> {
  const record = await prisma.attendanceRecord.findFirst({
    where: { id: args.recordId, orgId: args.orgId },
    select: { id: true, orgId: true, orgMemberId: true, active: true, pointLogId: true },
  });
  if (!record) throw new BizError("考勤记录不存在", 404);
  if (record.active === args.active) {
    return { recordId: args.recordId, skipped: true, pointArchived: null, pointRestored: null };
  }
  const res = await prisma.$transaction(
    async (tx) => {
      let pointArchived: number | null = null;
      let pointRestored: number | null = null;
      if (!args.active) {
        const log = await archivePointLogTx(tx, record, args.reason, {
          userId: args.operatorUserId,
          memberId: args.operatorMemberId,
          name: args.operatorName,
        });
        pointArchived = log?.point ?? null;
      } else if (record.pointLogId) {
        const log = await tx.pointLog.findUnique({ where: { id: record.pointLogId }, select: { id: true, active: true, point: true, note: true } });
        if (log && !log.active) {
          // 恢复原因包装后追加，不覆盖原备注（对齐流水恢复口径）
          await tx.pointLog.update({
            where: { id: log.id },
            data: {
              active: true,
              archiveReason: null,
              note: [log.note, `恢复：${args.reason}`].filter(Boolean).join("；").slice(0, 200),
            },
          });
          // 变动留痕：恢复事件
          await tx.pointLogEvent.create({
            data: {
              orgId: record.orgId,
              logId: log.id,
              type: "restore",
              content: args.reason,
              operatorUserId: args.operatorUserId,
              operatorMemberId: args.operatorMemberId,
              operatorName: args.operatorName,
            },
            select: { id: true },
          });
          await recalcMemberBalance(tx, record);
          pointRestored = log.point;
        }
      }
      await tx.attendanceEvent.create({
        data: {
          orgId: record.orgId,
          recordId: record.id,
          type: args.active ? "restore" : "archive",
          content: args.reason,
          operatorUserId: args.operatorUserId,
          operatorMemberId: args.operatorMemberId,
          operatorName: args.operatorName,
        },
        select: { id: true },
      });
      await tx.attendanceRecord.update({
        where: { id: record.id },
        data: { active: args.active, archiveReason: args.active ? null : args.reason.slice(0, 100) },
      });
      return { recordId: args.recordId, skipped: false, pointArchived, pointRestored };
    },
    { timeout: 15000 }
  );

  // 归档/恢复伴随积分流水变动 → 通知成员绑定账号（受 pointChange 订阅控制；失败不阻断）
  if (res.pointArchived != null || res.pointRestored != null) {
    const [balance, recDate] = await Promise.all([
      prisma.point.findUnique({ where: { orgMemberId: record.orgMemberId }, select: { point: true } }),
      prisma.attendanceRecord.findUnique({ where: { id: record.id }, select: { date: true } }),
    ]);
    const point = res.pointArchived ?? res.pointRestored ?? 0;
    const balanceAfter = roundPoint(balance?.point ?? 0);
    notifyPointLogAdjusted({
      orgId: args.orgId,
      orgMemberId: record.orgMemberId,
      point,
      archived: !args.active,
      archiveReason: args.active ? null : args.reason,
      restoreReason: args.active ? args.reason : null,
      logDate: recDate?.date ? new Date(`${recDate.date}T00:00:00`) : null,
      balanceBefore: args.active ? roundPoint(balanceAfter - point) : roundPoint(balanceAfter + point),
      balanceAfter,
      operatorName: args.operatorName,
    }).catch(() => {});
  }
  return res;
}
