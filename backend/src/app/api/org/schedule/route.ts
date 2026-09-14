import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError } from "@/lib/response";

/** 当前用户在该组织的成员身份（未绑定返回 null） */
export async function getMyOrgUser(orgId: string, userId: string) {
  return prisma.orgUser.findFirst({ where: { orgId, userId } });
}

/**
 * 我的日程列表（成员端；未绑定组织成员返回 403）
 * 查询：orgId 必填；status=pending|done|failed（缺省全部）；expired=1 仅未处理且已过期；q 模糊
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);
    const mine = await getMyOrgUser(orgId, auth.user.id);
    if (!mine) return fail("未绑定该组织的成员", 403);

    const status = searchParams.get("status") || undefined;
    const expiredOnly = searchParams.get("expired") === "1";
    const q = searchParams.get("q")?.trim() || undefined;

    const where = {
      orgUserId: mine.id,
      active: true,
      ...(status && status !== "all" ? { status } : {}),
      ...(expiredOnly ? { status: "pending" as const, expireTime: { lte: new Date() } } : {}),
      ...(q ? { OR: [{ title: { contains: q } }, { content: { contains: q } }] } : {}),
    };
    const { page, pageSize, skip, take } = getPagination(searchParams);
    const [total, list] = await Promise.all([
      prisma.schedule.count({ where }),
      prisma.schedule.findMany({
        where,
        include: {
          timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
          pointTemplate: { select: { id: true, name: true, point: true } },
          failPointTemplate: { select: { id: true, name: true, point: true } },
          _count: { select: { changeRequests: { where: { status: "open", active: true } } } },
        },
        // 未过期优先按过期时间正序（临近的在前），过期/无过期时间排后
        orderBy: [{ expireTime: { sort: "asc", nulls: "last" } }, { createdAt: "desc" }],
        skip,
        take,
      }),
    ]);
    return ok({ total, page, pageSize, list, memberName: mine.name });
  } catch (e) {
    return handleError(e, "org/schedule");
  }
}
