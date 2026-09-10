import { prisma } from "@/lib/prisma";
import { ok, fail, handleError } from "@/lib/response";

/**
 * 组织公示分析页（免登录）：
 * 仅当组织开启 publicStats 且组织本身启用时返回数据，否则 404。
 * 数据均为组织级汇总：统计总览、全组织积分趋势、成员积分榜、模板分布、时段分布。
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ orgId: string }> }
) {
  try {
    const { orgId } = await params;
    const org = await prisma.org.findUnique({ where: { id: orgId } });
    if (!org || !org.active || !org.publicStats) return fail("该组织未公开分析页", 404);

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

    const [memberTotal, memberActive, balanceAgg, logs, monthLogs] = await Promise.all([
      prisma.orgUser.count({ where: { orgId } }),
      prisma.orgUser.count({ where: { orgId, active: true } }),
      prisma.point.aggregate({ where: { orgId }, _sum: { point: true } }),
      prisma.pointLog.findMany({
        where: { orgId },
        select: {
          point: true,
          active: true,
          createdAt: true,
          timeSlot: { select: { name: true } },
          pointTemplate: { select: { name: true } },
        },
      }),
      prisma.pointLog.findMany({
        where: { orgId, active: true, createdAt: { gte: monthStart } },
        select: { point: true },
      }),
    ]);

    const activeLogs = logs.filter((l) => l.active);
    const totalEarned = activeLogs.filter((l) => l.point > 0).reduce((s, l) => s + l.point, 0);
    const totalSpent = activeLogs.filter((l) => l.point < 0).reduce((s, l) => s + l.point, 0);
    const monthEarned = monthLogs.filter((l) => l.point > 0).reduce((s, l) => s + l.point, 0);
    const monthSpent = monthLogs.filter((l) => l.point < 0).reduce((s, l) => s + l.point, 0);

    // 全组织按日趋势（仅 active 流水，归档不进入计算，累计终点 = 总余额）
    const dayMap = new Map<string, number>();
    for (const l of activeLogs) {
      const day = new Date(l.createdAt).toLocaleDateString("sv-SE");
      dayMap.set(day, (dayMap.get(day) ?? 0) + l.point);
    }
    let running = 0;
    const trend = [...dayMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, delta]) => {
        running += delta;
        return { date, delta, cumulative: running };
      });

    // 成员积分榜（全员含归档，启用优先，余额降序，前 500）
    const members = await prisma.orgUser.findMany({
      where: { orgId },
      include: { point: { select: { point: true } } },
      orderBy: [{ active: "desc" }, { name: "asc" }],
    });
    const memberRank = members
      .map((m) => ({ id: m.id, name: m.name, description: m.description, active: m.active, balance: m.point?.point ?? 0 }))
      .sort((a, b) => (a.active === b.active ? b.balance - a.balance : a.active ? -1 : 1))
      .slice(0, 500);

    // 模板分布（active 流水）
    const tplMap = new Map<string, { name: string; earned: number; spent: number; count: number }>();
    for (const l of activeLogs) {
      const name = l.pointTemplate?.name ?? "未用模板";
      const item = tplMap.get(name) ?? { name, earned: 0, spent: 0, count: 0 };
      if (l.point > 0) item.earned += l.point;
      else item.spent += l.point;
      item.count++;
      tplMap.set(name, item);
    }
    const templateRank = [...tplMap.values()].sort((a, b) => b.count - a.count);

    // 时段分布（active 流水）
    const slotMap = new Map<string, { name: string; count: number; points: number }>();
    for (const l of activeLogs) {
      const name = l.timeSlot?.name ?? "未标记时段";
      const item = slotMap.get(name) ?? { name, count: 0, points: 0 };
      item.count++;
      item.points += l.point;
      slotMap.set(name, item);
    }
    const slotRank = [...slotMap.values()].sort((a, b) => b.count - a.count);

    return ok({
      org: { name: org.name, description: org.description, createdAt: org.createdAt },
      stats: {
        memberTotal,
        memberActive,
        totalBalance: balanceAgg._sum.point ?? 0,
        totalEarned,
        totalSpent,
        monthEarned,
        monthSpent,
        logCount: logs.length,
      },
      trend,
      memberRank,
      templateRank,
      slotRank,
    });
  } catch (e) {
    return handleError(e, "org/public/[orgId]");
  }
}
