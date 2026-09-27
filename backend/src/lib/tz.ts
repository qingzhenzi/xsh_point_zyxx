/**
 * 时区工具：定时任务按「系统设置的任务时区」解释配置的本地时间（如 00:00 = 该时区零点），
 * 而不是服务器系统时区（Docker 容器通常为 UTC，会导致用户时区的 0 点不执行）。
 * 原理：调度计算在「墙上时间域」（年/月/日/时/分）做日历运算，最后转换为 UTC 时间戳；
 * 转换采用两轮偏移收敛，DST 切换日的无效/歧义时间会落在最近的合理解上（中国无 DST，精确）。
 */

export interface ZonedParts {
  y: number;
  mo: number;
  d: number;
  hh: number;
  mm: number;
  ss: number;
  /** 0=周日 ... 6=周六（与 Date.getDay 一致） */
  weekday: number;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    fmtCache.set(tz, f);
  }
  return f;
}

/** 时刻 date 在时区 tz 下的「墙上时间」字段 */
export function zonedParts(date: Date, tz: string): ZonedParts {
  const p: Record<string, string> = {};
  for (const { type, value } of partsFormatter(tz).formatToParts(date)) p[type] = value;
  let hh = Number(p.hour);
  if (hh === 24) hh = 0; // en-US hour12:false 午夜可能输出 24
  return {
    y: Number(p.year),
    mo: Number(p.month),
    d: Number(p.day),
    hh,
    mm: Number(p.minute),
    ss: Number(p.second),
    weekday: WEEKDAYS.indexOf((p.weekday ?? "").slice(0, 3)),
  };
}

/** 时区 tz 在 date 时刻的 UTC 偏移（毫秒，东正西负） */
function tzOffsetMs(tz: string, date: Date): number {
  const p = zonedParts(date, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.hh, p.mm, p.ss) - date.getTime();
}

/**
 * 「时区 tz 的墙上时间」→ UTC Date。
 * 两轮收敛：先按当前偏移猜，再用猜出的时刻重新求偏移（跨 DST 边界时第二轮修正）。
 */
export function zonedWallTimeToUtc(tz: string, y: number, mo: number, d: number, hh: number, mm: number): Date {
  const guess = Date.UTC(y, mo - 1, d, hh, mm, 0);
  let ts = guess - tzOffsetMs(tz, new Date(guess));
  ts = guess - tzOffsetMs(tz, new Date(ts));
  return new Date(ts);
}

/** 校验 IANA 时区名（如 Asia/Shanghai）；空串视为合法（= 跟随服务器） */
export function isValidTimezone(tz: string): boolean {
  if (!tz.trim()) return true;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

/** 墙上日期 +n 天（纯日历运算，UTC 域不受本地时区影响） */
export function addWallDays(y: number, mo: number, d: number, n: number): { y: number; mo: number; d: number } {
  const t = new Date(Date.UTC(y, mo - 1, d + n));
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/** 墙上日期是星期几（0=周日） */
export function wallDayOfWeek(y: number, mo: number, d: number): number {
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

/** 该月天数（y 年 mo 月，1-12） */
export function daysInMonthWall(y: number, mo: number): number {
  return new Date(Date.UTC(y, mo, 0)).getUTCDate();
}
