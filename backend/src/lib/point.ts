import { parseDayParam } from "./date-param";
import { isValidTimezone, zonedWallTimeToUtc } from "./tz";

/**
 * 浏览器所在时区的「某一天」→ UTC 起止时刻。
 * 用户在筛选「今天」时看到的是自己设备的自然日，入账时间又是绝对时间戳，
 * 若按服务器 UTC 日切，东八区 0:00~8:00 的流水会被漏掉（或混入前一天）。
 */
function tzDayRange(tz: string, startDate?: string, endDate?: string) {
  const range: { gte?: Date; lte?: Date } = {};
  if (startDate) {
    const d = parseDayParam(startDate, false);
    if (d) range.gte = zonedWallTimeToUtc(tz, d.getFullYear(), d.getMonth() + 1, d.getDate(), 0, 0);
  }
  if (endDate) {
    const d = parseDayParam(endDate, false);
    if (d) {
      // 结束日 = 次日 00:00 - 1ms，避免 23:59:59.999 的边界误差
      const next = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() + 1));
      const nextStart = zonedWallTimeToUtc(tz, next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0);
      range.lte = new Date(nextStart.getTime() - 1);
    }
  }
  return range;
}

/** 服务器本地自然日边界（无 tz 时的回退；与 logDate 的入库口径一致） */
function localDayRange(startDate?: string, endDate?: string) {
  const range: { gte?: Date; lte?: Date } = {};
  if (startDate) {
    const d = parseDayParam(startDate, false);
    if (d) range.gte = d;
  }
  if (endDate) {
    const d = parseDayParam(endDate, true);
    if (d) range.lte = d;
  }
  return range;
}

/**
 * 从查询参数构建积分流水的 where 条件（供列表、导出、分析共用）。
 *
 * dateField：
 * - `createdAt`（默认，兼容旧调用）：按入账时间筛选，边界沿用 UTC 自然日；
 * - `logDate`：按业务发生日期筛选。logDate 以「服务器本地零点」入库（exec / 考勤 / 日程都是
 *   `new Date("YYYY-MM-DDT00:00:00")`），所以边界也用本地自然日（parseDayParam）；
 *   历史流水 logDate 为空时回退按入账时间判断，避免漏掉未补记的旧数据。
 *
 * 页面上的「按业务日看/按入账日看」会把分组、日期筛选口径一起切换，
 * 否则会出现「看到的是 11-25 的流水，筛 11-25 却查不到」的错位。
 */
export function buildPointLogWhere(sp: URLSearchParams) {
  const orgId = sp.get("orgId") || "";
  const orgMemberId = sp.get("orgMemberId") || undefined;
  const startDate = sp.get("startDate") || undefined;
  const endDate = sp.get("endDate") || undefined;
  const type = sp.get("type"); // "active" | "archive" | undefined(全部)
  const timeSlotId = sp.get("timeSlotId") || undefined;
  const templateId = sp.get("templateId") || undefined;
  const direction = sp.get("direction"); // "plus"(加分) | "minus"(扣分) | undefined(全部)
  const dateField = sp.get("dateField") === "logDate" ? "logDate" : "createdAt";
  // 浏览器时区（前端附带，IANA 名）；缺失/非法时回退服务器本地自然日
  const tzRaw = (sp.get("tz") || "").trim();
  const tz = tzRaw && isValidTimezone(tzRaw) && tzRaw.includes("/") ? tzRaw : null;

  // 入账时间边界：按用户设备时区的自然日切分（无 tz 时按服务器本地）
  const entryRange = tz ? tzDayRange(tz, startDate, endDate) : localDayRange(startDate, endDate);
  // 业务发生日期边界：logDate 以「服务器本地零点」入库（日期值语义），
  // 因此不能用用户时区偏移，否则东八区会把 11-25 的日期值算成 11-24。
  const bizRange = localDayRange(startDate, endDate);

  let dateWhere: Record<string, unknown> = {};
  if (dateField === "logDate") {
    const ors: Record<string, unknown>[] = [];
    if (Object.keys(bizRange).length) ors.push({ logDate: bizRange });
    if (Object.keys(entryRange).length) ors.push({ logDate: null, createdAt: entryRange });
    if (ors.length) dateWhere = { OR: ors };
  } else if (Object.keys(entryRange).length) {
    dateWhere = { createdAt: entryRange };
  }

  return {
    orgId,
    ...(orgMemberId ? { orgMemberId } : {}),
    ...dateWhere,
    ...(type === "active" ? { active: true } : type === "archive" ? { active: false } : {}),
    ...(timeSlotId ? { timeSlotId } : {}),
    ...(templateId ? { pointTemplateId: templateId } : {}),
    ...(direction === "plus" ? { point: { gt: 0 } } : direction === "minus" ? { point: { lt: 0 } } : {}),
  };
}

/** 分值/余额浮点运算后统一保留 6 位小数，避免 0.1+0.2=0.30000000000000004 */
export function roundPoint(n: number, dp = 6): number {
  const f = 10 ** dp;
  return Math.round((n + Number.EPSILON) * f) / f;
}
