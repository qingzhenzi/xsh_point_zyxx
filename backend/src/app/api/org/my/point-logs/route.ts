import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import { getPagination } from "@/lib/pagination";

/** 成员端个人积分流水（仅自己的；type=active 未归档 / type=archive 仅归档 / type=all 全部） */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const sp = new URL(req.url).searchParams;
    const orgId = sp.get("orgId");
    if (!orgId) return fail("缺少 orgId", 400);

    const member = await prisma.orgMember.findFirst({
      where: { orgId, userId: auth.user.id, active: true },
      select: { id: true },
    });
    if (!member) return fail("未找到你在该组织的成员档案", 404);

    const { page, pageSize, skip, take } = getPagination(sp);
    const startDate = sp.get("startDate");
    const endDate = sp.get("endDate");
    const type = sp.get("type"); // "active" | "archive" | "all"
    const order = sp.get("order") === "asc" ? "asc" : "desc";
    const createdAtFilter: { gte?: Date; lte?: Date } = {};
    if (startDate) createdAtFilter.gte = new Date(`${startDate}T00:00:00`);
    if (endDate) createdAtFilter.lte = new Date(`${endDate}T23:59:59.999`);
    const where: Record<string, unknown> = {
      orgId,
      orgMemberId: member.id,
      ...(Object.keys(createdAtFilter).length && { createdAt: createdAtFilter }),
    };
    if (type === "active") where.active = true;
    else if (type === "archive") where.active = false;
    // type=all：不过滤 active
    const [total, list] = await Promise.all([
      prisma.pointLog.count({ where }),
      prisma.pointLog.findMany({
        where,
        orderBy: { createdAt: order },
        skip,
        take,
        include: {
          pointTemplate: { select: { id: true, name: true, point: true } },
          timeSlot: { select: { id: true, name: true } },
        },
      }),
    ]);
    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e);
  }
}
