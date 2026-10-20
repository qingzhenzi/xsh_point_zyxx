/**
 * 搜索关键字拆分：按空白拆成多个词，多关键字之间为「或」关系——
 * 任一关键字命中任一可搜索字段，即算命中（子串模糊匹配）。
 * 例："许四 叶" → ["许四", "叶"]，姓名含"许四"或"叶"（或"叶许四"）的成员都会返回。
 *
 * max 上限防止超长输入拼出过大的 OR 查询。
 */
export function splitKeywords(q: string | null | undefined, max = 10): string[] {
  const tokens = (q ?? "").trim().split(/\s+/).filter(Boolean);
  return tokens.length > max ? tokens.slice(0, max) : tokens;
}
