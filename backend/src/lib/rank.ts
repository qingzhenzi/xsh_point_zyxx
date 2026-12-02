/**
 * 并列名次：同分同名次，下一名跳号（competition ranking，1,1,3…）。
 * items 必须已按目标顺序排好（降序或升序），key 为排序键。
 */
export function competitionRankMap<T>(items: T[], key: (item: T) => number): Map<number, number> {
  const map = new Map<number, number>();
  let last: number | undefined;
  let rank = 0;
  items.forEach((item, i) => {
    const value = key(item);
    if (i === 0 || value !== last) {
      rank = i + 1;
      last = value;
    }
    map.set(value, rank);
  });
  return map;
}
