import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import { getPagination } from "@/lib/pagination";

/** 成员端个人积分流水（仅自己的；仅未归档） */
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
    const createdAtFilter: { gte?: Date; lte?: Date } = {};
    if (startDate) createdAtFilter.gte = new Date(`${startDate}T00:00:00`);
    if (endDate) createdAtFilter.lte = new Date(`${endDate}T23:59:59.999`);
    const where = {
      orgId,
      orgMemberId: member.id,
      active: true,
      ...(Object.keys(createdAtFilter).length && { createdAt: createdAtFilter }),
    };
    const [total, list] = await Promise.all([
      prisma.pointLog.count({ where }),
      prisma.pointLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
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
