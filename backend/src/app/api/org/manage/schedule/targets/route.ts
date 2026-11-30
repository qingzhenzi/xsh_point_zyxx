import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError } from "@/lib/response";
import { rankByQuery } from "@/lib/fuzzy";

/**
 * 日程场景轻量目标列表（成员/分组；仅需日程读权限）。
 * 日程创建/换人只需要 id+name，不必为选人放开 member.manage / group.manage 读权限：
 * - kind=member（默认）：启用中的组织成员 [{ id, name, description }]
 * - kind=group：启用中的分组（含组内成员） [{ id, name, members: [{ id, name }] }]
 * 查询：orgId 必填；q 按名称模糊；分页。
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);
    if (!(await canReadOrg(auth.user, orgId, ["org.schedule.manage", "org.schedule.review", "org.schedule.submit"])))
      return fail("无权操作该组织", 403);

    const kind = searchParams.get("kind") === "group" ? "group" : "member";
    const q = searchParams.get("q")?.trim() || undefined;
    const { page, pageSize, skip, take } = getPagination(searchParams);

    if (kind === "group") {
      const where = { orgId, active: true, ...(q ? { name: { contains: q } } : {}) };
      const [total, list] = await Promise.all([
        prisma.groupPreset.count({ where }),
        prisma.groupPreset.findMany({
          where,
          select: { id: true, name: true, groupMembers: { select: { orgMember: { select: { id: true, name: true } } } } },
          orderBy: { createdAt: "desc" },
          skip,
          take,
        }),
      ]);
      return ok({
        total,
        page,
        pageSize,
        list: list.map((g) => ({
          id: g.id,
          name: g.name,
          members: g.groupMembers.map((m) => m.orgMember).filter((m) => m.name),
        })),
      });
    }

    // 有搜索词：拼音/模糊 + 相关度排序（zkn → 许四、钟南 → 许四）
    if (q) {
      const candidates = await prisma.orgMember.findMany({
        where: { orgId, active: true },
        select: { id: true, name: true, description: true },
      });
      const ranked = rankByQuery(candidates, q, (m) => [m.name, m.description]);
      return ok({ total: ranked.length, page, pageSize, list: ranked.slice(skip, skip + take).map((r) => r.item) });
    }

    const [total, list] = await Promise.all([
      prisma.orgMember.count({ where: { orgId, active: true } }),
      prisma.orgMember.findMany({
        where: { orgId, active: true },
        select: { id: true, name: true, description: true },
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
    ]);
    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "org/manage/schedule/targets");
  }
}
