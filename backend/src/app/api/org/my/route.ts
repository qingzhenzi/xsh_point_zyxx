import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";

/** 成员端「我的」概要：当前用户在某组织的成员档案 + 余额聚合 + 待办日程数 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const orgId = new URL(req.url).searchParams.get("orgId");
    if (!orgId) return fail("缺少 orgId", 400);

    const member = await prisma.orgMember.findFirst({
      where: { orgId, userId: auth.user.id, active: true },
      select: { id: true, name: true, description: true, active: true },
    });
    if (!member) return fail("未找到你在该组织的成员档案", 404);

    const org = await prisma.org.findUnique({ where: { id: orgId }, select: { id: true, name: true, active: true } });
    if (!org) return fail("组织不存在", 404);

    const [agg, pendingSchedules] = await Promise.all([
      prisma.pointLog.aggregate({ where: { orgId, orgMemberId: member.id, active: true }, _sum: { point: true }, _count: true }),
      prisma.schedule.count({ where: { orgId, orgMemberId: member.id, active: true, status: "pending" } }),
    ]);

    return ok({
      org,
      member: {
        ...member,
        balance: agg._sum.point ?? 0,
        logCount: agg._count,
        pendingSchedules,
      },
    });
  } catch (e) {
    return handleError(e);
  }
}
