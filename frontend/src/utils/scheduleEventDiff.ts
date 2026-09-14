import type { ScheduleEvent } from "@/api";

/** 一条字段的变动（from/to 为展示文本，"-" 表示空） */
export interface EventFieldChange {
  label: string;
  from: string;
  to: string;
}

const EMPTY = "-";

function fmtExpire(v?: string | null): string {
  if (!v) return EMPTY;
  return new Date(v).toLocaleString("zh-CN", { hour12: false });
}

function tplLabel(name?: string | null, point?: number | null): string {
  if (!name) return EMPTY;
  return point != null ? `${name}（${point}分）` : name;
}

/** 事件行还原「发生后」的日程状态：行内自身字段 + 快照里的引用名 */
function stateOf(ev: ScheduleEvent): Record<string, string> {
  const s = ev.snapshot ?? {};
  const timeSlot = s.timeSlotName
    ? s.timeSlotRange
      ? `${s.timeSlotName}（${s.timeSlotRange}）`
      : s.timeSlotName
    : EMPTY;
  // 多时段：事件上的时段快照列表；老事件回落主时段
  const slots = (ev.slots ?? []).map((x) => x.name).join("、") || timeSlot;
  return {
    title: ev.title || EMPTY,
    memberName: s.memberName || EMPTY,
    timeSlot: slots,
    expireTime: ev.expireTime ? fmtExpire(ev.expireTime) : EMPTY,
    workTemplateName: s.workTemplateName || EMPTY,
    pointTemplate: s.pointTemplateName ? tplLabel(s.pointTemplateName, s.pointTemplatePoint) : EMPTY,
    failPointTemplate: s.failPointTemplateName ? tplLabel(s.failPointTemplateName, s.failPointTemplatePoint) : EMPTY,
    content: ev.content || EMPTY,
  };
}

const FIELDS: { key: string; label: string }[] = [
  { key: "title", label: "标题" },
  { key: "memberName", label: "负责成员" },
  { key: "timeSlot", label: "时段" },
  { key: "expireTime", label: "过期时间" },
  { key: "workTemplateName", label: "工作模板" },
  { key: "pointTemplate", label: "完成奖励" },
  { key: "failPointTemplate", label: "失败触发" },
  { key: "content", label: "说明" },
];

/** 修改事件的字段级差异（与前一条事件对比；events 需按时间正序） */
export function scheduleEventChanges(ev: ScheduleEvent, prev?: ScheduleEvent | null): EventFieldChange[] {
  const cur = stateOf(ev);
  if (!prev) return [];
  const before = stateOf(prev);
  return FIELDS.filter((f) => before[f.key] !== cur[f.key]).map((f) => ({
    label: f.label,
    from: before[f.key],
    to: cur[f.key],
  }));
}

/** 创建/定时生成事件：列出初始配置中非空的字段 */
export function scheduleEventInitial(ev: ScheduleEvent): { label: string; to: string }[] {
  const cur = stateOf(ev);
  return FIELDS.filter((f) => cur[f.key] !== EMPTY).map((f) => ({ label: f.label, to: cur[f.key] }));
}
