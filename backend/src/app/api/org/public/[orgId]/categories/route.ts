import { prisma } from "@/lib/prisma";
import { guardPublic } from "@/lib/ratelimit";
import { publicAccessGuard, isOrgAuthenticatedUser } from "@/lib/publicToken";
import { ok, fail, handleError } from "@/lib/response";

/**
 * 公示页筛选分类目录（免登录）：分组 / 工作 / 积分模板 / 时段（仅启用项）。
 * 供成员排行的「分类查询」筛选器使用。
 */
export async function GET(req: Request, { params }: { params: Promise<{ orgId: string }> }) {
  try {
    const blocked = await guardPublic(req);
    if (blocked) return blocked;
    const { orgId } = await params;
    // 公示页防刷：需持有 altcha 验证后签发的访问令牌
    const memberPass = await isOrgAuthenticatedUser(orgId);
    const gated = memberPass ? null : await publicAccessGuard(req, orgId);
    if (gated) return gated;
    const org = await prisma.org.findUnique({ where: { id: orgId }, select: { id: true, active: true, publicStats: true } });
    if (!org || !org.active || (!org.publicStats && !memberPass)) return fail("该组织未公开分析页", 404);

    const [groups, works, templates, slots] = await Promise.all([
      prisma.groupPreset.findMany({ where: { orgId, active: true }, select: { id: true, name: true }, orderBy: { createdAt: "asc" } }),
      prisma.workTemplate.findMany({ where: { orgId, active: true }, select: { id: true, name: true }, orderBy: { createdAt: "asc" } }),
      prisma.pointTemplate.findMany({ where: { orgId, active: true }, select: { id: true, name: true }, orderBy: { createdAt: "asc" } }),
      prisma.timeSlot.findMany({ where: { orgId, active: true }, select: { id: true, name: true }, orderBy: [{ sort: "asc" }, { createdAt: "asc" }] }),
    ]);
    return ok({
      groups,
      works,
      templates,
      slots,
    });
  } catch (e) {
    return handleError(e, "org/public/[orgId]/categories");
  }
}
