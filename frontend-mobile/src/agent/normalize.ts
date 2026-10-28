import type { AgentMember } from "./types";

/** 全角转半角 + 统一标点 + 压缩空白；不改变中文语义 */
export function normalizeText(input: string): string {
  return String(input ?? "")
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, " ")
    .replace(/[，、；：]/g, (ch) => ({ "，": ",", "、": ",", "；": ";", "：": ":" })[ch] ?? ch)
    .replace(/[。！？]/g, (ch) => ({ "。": ".", "！": "!", "？": "?" })[ch] ?? ch)
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  壹: 1,
  二: 2,
  两: 2,
  贰: 2,
  三: 3,
  叁: 3,
  四: 4,
  肆: 4,
  五: 5,
  伍: 5,
  六: 6,
  陆: 6,
  七: 7,
  柒: 7,
  八: 8,
  捌: 8,
  九: 9,
  玖: 9,
};

const CN_UNITS: Record<string, number> = {
  十: 10,
  拾: 10,
  百: 100,
  佰: 100,
  千: 1000,
  仟: 1000,
};

/** 解析阿拉伯数字 / 中文数字 / 正负号；失败返回 null */
export function parseNumberToken(token: unknown): number | null {
  if (typeof token === "number") return Number.isFinite(token) ? token : null;
  const raw = normalizeText(String(token ?? "")).replace(/\s+/g, "").replace(/分$/, "");
  if (!raw) return null;

  const sign = raw.startsWith("-") || raw.startsWith("负") ? -1 : 1;
  const body = raw.replace(/^[+\-负]/, "");
  if (/^\d+(?:\.\d+)?$/.test(body)) return sign * Number(body);

  // 简单中文数字：一万以内（组织积分场景足够）
  let total = 0;
  let section = 0;
  let current = 0;
  let saw = false;
  for (const ch of body) {
    if (ch in CN_DIGITS) {
      current = CN_DIGITS[ch];
      saw = true;
    } else if (ch in CN_UNITS) {
      const unit = CN_UNITS[ch];
      section += (current || 1) * unit;
      current = 0;
      saw = true;
    } else {
      return null;
    }
  }
  if (!saw) return null;
  total = section + current;
  return sign * total;
}

/** 姓名归一化：去空白/标点/括号内容/常见称谓 */
export function normalizeName(input: string): string {
  return normalizeText(input)
    .replace(/[()（）[\]【】<>《》"'“”‘’]/g, "")
    .replace(/同学|老师|先生|女士|同志/g, "")
    .replace(/[\s.,;:!?~`|/\\]/g, "")
    .toLowerCase();
}

/** 编辑距离（限制最大计算长度，避免超长文本卡顿） */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  if (a.length > 40 || b.length > 40) return Math.max(a.length, b.length);
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
      );
    }
    prev = cur;
  }
  return prev[b.length];
}

export interface MemberMatch {
  status: "ok" | "ambiguous" | "none";
  member?: AgentMember;
  candidates: { member: AgentMember; score: number }[];
}

/**
 * 把用户/模型给出的姓名解析为组织成员。
 * 规则从严格到宽松：完全相同 → 包含 → 编辑距离近似。
 * 只在“最相似且唯一”时返回 ok；否则把候选交给用户点选（绝不在不确定时执行）。
 */
export function resolveMember(raw: string, members: AgentMember[]): MemberMatch {
  const q = normalizeName(raw);
  if (!q) return { status: "none", candidates: [] };

  const exact = members.filter((m) => normalizeName(m.name) === q);
  if (exact.length === 1) return { status: "ok", member: exact[0], candidates: [{ member: exact[0], score: 1 }] };
  if (exact.length > 1) {
    return {
      status: "ambiguous",
      candidates: exact.map((m) => ({ member: m, score: 1 })),
    };
  }

  // 包含：支持“张”匹配“张三”吗？单字太宽，要求查询至少 2 字，或成员名包含查询且查询是完整名
  const contains = members
    .map((m) => {
      const n = normalizeName(m.name);
      let score = 0;
      if (n.includes(q) || q.includes(n)) {
        const min = Math.min(n.length, q.length);
        const max = Math.max(n.length, q.length);
        score = min >= 2 ? 0.8 + (min / max) * 0.15 : 0.4;
      }
      return { member: m, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  if (contains.length) {
    const top = contains[0];
    const second = contains[1];
    if (!second || top.score - second.score >= 0.1) {
      return { status: "ok", member: top.member, candidates: contains.slice(0, 5) };
    }
    return { status: "ambiguous", candidates: contains.slice(0, 5) };
  }

  // 近似：按长度收紧阈值，避免把两个完全不同的短姓名匹配上
  const maxDistance = q.length <= 2 ? 1 : q.length <= 4 ? 1 : 2;
  const fuzzy = members
    .map((m) => {
      const n = normalizeName(m.name);
      const d = levenshtein(q, n);
      const ratio = 1 - d / Math.max(q.length, n.length, 1);
      const score = ratio >= 0.5 && d <= maxDistance ? ratio : 0;
      return { member: m, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  if (!fuzzy.length) return { status: "none", candidates: [] };
  const top = fuzzy[0];
  const second = fuzzy[1];
  if (!second || top.score - second.score >= 0.15) {
    return { status: "ok", member: top.member, candidates: fuzzy.slice(0, 5) };
  }
  return { status: "ambiguous", candidates: fuzzy.slice(0, 5) };
}

/** 拆分姓名列表（逗号/顿号/斜杠/和/与/跟/及）；英文名中的空格不拆 */
export function splitNameList(input: string): string[] {
  return normalizeText(input)
    .replace(/和|与|跟|及/g, ",")
    .split(/[,;/|]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 带符号的积分展示：+5 / -2 / 0 */
export function formatSignedPoint(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

/** 生成稳定但不含敏感信息的短 id */
export function shortId(prefix = "m"): string {
  const rand = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}
