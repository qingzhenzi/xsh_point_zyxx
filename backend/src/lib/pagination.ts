/** 查询参数解析为整数：缺省/空串/非法值回退默认值，其余向下取整 */
function toInt(raw: string | null, fallback: number): number {
  if (raw === null || raw.trim() === "") return fallback;
  const n = Math.floor(Number(raw));
  return Number.isFinite(n) ? n : fallback;
}

/** 从 URL 查询参数解析分页参数 */
export function getPagination(sp: URLSearchParams) {
  // 必须取整：2.5 这类非整数直接传给 Prisma 会 500
  const page = Math.max(1, toInt(sp.get("page"), 1));
  const pageSize = Math.min(100, Math.max(1, toInt(sp.get("pageSize"), 20)));
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
}

/** 统一分页响应结构 */
export interface PagedResult<T> {
  total: number;
  page: number;
  pageSize: number;
  list: T[];
}
