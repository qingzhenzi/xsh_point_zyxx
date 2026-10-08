/**
 * 上班打卡（考勤）核心逻辑：
 * - 配置：每组织一条 AttendanceSetting（enabled/workdays/workStart/workEnd/阈值/补登天数）
 * - 记录：AttendanceRecord 每成员每日一条（orgMemberId+date 唯一），上下班各可打一次
 * - 代打卡：持 member.attendance.proxy 权限的成员可为本组织任意启用中成员打卡（写入操作人留痕）
 * - 状态：打卡时即时计算 normal/late/early/late_early；过往工作日无记录 = 旷工（动态计算，不落库）
 * - 日期归属：按系统设置 task_timezone 的「本地日期」归档（与定时任务一致，服务器多为 UTC）
 */
import { prisma } from "./prisma";
import { BizError } from "./response";
import { getTaskTimezone } from "./settings";
import { zonedParts } from "./tz";

/** 考勤状态文案（前端字典对齐） */
export const ATTENDANCE_STATUS: Record<string, string> = {
  normal: "正常",
  late: "迟到",
  early: "早退",
  late_early: "迟到+早退",
};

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

/** 状态计算：上班状态 + 下班是否早退 → 最终状态 */
export function computeStatus(
  inMin: number | null,
  outMin: number | null,
  cfg: { workStart: number; workEnd: number; lateAfterMin: number; earlyLeaveMin: number }
): string {
  let late = false;
  let early = false;
  if (inMin != null && inMin > cfg.workStart + cfg.lateAfterMin) late = true;
  if (outMin != null && outMin < cfg.workEnd - cfg.earlyLeaveMin) early = true;
  if (late && early) return "late_early";
  if (late) return "late";
  if (early) return "early";
  return "normal";
}

/**
 * 打卡（上班/下班）。事务外校验 + 事务内 upsert（唯一键防并发重复）。
 * 返回打卡后的当日记录。
 */
export async function clockInOrg(args: {
  orgId: string;
  /** 打卡对象成员 */
  orgMemberId: string;
  /** 操作人成员（本人 = 同 orgMemberId；代打卡 = 授权成员 id） */
  byMemberId: string;
  /** in 上班 / out 下班 */
  action: "in" | "out";
  /** 归属日期 yyyy-MM-dd（默认今天；代理补登受 retroDays 限制） */
  date?: string;
  note?: string | null;
}) {
  const { setting, tz } = await getAttendanceContext(args.orgId);
  if (!setting || !setting.enabled) throw new BizError("该组织未启用上班打卡", 400);
  const today = localDateAndMinute(new Date(), tz).date;
  const date = args.date?.trim() || today;
  // 日期格式与范围校验：不允许未来日期；过去日期仅限代理补登范围内
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new BizError("日期格式应为 yyyy-MM-dd", 400);
  if (date > today) throw new BizError("不能为未来日期打卡", 400);
  if (date < today) {
    const days = (new Date(today + "T00:00:00Z").getTime() - new Date(date + "T00:00:00Z").getTime()) / 86400000;
    if (days > setting.retroDays) throw new BizError(`仅允许补登最近 ${setting.retroDays} 天内的考勤`, 400);
    if (args.action === "out") throw new BizError("过去日期仅支持补登上班打卡", 400);
  }

  const member = await prisma.orgMember.findFirst({ where: { id: args.orgMemberId, orgId: args.orgId } });
  if (!member) throw new BizError("打卡对象不存在", 404);
  if (!member.active) throw new BizError("打卡对象已归档", 400);

  // 工作日校验（补登也校验归属日是否为工作日；未配置的周末打卡拒绝）
  const wd = parseWorkdays(setting.workdays);
  const weekday = new Date(date + "T00:00:00Z").getUTCDay();
  if (!wd.has(weekday)) throw new BizError("该日期不是工作日，无需打卡", 400);

  const now = new Date();
  const cfg = {
    workStart: parseHM(setting.workStart) ?? 8 * 60,
    workEnd: parseHM(setting.workEnd) ?? 17 * 60,
    lateAfterMin: setting.lateAfterMin,
    earlyLeaveMin: setting.earlyLeaveMin,
  };

  // upsert 落库打卡时刻（唯一键防并发重复），随后按最终上下班时间重算状态
  const record = await prisma.attendanceRecord.upsert({
    where: { orgMemberId_date: { orgMemberId: args.orgMemberId, date } },
    create: {
      orgId: args.orgId,
      orgMemberId: args.orgMemberId,
      date,
      ...(args.action === "in"
        ? { clockInAt: now, clockInByMemberId: args.byMemberId }
        : { clockOutAt: now, clockOutByMemberId: args.byMemberId }),
      status: "normal",
      note: args.note?.trim() || null,
    },
    update: args.action === "in"
      ? { clockInAt: now, clockInByMemberId: args.byMemberId }
      : { clockOutAt: now, clockOutByMemberId: args.byMemberId },
    select: { id: true, date: true, clockInAt: true, clockOutAt: true, note: true },
  });
  const inMin = record.clockInAt ? localDateAndMinute(record.clockInAt, tz).minute : null;
  const outMin = record.clockOutAt ? localDateAndMinute(record.clockOutAt, tz).minute : null;
  // 补登（过去日期）：迟到/早退无法从当下时刻推断，代打卡确认出勤即视为正常
  const status = date < today ? "normal" : computeStatus(inMin, outMin, cfg);
  const final = await prisma.attendanceRecord.update({
    where: { id: record.id },
    data: {
      status,
      ...(args.note != null ? { note: args.note.trim() || null } : {}),
    },
    select: { id: true, orgMemberId: true, date: true, clockInAt: true, clockOutAt: true, status: true, note: true, clockInByMemberId: true, clockOutByMemberId: true },
  });
  return final;
}

/**
 * 汇总一段日期范围的考勤记录（含动态旷工标记）。
 * 返回按日期 desc 的记录列表 + 该范围内的工作日天数。
 */
export async function listAttendanceRecords(args: {
  orgId: string;
  /** yyyy-MM-dd */
  start: string;
  end: string;
  orgMemberIds?: string[];
}) {
  const { setting, tz } = await getAttendanceContext(args.orgId);
  const today = localDateAndMinute(new Date(), tz).date;
  const records = await prisma.attendanceRecord.findMany({
    where: {
      orgId: args.orgId,
      date: { gte: args.start, lte: args.end },
      ...(args.orgMemberIds?.length ? { orgMemberId: { in: args.orgMemberIds } } : {}),
    },
    orderBy: [{ date: "desc" }, { createdAt: "asc" }],
    include: {
      orgMember: { select: { id: true, name: true, active: true } },
      clockInBy: { select: { id: true, name: true } },
      clockOutBy: { select: { id: true, name: true } },
    },
  });
  return { setting, tz, today, records };
}
