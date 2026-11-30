/**
 * 组织成员/用户搜索：多关键字 + 拼音首字母 + 全拼 + 子序列，按相关度排序。
 *
 * 设计目标（对齐移动端「搜索框用最好的」）：
 * - 输入「zkn」能命中「许四」（拼音首字母）；
 * - 输入「zhongkang」或「kangnan」能命中（全拼）；
 * - 输入「钟南」能命中（中文子序列）；
 * - 多关键字（空格/标点分隔）保持「任一命中」的宽松口径（兼容粘贴名单），
 *   但按「命中词数 → 相关度」排序，交集优先；
 * - 查询文本里直接包含成员全名（粘贴整句/名单）时反向命中并加权；
 * - 结果稳定：同分时保持原顺序，避免翻页抖动。
 *
 * 性能：每个文本的拼音信号做 LRU 缓存；组织成员通常在千级以内，
 * 搜索时一次性取候选并在内存中排序，避免为拼音能力引入数据库列/索引。
 */
import { pinyin } from "pinyin-pro";

const CJK_RE = /[\u3400-\u9fff]/;
const SEP_RE = /[\s,，、;；:：!！?？()（）[\]【】<>《》"'“”‘’/\\|]+/u;
const CACHE_MAX = 8000;

export interface Signals {
  /** NFKC + 小写后的原文 */
  text: string;
  /** 全拼（无声调，小写） */
  py: string;
  /** 拼音首字母（小写） */
  ini: string;
}

const signalCache = new Map<string, Signals>();

function normalize(s: string): string {
  return s.normalize("NFKC").toLowerCase();
}

/** 文本 → 搜索信号（带缓存） */
export function signalsOf(raw: string): Signals {
  const cached = signalCache.get(raw);
  if (cached) return cached;

  const text = normalize(raw);
  let py = text;
  let ini = text;
  if (CJK_RE.test(raw)) {
    try {
      const full = pinyin(raw, { toneType: "none", type: "array" }).join("");
      const first = pinyin(raw, { pattern: "first", toneType: "none", type: "array" }).join("");
      if (full) py = normalize(full);
      if (first) ini = normalize(first);
    } catch {
      /* 拼音转换失败时退回原文匹配，不影响搜索 */
    }
  }

  const sig: Signals = { text, py, ini };
  if (signalCache.size >= CACHE_MAX) {
    const oldest = signalCache.keys().next().value;
    if (oldest !== undefined) signalCache.delete(oldest);
  }
  signalCache.set(raw, sig);
  return sig;
}

/** 查询词拆分：与后端 splitKeywords 口径一致（空白 + 中英文标点） */
export function splitQuery(q: string | null | undefined, max = 12): string[] {
  const tokens = normalize(q ?? "")
    .split(SEP_RE)
    .map((t) => t.trim())
    .filter(Boolean);
  return tokens.length > max ? tokens.slice(0, max) : tokens;
}

function isCjkToken(token: string): boolean {
  return CJK_RE.test(token);
}

/** token 的字符是否按顺序出现在 text 中（允许中间夹字） */
function isSubsequence(text: string, token: string): boolean {
  if (!token) return false;
  let i = 0;
  for (const ch of text) {
    if (ch === token[i]) i++;
    if (i >= token.length) return true;
  }
  return false;
}

/** 单个查询词对一个文本的匹配分（0 = 不命中） */
export function tokenScore(token: string, sig: Signals): number {
  if (!token) return 0;
  if (token === sig.text) return 160;

  const idx = sig.text.indexOf(token);
  if (idx >= 0) {
    const posBonus = idx === 0 ? 14 : Math.max(0, 12 - idx);
    return 110 + posBonus + Math.min(token.length, 12) * 2;
  }

  // 拼音首字母：zkn → 许四
  if (sig.ini.startsWith(token)) return 102 + Math.min(token.length, 12);
  if (sig.ini.includes(token)) return 90;

  // 全拼：zhongkang / kangnan
  if (sig.py.startsWith(token)) return 84;
  if (sig.py.includes(token)) return 72;

  // 中文子序列：钟南 → 许四；拉丁子序列：zhn → zhang...（至少 3 位，避免 zs 这类短串噪声）
  if (isCjkToken(token) && isSubsequence(sig.text, token)) return 52;
  if (!isCjkToken(token) && token.length >= 3 && isSubsequence(sig.ini, token)) return 42;

  return 0;
}

export interface Ranked<T> {
  item: T;
  /** 相关度总分（越大越靠前） */
  score: number;
  /** 命中的查询词数量（多词交集优先） */
  matched: number;
}

/**
 * 对候选集合做搜索 + 排序。
 * @param fieldsOf 返回可搜索字段，**第 0 个必须是主字段（姓名）**，用于反向「整句包含姓名」命中与更高权重。
 */
export function rankByQuery<T>(
  items: T[],
  query: string,
  fieldsOf: (item: T) => Array<string | null | undefined>
): Ranked<T>[] {
  const tokens = splitQuery(query);
  if (!tokens.length) return items.map((item) => ({ item, score: 0, matched: 0 }));

  const qNorm = normalize(query.trim());
  const out: Ranked<T>[] = [];

  for (const item of items) {
    const fields = fieldsOf(item)
      .map((f) => (f == null ? "" : String(f)))
      .filter((f) => f.length > 0);
    if (!fields.length) continue;

    let total = 0;
    let matched = 0;

    for (const token of tokens) {
      let best = 0;
      for (let i = 0; i < fields.length; i++) {
        const s = tokenScore(token, signalsOf(fields[i])) * (i === 0 ? 1 : 0.55);
        if (s > best) best = s;
      }
      if (best > 0) {
        matched++;
        total += best;
      }
    }

    // 反向命中：查询文本里直接包含成员姓名（粘贴整句/名单），加权但不虚增命中词数
    const name = fields[0];
    if (name && Array.from(name).length >= 2 && qNorm.includes(normalize(name))) {
      matched = Math.max(matched, 1);
      total += 130;
    }

    if (matched > 0) out.push({ item, score: total, matched });
  }

  // 稳定排序：命中词数 → 相关度；同分保持原顺序
  out.sort((a, b) => b.matched - a.matched || b.score - a.score);
  return out;
}
