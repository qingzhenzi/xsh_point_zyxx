import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError } from "@/lib/response";
import { attachOpenRequestState } from "@/lib/schedule";

/** 当前用户在该组织的成员身份（未绑定返回 null） */
export async function getMyOrgMember(orgId: string, userId: string) {
  return prisma.orgMember.findFirst({ where: { orgId, userId } });
}

/**
 * 我的日程列表（成员端；未绑定组织成员返回 403）
 * 查询：orgId 必填；status=pending|done|failed（缺省全部）；expired=1 仅未处理且已过期；q 模糊
 * proxy=1：返回“我被授权代打卡的日程”（schedule_proxy_submitter 含我的成员身份），行内 orgMember 为日程归属成员
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);
    const mine = await getMyOrgMember(orgId, auth.user.id);
    if (!mine) return fail("未绑定该组织的成员", 403);

    const status = searchParams.get("status") || undefined;
    const expiredOnly = searchParams.get("expired") === "1";
    const proxyOnly = searchParams.get("proxy") === "1";
    const q = searchParams.get("q")?.trim() || undefined;

    const where = {
      // proxy=1 → 代打卡授权的日程；否则 = 我的日程（归档代打卡人：授权失效，代打卡视图返回空列表）
      ...(proxyOnly
        ? mine.active
          ? // 只列“代别人的打卡”；授权名单误含自己时（如批量建授权把目标成员也选上），不把“自己代自己”的日程混入
            { proxySubmitters: { some: { orgMemberId: mine.id } }, orgMemberId: { not: mine.id } }
          : { id: "__none__" }
        : { orgMemberId: mine.id }),
      active: true,
      ...(status && status !== "all" ? { status } : {}),
      ...(expiredOnly ? { status: "pending" as const, expireTime: { lte: new Date() } } : {}),
      ...(q ? { OR: [{ title: { contains: q } }, { content: { contains: q } }] } : {}),
    };
    const { page, pageSize, skip, take } = getPagination(searchParams);
    const [total, rawList] = await Promise.all([
      prisma.schedule.count({ where }),
      prisma.schedule.findMany({
        where,
        include: {
          orgMember: { select: { id: true, name: true, active: true } },
          slots: { orderBy: { createdAt: "asc" }, include: { timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } } } },
          timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
          pointTemplate: { select: { id: true, name: true, point: true, minPoint: true, maxPoint: true } },
          failPointTemplate: { select: { id: true, name: true, point: true, minPoint: true, maxPoint: true } },
          _count: { select: { changeRequests: { where: { status: "open", active: true } } } },
        },
        // 最新创建在前（旧的在后）
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
    ]);
    const list = await attachOpenRequestState(rawList);
    return ok({ total, page, pageSize, list, memberName: mine.name });
  } catch (e) {
    return handleError(e, "org/schedule");
  }
}
