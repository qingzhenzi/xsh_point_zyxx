/** 考勤组件共享常量与纯函数工具（无 Vue 依赖） */

export const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
export const STATUS_TEXT: Record<string, string> = { normal: "正常", late: "迟到", early: "早退", late_early: "迟到+早退" };
export const STATUS_TAG: Record<string, string> = { normal: "success", late: "warning", early: "warning", late_early: "danger", absent: "default" };
export const REVIEW_TEXT: Record<string, string> = { pending: "待审核", done: "完成", questioned: "未完成" };
export const REVIEW_TAG: Record<string, string> = { pending: "warning", done: "success", questioned: "danger" };
export const EVENT_TEXT: Record<string, string> = { clock_in: "上班打卡", clock_out: "下班打卡", review_done: "审核完成", review_questioned: "审核未完成", archive: "归档", restore: "恢复" };
export const REVIEW_TARGET_TAG: Record<string, { type: "primary" | "success"; text: string }> = {
  in: { type: "primary", text: "上班打卡" },
  out: { type: "success", text: "下班打卡" },
};

/** ISO 时间 → HH:mm（本地时区） */
export function hm(v: string | null | undefined): string {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** yyyy-MM-dd → 「M月D日 周X」 */
export function dateLabel(date: string): string {
  const [, m, d] = date.split("-");
  const wd = WEEKDAYS[new Date(date + "T00:00:00Z").getUTCDay()];
  return `${Number(m)}月${Number(d)}日 周${wd}`;
}

/** 本地日期 yyyy-MM-dd */
export function fmtLocal(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** 包含今天的一周范围 [周一, 周日] */
export function weekRange(dateStr: string): [string, string] {
  const d = new Date(dateStr + "T00:00:00");
  const wd = (d.getDay() + 6) % 7; // 周一=0
  const start = new Date(d);
  start.setDate(d.getDate() - wd);
  const end = new Date(start);
  end.setDate(start.getDate() + 6);
  return [fmtLocal(start), fmtLocal(end)];
}

/** 打卡时刻的北京（UTC+8）日期与时分 */
export function cnParts(iso: string): { date: string; time: string } {
  const d = new Date(new Date(iso).getTime() + 8 * 3600e3);
  return { date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) };
}

/** 补卡判定：打卡时刻的北京日期晚于归属日；下班卡次日凌晨 00:00~05:59 跨零点豁免 */
export function makeupAt(r: { clockInAt?: string | null; clockOutAt?: string | null; date: string }): string | null {
  const cin = r.clockInAt ? cnParts(r.clockInAt) : null;
  if (cin && cin.date > r.date) return r.clockInAt!;
  const cout = r.clockOutAt ? cnParts(r.clockOutAt) : null;
  if (cout && cout.date > r.date && cout.time >= "06:00") return r.clockOutAt!;
  return null;
}

/** 补卡自动备注：何时补打 */
export function makeupText(r: { clockInAt?: string | null; clockOutAt?: string | null; date: string }): string {
  const t = makeupAt(r);
  if (!t) return "";
  const p = cnParts(t);
  return `补卡于 ${Number(p.date.slice(5, 7))}月${Number(p.date.slice(8, 10))}日 ${p.time}`;
}

/** 备注按长度分档自适应字号/行数 */
export function noteClass(s: string): string {
  return s.length <= 24 ? "n1" : s.length <= 60 ? "n2" : "n3";
}

/** 打卡流水事件（event-log 接口行） */
export type LogEvent = {
  id: string;
  action: "in" | "out";
  note: string;
  proxy: boolean;
  operatorName: string;
  at: string;
  batch: boolean;
  recordId: string;
  memberId: string;
  memberName: string;
  date: string;
  status: string;
  slotName: string;
};

export type MemberLite = { id: string; name: string; userId: string | null };
