/**
 * 解析 YYYY-MM-DD 查询参数。
 * 不校验会产生 `new Date("abcT00:00:00")` → Invalid Date → Prisma 抛错 → 500，
 * 免登录接口可被一行 curl 刷出无限 500。这里统一返回：
 *   undefined = 未传；null = 非法；Date = 合法
 */
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MIN_YEAR = 1970;
const MAX_YEAR = 2100;

export function parseDayParam(
  value: string | null | undefined,
  endOfDay: boolean
): Date | null | undefined {
  if (!value) return undefined;
  if (!DAY_RE.test(value)) return null;

  const year = Number(value.slice(0, 4));
  if (!Number.isFinite(year) || year < MIN_YEAR || year > MAX_YEAR) return null;

  const date = new Date(`${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}`);
  if (Number.isNaN(date.getTime())) return null;

  // 反查格式化结果，拦住 2026-02-31 这类“能被 Date 自动进位”的日期
  const [y, m, d] = value.split("-").map(Number);
  if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) return null;

  return date;
}

export const INVALID_DATE_MESSAGE = "日期格式应为 YYYY-MM-DD";
