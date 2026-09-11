import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";
import { ok, fail, handleError } from "@/lib/response";

/**
 * 组织成员统计：
 * - summary：余额/累计获得/累计扣除/已归档流水的次数与分值合计（不进入计算）/流水数
 * - trend：按日聚合的净变动与累计余额（前端可再聚合成月）
 * - templateStats：按积分模板（无模板归为「未用模板」）的正负汇总
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const user = await prisma.orgUser.findUnique({
      where: { id },
      include: { point: true, user: { select: { email: true } } },
    });
    if (!user) return fail("组织用户不存在", 404);
    if (!(await canManageOrg(auth.user, user.orgId))) return fail("无权操作该组织", 403);

    const logs = await prisma.pointLog.findMany({
      where: { orgUserId: id },
      select: {
        point: true,
        active: true,
        createdAt: true,
        note: true,
        pointTemplate: { select: { id: true, name: true, point: true } },
        timeSlot: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: "asc" },
    });

    const activeLogs = logs.filter((l) => l.active);
    const archiveLogs = logs.filter((l) => !l.active);
    const earned = activeLogs.filter((l) => l.point > 0).reduce((s, l) => s + l.point, 0);
    const spent = activeLogs.filter((l) => l.point < 0).reduce((s, l) => s + l.point, 0);

    // 按日聚合（本地时区 YYYY-MM-DD）：净变动 + 累计余额
    // 仅统计 active 流水（归档流水不进入计算，累计终点 = 当前余额）
    const dayMap = new Map<string, number>();
    for (const l of activeLogs) {
      const day = new Date(l.createdAt).toLocaleDateString("sv-SE"); // YYYY-MM-DD
      dayMap.set(day, (dayMap.get(day) ?? 0) + l.point);
    }
    let running = 0;
    const trend = [...dayMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, delta]) => {
        running += delta;
        return { date, delta, cumulative: running };
      });

    // 按模板聚合
    const tplMap = new Map<string, { id: string | null; name: string; earned: number; spent: number; count: number }>();
    for (const l of activeLogs) {
      const key = l.pointTemplate?.id ?? "__none__";
      const item = tplMap.get(key) ?? {
        id: l.pointTemplate?.id ?? null,
        name: l.pointTemplate?.name ?? "未用模板",
        earned: 0,
        spent: 0,
        count: 0,
      };
      if (l.point > 0) item.earned += l.point;
      else item.spent += l.point; // 负数
      item.count++;
      tplMap.set(key, item);
    }

    // 按时段聚合（全期 active，同模板构成口径）
    const slotMap = new Map<string, { id: string | null; name: string; earned: number; spent: number; count: number }>();
    for (const l of activeLogs) {
      const key = l.timeSlot?.id ?? "__none__";
      const item = slotMap.get(key) ?? {
        id: l.timeSlot?.id ?? null,
        name: l.timeSlot?.name ?? "未标记时段",
        earned: 0,
        spent: 0,
        count: 0,
      };
      if (l.point > 0) item.earned += l.point;
      else item.spent += l.point; // 负数
      item.count++;
      slotMap.set(key, item);
    }

    // 过期未完成的值日（记录在实际执行人名下，保留 plan id 可溯源）
    const expiredPlans = await prisma.dutyPlan.findMany({
      where: { orgId: user.orgId, status: "expired", actualUserId: id },
      orderBy: { date: "desc" },
      take: 20,
      select: { id: true, date: true, note: true, timeSlot: { select: { name: true } } },
    });
    const expiredTotal = await prisma.dutyPlan.count({ where: { orgId: user.orgId, status: "expired", actualUserId: id } });

    return ok({
      user: {
        id: user.id,
        name: user.name,
        description: user.description,
        active: user.active,
        createdAt: user.createdAt,
        boundEmail: user.user?.email ?? null,
      },
      balance: user.point?.point ?? 0,
      summary: {
        logCount: logs.length,
        activeCount: activeLogs.length,
        earned,
        spent, // ≤ 0
        archiveCount: archiveLogs.length,
        archiveTotal: archiveLogs.reduce((s, l) => s + Math.abs(l.point), 0),
        firstLogAt: logs[0]?.createdAt ?? null,
        lastLogAt: logs[logs.length - 1]?.createdAt ?? null,
        activeDays: dayMap.size,
      },
      trend,
      templateStats: [...tplMap.values()].sort((a, b) => b.earned + -b.spent - (a.earned + -a.spent)),
      slotStats: [...slotMap.values()].sort((a, b) => b.count - a.count),
      dutyExpired: {
        count: expiredTotal,
        items: expiredPlans.map((p) => ({ id: p.id, date: p.date, timeSlotName: p.timeSlot?.name ?? null, note: p.note })),
      },
    });
  } catch (e) {
    return handleError(e, "org/manage/user/[id]/stats");
  }
}
