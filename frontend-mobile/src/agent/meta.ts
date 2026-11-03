import type { AgentContext, AgentTemplate } from "./types";
import { normalizeName } from "./normalize";

/**
 * 备注：抓「备注/说明/原因/因为/记上」后面的**整段说明**，不是第一个逗号就截断。
 *
 * 真实需求里的备注经常是详细一段话：
 *   「给张三加2分，备注：周三检查发现地面有垃圾，已提醒整改」
 * 早期实现用 `[^,;。\n]{1,80}`，遇到第一个逗号就停，只剩「周三检查发现地面有垃圾」的前半句。
 * 现在：从关键词后一直取到下一个**动作**开始（“然后再给…/顺便扣…”）或句尾，
 * 保留内部标点，去掉首尾语气标点，最长 200 字（与后端/提示词约定一致）。
 */
const NOTE_KEY = /(?:备注一下|备注|说明|原因|因为|记上|补记)[:：]?\s*/;
const NEXT_ACTION = /(?:[,，;；]\s*)?(?:然后|随后|再给|再帮|再扣|顺便|另外|并且给|同时给|接着)(?=[^，。；]*?(?:加|扣|提交|打开|查))/;
const MAX_NOTE = 200;

export function extractNote(text: string): { note?: string; rest: string } {
  const m = NOTE_KEY.exec(text);
  if (!m) return { rest: text };
  const after = text.slice(m.index + m[0].length);
  const cut = NEXT_ACTION.exec(after);
  const raw = cut ? after.slice(0, cut.index) : after;
  const note = raw
    .replace(/^[：:，,、\s]+/, "")
    .replace(/[。！!？?；;，,、\s]+$/, "")
    .trim()
    .slice(0, MAX_NOTE);
  const rest = `${text.slice(0, m.index)} ${cut ? after.slice(cut.index) : ""}`;
  if (!note) return { rest };
  return { note, rest };
}

