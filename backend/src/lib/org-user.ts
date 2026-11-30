/**
 * 组织成员列表/导出共用的筛选条件构建。
 * 支持参数：
 * - q          关键词：姓名 / 描述 / 绑定账号邮箱（模糊）
 * - active     true | false | all；默认 true（未归档），all 表示含归档
 * - bound      yes | no（是否绑定系统账号）
 * - groupId    所在组（组员关系）
 * - workTemplateId 组内工作模板
 * - minPoint / maxPoint 积分余额范围（无积分记录视为 0）
 * 返回值同时给出 orderBy 排序（sort: createdAt | name | point, order: asc | desc）
 */
import { splitKeywords } from "./keywords";

export function buildOrgMemberWhere(
  sp: URLSearchParams,
  mentionedIds: string[] = [],
  opts: { skipQuery?: boolean } = {}
) {
  const orgId = sp.get("orgId") || "";
  const q = sp.get("q")?.trim();
  const active = sp.get("active");
  const bound = sp.get("bound");
  const groupId = sp.get("groupId") || undefined;
  const workTemplateId = sp.get("workTemplateId") || undefined;
  const minPoint = sp.get("minPoint");
  const maxPoint = sp.get("maxPoint");
  const sort = sp.get("sort");
  const order = sp.get("order") === "asc" ? "asc" : "desc";

  const and: Record<string, unknown>[] = [];

  if (q && !opts.skipQuery) {
    // 多关键字（空格/标点分隔）OR 模糊：任一关键字命中姓名/描述/绑定邮箱即命中；
    // mentionedIds = 查询文本中直接包含的成员姓名（整句/名单粘贴场景，反向匹配），一并作为 OR 条件
    const kws = splitKeywords(q);
    const ors: Record<string, unknown>[] = kws.flatMap((kw) => [
      { name: { contains: kw } },
      { description: { contains: kw } },
      { user: { email: { contains: kw } } },
    ]);
    for (const id of mentionedIds) ors.push({ id });
    if (ors.length) and.push({ OR: ors });
  }
  if (active === "false") and.push({ active: false });
  else if (active !== "all") and.push({ active: true }); // 默认仅未归档
  if (bound === "yes") and.push({ userId: { not: null } });
  if (bound === "no") and.push({ userId: null });
  if (groupId) and.push({ groupMembers: { some: { groupId } } });
  if (workTemplateId) and.push({ groupMembers: { some: { workTemplateId } } });

  const gte = minPoint !== null && minPoint !== "" ? Number(minPoint) : undefined;
  const lte = maxPoint !== null && maxPoint !== "" ? Number(maxPoint) : undefined;
  if (Number.isFinite(gte) || Number.isFinite(lte)) {
    const range: { gte?: number; lte?: number } = {};
    if (Number.isFinite(gte)) range.gte = gte;
    if (Number.isFinite(lte)) range.lte = lte;
    // 无积分记录的成员余额视为 0：当 0 落在范围内时也应命中
    const zeroMatches = (gte ?? -Infinity) <= 0 && 0 <= (lte ?? Infinity);
    and.push({
      OR: [{ point: { is: { point: range } } }, ...(zeroMatches ? [{ point: null }] : [])],
    });
  }

  // 排序（白名单）
  type OrderBy = Record<string, "asc" | "desc" | { point: "asc" | "desc" }>;
  let orderBy: OrderBy = { createdAt: order };
  if (sort === "name") orderBy = { name: order };
  else if (sort === "point") orderBy = { point: { point: order } };

  return {
    where: {
      orgId,
      ...(and.length ? { AND: and } : {}),
    },
    orderBy: [orderBy, { id: "desc" as const }],
  };
}
