import { prisma } from "@/lib/prisma";
import { guardPublic } from "@/lib/ratelimit";
import { publicAccessGuard, isOrgAuthenticatedUser } from "@/lib/publicToken";
import { ok, fail, handleError } from "@/lib/response";
import { parseDayParam, INVALID_DATE_MESSAGE } from "@/lib/date-param";

/**
 * 公开统计内存缓存（免登录接口最重查询：全组织流水拉取+聚合）。
 * key 含数据指纹（流水总数/活跃流水数/活跃成员数）：任何写入都会使指纹变化 → 旧缓存自然失效，
 * 无需侵入各写路径；高频读只需 3 个索引 count + 缓存命中。多实例部署需换共享缓存。
 */
const statsCache = new Map<string, { at: number; body: unknown }>();
const STATS_TTL_MS = 60_000;
/** 硬上限：避免“每个不同的 startDate 都留一份缓存”把堆吃满（过期条目在读写时清理） */
const STATS_CACHE_MAX = 200;

function statsCacheGet(key: string): { at: number; body: unknown } | undefined {
  const hit = statsCache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at >= STATS_TTL_MS) {
    statsCache.delete(key);
    return undefined;
  }
  return hit;
}

function statsCacheSet(key: string, body: unknown): void {
  const now = Date.now();
  for (const [k, v] of statsCache) {
    if (now - v.at >= STATS_TTL_MS) statsCache.delete(k);
  }
  while (statsCache.size >= STATS_CACHE_MAX) {
    const oldest = statsCache.keys().next().value;
    if (oldest === undefined) break;
    statsCache.delete(oldest);
  }
  statsCache.set(key, { at: now, body });
}

async function statsFingerprint(orgId: string): Promise<string> {
  const [logTotal, logActive, memberActive] = await Promise.all([
    prisma.pointLog.count({ where: { orgId } }),
    prisma.pointLog.count({ where: { orgId, active: true } }),
    prisma.orgMember.count({ where: { orgId, active: true } }),
  ]);
  return `${logTotal}:${logActive}:${memberActive}`;
}

/**
 * 组织公示分析页（免登录）：
 * 仅当组织开启 publicStats 且组织本身启用时返回数据，否则 404。
 * 数据均为组织级汇总：统计总览、全组织积分趋势、模板分布、时段分布。
 * 成员积分榜另见 /org/public/[orgId]/members（分页）。
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ orgId: string }> }
) {
  try {
    const blocked = await guardPublic(req);
    if (blocked) return blocked;
    const { orgId } = await params;
    // 公示页防刷：需持有 altcha 验证后签发的访问令牌
    const memberPass = await isOrgAuthenticatedUser(orgId);
    const gated = memberPass ? null : publicAccessGuard(req, orgId);
    if (gated) return gated;
    const org = await prisma.org.findUnique({ where: { id: orgId } });
    if (!org || !org.active || (!org.publicStats && !memberPass)) return fail("该组织未公开分析页", 404);

    const { searchParams } = new URL(req.url);
    const startDate = searchParams.get("startDate") || undefined;
    const endDate = searchParams.get("endDate") || undefined;
    // 时间范围（可选，不传 = 全部）：先校验格式，非法输入返回 400 而不是让 Prisma 抛 500
    const startAt = parseDayParam(startDate, false);
    const endAt = parseDayParam(endDate, true);
    if (startAt === null || endAt === null) return fail(INVALID_DATE_MESSAGE, 400);
    const createdAt: { gte?: Date; lte?: Date } = {};
    if (startAt) createdAt.gte = startAt;
    if (endAt) createdAt.lte = endAt;
    const inRange = Object.keys(createdAt).length > 0;

    // 命中缓存直接返回（同组织同指纹同范围 60 秒内不重复聚合；写入后指纹变化自动失效）
    const cacheKey = `${orgId}|${await statsFingerprint(orgId)}|${startDate ?? ""}|${endDate ?? ""}`;
    const cached = statsCacheGet(cacheKey);
    if (cached) return ok(cached.body);

    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);

    const [memberTotal, memberActive, balanceAgg, logs, monthLogs, rangeLogs] = await Promise.all([
      prisma.orgMember.count({ where: { orgId } }),
      prisma.orgMember.count({ where: { orgId, active: true } }),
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
      // 范围内 active 流水（模板/时段分布、范围统计与范围榜）
      prisma.pointLog.findMany({
        where: { orgId, active: true, ...(inRange ? { createdAt } : {}) },
        select: { orgMemberId: true, point: true, timeSlot: { select: { name: true } }, pointTemplate: { select: { name: true } } },
      }),
    ]);

    // 范围内数据：无筛选时 rangeLogs = 全部 active 流水
    const rangeEarned = rangeLogs.filter((l) => l.point > 0).reduce((s, l) => s + l.point, 0);
    const rangeSpent = rangeLogs.filter((l) => l.point < 0).reduce((s, l) => s + l.point, 0);
    const rangeMemberSet = new Set(rangeLogs.map((l) => l.orgMemberId));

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

    // 模板分布（范围内 active 流水）
    const tplMap = new Map<string, { name: string; earned: number; spent: number; count: number }>();
    for (const l of rangeLogs) {
      const name = l.pointTemplate?.name ?? "未用模板";
      const item = tplMap.get(name) ?? { name, earned: 0, spent: 0, count: 0 };
      if (l.point > 0) item.earned += l.point;
      else item.spent += l.point;
      item.count++;
      tplMap.set(name, item);
    }
    const templateRank = [...tplMap.values()].sort((a, b) => b.count - a.count);

    // 时段分布（范围内 active 流水）
    const slotMap = new Map<string, { name: string; count: number; points: number }>();
    for (const l of rangeLogs) {
      const name = l.timeSlot?.name ?? "未标记时段";
      const item = slotMap.get(name) ?? { name, count: 0, points: 0 };
      item.count++;
      item.points += l.point;
      slotMap.set(name, item);
    }
    const slotRank = [...slotMap.values()].sort((a, b) => b.count - a.count);

    const payload = {
      org: { name: org.name, description: org.description, createdAt: org.createdAt },
      stats: {
        memberTotal,
        memberActive,
        totalBalance: balanceAgg._sum.point ?? 0,
        totalEarned,
        totalSpent,
        monthEarned,
        monthSpent,
        // 与发放/扣除同口径：仅统计 active 流水，归档不计入
        logCount: activeLogs.length,
      },
      range: {
        hasFilter: inRange,
        startDate: startDate ?? null,
        endDate: endDate ?? null,
        earned: rangeEarned,
        spent: rangeSpent,
        net: rangeEarned + rangeSpent,
        logCount: rangeLogs.length,
        memberCount: rangeMemberSet.size,
      },
      trend,
      templateRank,
      slotRank,
    };
    statsCacheSet(cacheKey, payload);
    return ok(payload);
  } catch (e) {
    return handleError(e, "org/public/[orgId]");
  }
}
