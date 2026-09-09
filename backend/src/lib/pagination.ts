/** 从 URL 查询参数解析分页参数 */
export function getPagination(sp: URLSearchParams) {
  const page = Math.max(1, Number(sp.get("page") ?? 1) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(sp.get("pageSize") ?? 20) || 20));
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
}

/** 统一分页响应结构 */
export interface PagedResult<T> {
  total: number;
  page: number;
  pageSize: number;
  list: T[];
}
