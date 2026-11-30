/**
 * 搜索命中高亮：把查询词在文本中的字面命中区间切出来，供 <HighlightText> 渲染。
 *
 * 与后端 splitKeywords / 移动端 matchKeywords 同一拆分口径（空白 + 中英文标点）。
 * 拼音首字母（zkn → 许四）没有字面区间，不做高亮——排序已经把它排在前面，
 * 强行高亮会标错字，不如保持干净。
 */
export interface HighlightSegment {
  text: string;
  hit: boolean;
}

const SEP_RE = /[\s,，、;；:：!！?？()（）[\]【】<>《》"'“”‘’/\\|]+/u;

/** 查询词拆分（与后端口径一致） */
export function splitQuery(q: string | null | undefined, max = 12): string[] {
  const tokens = (q ?? "")
    .trim()
    .split(SEP_RE)
    .map((t) => t.trim())
    .filter(Boolean);
  return tokens.length > max ? tokens.slice(0, max) : tokens;
}

/** 文本 → 高亮片段（无命中时返回单个普通片段） */
export function highlightSegments(text: string, query: string | null | undefined): HighlightSegment[] {
  if (!text) return [];
  const tokens = splitQuery(query);
  if (!tokens.length) return [{ text, hit: false }];

  const lower = text.toLowerCase();
  const ranges: Array<[number, number]> = [];

  for (const raw of tokens) {
    const token = raw.toLowerCase();
    if (!token) continue;
    let from = 0;
    while (from <= lower.length) {
      const idx = lower.indexOf(token, from);
      if (idx < 0) break;
      ranges.push([idx, idx + token.length]);
      from = idx + Math.max(1, token.length);
    }
  }
  if (!ranges.length) return [{ text, hit: false }];

  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const [start, end] of ranges) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }

  const segments: HighlightSegment[] = [];
  let pos = 0;
  for (const [start, end] of merged) {
    if (start > pos) segments.push({ text: text.slice(pos, start), hit: false });
    segments.push({ text: text.slice(start, end), hit: true });
    pos = end;
  }
  if (pos < text.length) segments.push({ text: text.slice(pos), hit: false });
  return segments;
}
