import { prisma } from "@/lib/prisma";
import { requireUser, hasRole, ROLES } from "@/lib/auth";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError } from "@/lib/response";

/**
 * 全部组织列表（仅超管）：
 * 超管发现入口 —— 系统内所有组织（含未加入的），可按名称/描述搜索；
 * 点击进入 /orgs/:id 即可管理（组织详情与管理接口均有 superadmin 旁路）。
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    if (!hasRole(auth.user.prems, ROLES.superadmin)) return fail("仅超级管理员可查看全部组织", 403);

    const { searchParams } = new URL(req.url);
    const { page, pageSize, skip, take } = getPagination(searchParams);
    const keyword = searchParams.get("keyword")?.trim();
    const active = searchParams.get("active");
    const q = keyword ? { contains: keyword } : undefined;

    const where = {
      ...(q ? { OR: [{ name: q }, { description: q }] } : {}),
      ...(active === "1" ? { active: true } : active === "0" ? { active: false } : {}),
    };

    const [total, list] = await Promise.all([
      prisma.org.count({ where }),
      prisma.org.findMany({
        where,
        include: {
          owner: { select: { id: true, name: true, email: true } },
          _count: { select: { orgMembers: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
    ]);

    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "org/all");
  }
}