/** 日期：今天/昨天/前天/大前天、M月D日、YYYY-MM-DD、YYYY/M/D → YYYY-MM-DD（不猜年份：无年份用当前年） */
export function extractDate(text: string, now = new Date()): string | undefined {
  const t = String(text ?? "");
  const pad = (n: number) => String(n).padStart(2, "0");
  const fmt = (y: number, m: number, d: number) =>
    Number.isFinite(y) && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${y}-${pad(m)}-${pad(d)}` : undefined;
  const shift = (days: number) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
    return fmt(d.getFullYear(), d.getMonth() + 1, d.getDate());
  };

  const iso = /(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})\s*[日号]?/.exec(t);
  if (iso) return fmt(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  if (/大前天/.test(t)) return shift(-3);
  if (/前天/.test(t)) return shift(-2);
  if (/昨天|昨日/.test(t)) return shift(-1);
  if (/今天|今日|当天/.test(t)) return fmt(now.getFullYear(), now.getMonth() + 1, now.getDate());

  // 没有年份的「10月16号 / 10月16日」
  const md = /(?:^|[^\d])(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/.exec(t);
  if (md) return fmt(now.getFullYear(), Number(md[1]), Number(md[2]));
  return undefined;
}

/**
 * 场景化备注补全（「AI 根据环境生成备注」）。
 *
 * 原则：只用**已知事实**补全，绝不编造原因。
 * - 用户/模型已给备注：只补日期前缀（“迎新” → “2026-11-03 迎新”），已有日期则不重复；
 * - 没给备注：按场景合成事实性备注——代打卡 → “2026-11-03 上午 上班代打卡”；
 *   积分带模板/时段 → “2026-11-03 上午 <模板名>”；只有时段 → “2026-11-03 上午”；
 * - 什么事实都没有 → 返回 undefined（宁可不写，也不瞎编）。
 */
export function localDateString(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

const HAS_DATE = /(\d{4}\s*[-/年]\s*\d{1,2}\s*[-/月]\s*\d{1,2})|(\d{1,2}\s*月\s*\d{1,2}\s*[日号])/;

export interface NoteFacts {
  /** 用户/模型给的原始备注 */
  note?: string;
  /** 业务日期（YYYY-MM-DD）；不传用今天 */
  date?: string;
  now?: Date;
  templateName?: string;
  slotName?: string;
  /** 场景：积分调整 / 代打卡 / 日程提交 */
  scenario?: "point" | "clock" | "schedule";
  /** 代打卡方向或日程结果 */
  action?: "in" | "out" | "done" | "failed";
  /** 积分调整的方向（用于无任何依据时兜底「日常加分/扣分」） */
  point?: number;
  /** 日程标题（日程场景） */
  scheduleTitle?: string;
}

/**
 * 补备注的优先级：
 * 1. 有备注 → 补日期前缀；
 * 2. 有场景事实（模板/时段/考勤动作/日程）→ 日期 + 事实；
 * 3. **什么依据都没有也要补一条最基本的**：日期 + 操作类型
 *    （“2026-11-03 日常加分 / 日常扣分 / 提交完成申请：打扫卫生”），保证每条流水可追溯。
 */
export function enrichNote(facts: NoteFacts): string | undefined {
  const date = facts.date?.trim() || localDateString(facts.now ?? new Date());
  const base = String(facts.note ?? "").trim();
  if (base) {
    const withDate = HAS_DATE.test(base) ? base : `${date} ${base}`;
    return withDate.slice(0, 200);
  }
  const slot = String(facts.slotName ?? "").trim();
  if (facts.scenario === "clock") {
    const actionText = facts.action === "out" ? "下班" : "上班";
    return `${date}${slot ? ` ${slot}` : ""} ${actionText}代打卡`.slice(0, 200);
  }
  if (facts.scenario === "schedule") {
    const actionText = facts.action === "failed" ? "提交失败申请" : "提交完成申请";
    const title = String(facts.scheduleTitle ?? "").trim();
    return `${date} ${actionText}${title ? `：${title}` : ""}`.slice(0, 200);
  }
  const tpl = String(facts.templateName ?? "").trim();
  if (tpl) return `${date}${slot ? ` ${slot}` : ""} ${tpl}`.slice(0, 200);
  if (slot) return `${date} ${slot}`.slice(0, 200);
  // 无任何依据：也补日期 + 操作类型，不留空
  const point = facts.point;
  const kind = point == null ? "积分调整" : point > 0 ? "日常加分" : point < 0 ? "日常扣分" : "积分记录";
  return `${date} ${kind}`.slice(0, 200);
}

/** 模板：优先完整模板名，其次去掉“模板/加分/扣分”等泛词后做包含匹配 */
export function extractTemplate(text: string, ctx: AgentContext): { template?: AgentTemplate; rest: string } {
  const n = normalizeName(text);
  let best: AgentTemplate | undefined;
  let bestLen = 0;
  for (const t of ctx.templates) {
    const tn = normalizeName(t.name);
    if (tn.length >= 2 && n.includes(tn) && tn.length > bestLen) {
      best = t;
      bestLen = tn.length;
    }
  }
  if (!best) {
    const q = n.replace(/模板|加分|扣分|用|按|使用|给|为|帮|把|将|请|麻烦|一下|记|一次|的|分/g, "");
    if (q.length >= 2) {
      for (const t of ctx.templates) {
        const tn = normalizeName(t.name);
        if (tn.length >= 2 && (tn.includes(q) || q.includes(tn)) && tn.length > bestLen) {
          best = t;
          bestLen = tn.length;
        }
      }
    }
  }
  if (!best) return { rest: text };
  let rest = text.split(best.name).join(" ");
  rest = rest.replace(/(?:用|按|使用)?\s*模板\s*/g, " ");
  return { template: best, rest };
}

/** 时段：上下文里的上午/中午/下午等 */
export function extractSlot(text: string, ctx: AgentContext): { slotName?: string; rest: string } {
  const n = normalizeName(text);
  let best: string | undefined;
  for (const s of ctx.slots) {
    const sn = normalizeName(s.name);
    if (sn && n.includes(sn) && (!best || sn.length > normalizeName(best).length)) best = s.name;
  }
  if (!best) return { rest: text };
  const rest = text
    .replace(new RegExp(`(?:时段|时间)?\\s*${escapeRe(best)}\\s*(?:时段|的)?`, "g"), " ")
    .replace(/算|记在|按|的/g, " ");
  return { slotName: best, rest };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
