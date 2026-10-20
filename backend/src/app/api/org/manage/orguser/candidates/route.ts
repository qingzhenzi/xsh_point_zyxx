import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";
import { ok, fail, handleError } from "@/lib/response";
import { splitKeywords } from "@/lib/keywords";

/**
 * 可邀请的系统用户候选列表（仅 owner / superadmin）。
 * 独立于 /user/manage（admin 门）：普通 user 角色的 owner 也能搜索用户完成邀请；
 * 成员绑定账号的 UserSelect 也复用本端点。仅返回最小字段，排除已是本组织组织用户的账号。
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);
    if (!(await canManageOrg(auth.user, orgId))) return fail("仅组织所有者可搜索邀请候选", 403);

    const q = searchParams.get("q")?.trim();
    const excludeIds = (await prisma.orgUser.findMany({ where: { orgId }, select: { userId: true } })).map(
      (r) => r.userId
    );

    const list = await prisma.user.findMany({
      where: {
        id: { notIn: excludeIds },
        ...(q && { OR: splitKeywords(q).flatMap((kw) => [{ name: { contains: kw } }, { email: { contains: kw } }]) }),
      },
      select: { id: true, name: true, email: true, prems: true },
      orderBy: { createdAt: "asc" },
      take: 30,
    });

    return ok({ list });
  } catch (e) {
    return handleError(e, "org/manage/orguser/candidates");
  }
}
