/** 日期分组工具：流水按本地日期折叠成天卡片时共用 */

/** 本地日期键（YYYY-MM-DD） */
export function dayKey(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 流水天分组键：优先业务发生日期（补记/考勤/日程的 logDate），没有则退回入账日期 */
export function logDayKey(l: { logDate?: string | null; createdAt: string }) {
  return dayKey(l.logDate ?? l.createdAt);
}

/** 天卡片标题：今天/昨天 优先，其余「M月D日 周X」 */
export function dayLabel(key: string) {
  const today = dayKey(new Date().toISOString());
  if (key === today) return "今天";
  if (key === dayKey(new Date(Date.now() - 86400000).toISOString())) return "昨天";
  const d = new Date(`${key}T00:00:00`);
  const wd = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][d.getDay()];
  return `${d.getMonth() + 1}月${d.getDate()}日 ${wd}`;
}
