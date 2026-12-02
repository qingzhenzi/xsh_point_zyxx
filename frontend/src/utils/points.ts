/**
 * 积分/余额显示：最多 2 位小数，至少 1 位（整数补 .0，避免看起来“没有小数”）；
 * 可选正号；-0 归零。数量类字段（人数/条数）不要用本函数。
 */
export function fmtPoint(n: number, opts: { sign?: boolean; minDp?: number } = {}): string {
  const v = Math.round((Number(n) || 0) * 100) / 100;
  const minDp = opts.minDp ?? 1;
  let s = Math.abs(v).toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
  const dp = s.includes(".") ? s.split(".")[1].length : 0;
  if (dp < minDp) s = Math.abs(v).toFixed(minDp);
  if (v < 0) return `-${s}`;
  return opts.sign && v > 0 ? `+${s}` : s;
}
