/**
 * 多关键字模糊匹配（与后端 splitKeywords 口径一致）：
 * 按空白拆词，任一关键字命中任一字段子串即算命中（OR）。
 * 例："许四 叶" 能同时搜出「许四」「叶许四」及姓名含"叶"的其他成员。
 */
export function matchKeywords(q: string, fields: Array<string | null | undefined>, max = 10): boolean {
  const tokens = (q ?? "").trim().split(/\s+/).filter(Boolean).slice(0, max);
  if (!tokens.length) return true;
  const hay = fields.filter((f): f is string => !!f).map((f) => f.toLowerCase());
  return tokens.some((t) => hay.some((f) => f.includes(t.toLowerCase())));
}
