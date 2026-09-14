import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { ok, fail, handleError } from "@/lib/response";

/** 组织积分统计（成员与积分页顶部总结）：成员数、总余额、本月发放/扣除、今日操作数 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);
    if (!(await canReadOrg(auth.user, orgId, ["org.stats.view"]))) return fail("无权操作该组织", 403);

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());

    const [memberTotal, memberActive, balanceAgg, monthLogs, todayCount] = await Promise.all([
      prisma.orgMember.count({ where: { orgId } }),
      prisma.orgMember.count({ where: { orgId, active: true } }),
      prisma.point.aggregate({ where: { orgId }, _sum: { point: true } }),
      prisma.pointLog.findMany({
        where: { orgId, active: true, createdAt: { gte: monthStart } },
        select: { point: true },
      }),
      prisma.pointLog.count({ where: { orgId, createdAt: { gte: dayStart } } }),
    ]);

    const monthEarned = monthLogs.filter((l) => l.point > 0).reduce((s, l) => s + l.point, 0);
    const monthSpent = monthLogs.filter((l) => l.point < 0).reduce((s, l) => s + l.point, 0);

    return ok({
      memberTotal,
      memberActive,
      memberDisabled: memberTotal - memberActive,
      totalBalance: balanceAgg._sum.point ?? 0,
      monthEarned,
      monthSpent, // ≤ 0
      monthNet: monthEarned + monthSpent,
      todayCount,
    });
  } catch (e) {
    return handleError(e, "org/manage/point/stats");
  }
}
