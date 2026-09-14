import { prisma } from "@/lib/prisma";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError } from "@/lib/response";

/**
 * 公示页成员积分榜（免登录，分页）：
 * 仅当组织开启 publicStats 时可用。
 * sort=rangeNet（默认）：范围内净分降序；sort=balance：启用优先、累计余额降序。
 * startDate/endDate 可选（不传 = 全部 active 流水的净分），余额始终为累计值。
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ orgId: string }> }
) {
  try {
    const { orgId } = await params;
    const org = await prisma.org.findUnique({ where: { id: orgId } });
    if (!org || !org.active || !org.publicStats) return fail("该组织未公开分析页", 404);

    const { searchParams } = new URL(req.url);
    const { page, pageSize, skip, take } = getPagination(searchParams);
    const sort = searchParams.get("sort") === "balance" ? "balance" : "rangeNet";

    const startDate = searchParams.get("startDate") || undefined;
    const endDate = searchParams.get("endDate") || undefined;
    const createdAt: { gte?: Date; lte?: Date } = {};
    if (startDate) createdAt.gte = new Date(`${startDate}T00:00:00`);
    if (endDate) createdAt.lte = new Date(`${endDate}T23:59:59.999`);
    const inRange = Object.keys(createdAt).length > 0;

    // 范围内净分（仅 active 流水，归档不进入计算）
    const grouped = await prisma.pointLog.groupBy({
      by: ["orgMemberId"],
      where: { orgId, active: true, ...(inRange ? { createdAt } : {}) },
      _sum: { point: true },
    });
    const rangeNetMap = new Map(grouped.map((g) => [g.orgMemberId, g._sum.point ?? 0]));

    const members = await prisma.orgMember.findMany({
      where: { orgId },
      include: { point: { select: { point: true } } },
    });
    const all = members.map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description,
      active: m.active,
      balance: m.point?.point ?? 0,
      rangeNet: rangeNetMap.get(m.id) ?? 0,
    }));

    const sorted = all.sort((a, b) => {
      if (sort === "rangeNet") return b.rangeNet - a.rangeNet || b.balance - a.balance;
      return a.active === b.active ? b.balance - a.balance : a.active ? -1 : 1;
    });

    return ok({
      total: sorted.length,
      page,
      pageSize,
      list: sorted.slice(skip, skip + take),
    });
  } catch (e) {
    return handleError(e, "org/public/[orgId]/members");
  }
}
