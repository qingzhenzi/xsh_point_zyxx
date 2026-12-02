import { prisma } from "@/lib/prisma";
import { guardPublic } from "@/lib/ratelimit";
import { publicAccessGuard, isOrgAuthenticatedUser } from "@/lib/publicToken";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError } from "@/lib/response";
import { parseDayParam, INVALID_DATE_MESSAGE } from "@/lib/date-param";
import { splitKeywords } from "@/lib/keywords";

/**
 * 公示页成员积分榜（免登录，分页）：
 * 仅当组织开启 publicStats 时可用。
 * sort=rangeNet（默认）：范围内净分降序；sort=balance：累计余额降序。归档成员不出现在榜中。
 * startDate/endDate 可选（不传 = 全部 active 流水的净分），余额始终为累计值。
 * 高级筛选：q 姓名模糊搜索；groupId 分组；workId 工作；template/slot 模板/时段名（范围内有相关 active 流水）。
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
    const gated = memberPass ? null : await publicAccessGuard(req, orgId);
    if (gated) return gated;
    const org = await prisma.org.findUnique({ where: { id: orgId } });
    if (!org || !org.active || (!org.publicStats && !memberPass)) return fail("该组织未公开分析页", 404);

    const { searchParams } = new URL(req.url);
    const { page, pageSize, skip, take } = getPagination(searchParams);
    const sort = searchParams.get("sort") === "balance" ? "balance" : "rangeNet";

    const startDate = searchParams.get("startDate") || undefined;
    const endDate = searchParams.get("endDate") || undefined;
    const q = (searchParams.get("q") || "").trim();
    const groupId = searchParams.get("groupId") || undefined;
    const workId = searchParams.get("workId") || undefined;
    const template = (searchParams.get("template") || "").trim();
    const slot = (searchParams.get("slot") || "").trim();
    const createdAt: { gte?: Date; lte?: Date } = {};
    const startAt = parseDayParam(startDate, false);
    const endAt = parseDayParam(endDate, true);
    if (startAt === null || endAt === null) return fail(INVALID_DATE_MESSAGE, 400);
    if (startAt) createdAt.gte = startAt;
    if (endAt) createdAt.lte = endAt;
    const inRange = Object.keys(createdAt).length > 0;

    // 范围内净分：与筛选后的流水同口径（仅 active；模板+时段同时选时是 AND，不能只取最后一个）
    const logFilter: Record<string, unknown> = {
      active: true,
      ...(inRange ? { createdAt } : {}),
      ...(template ? { pointTemplate: { name: template } } : {}),
      ...(slot ? { timeSlot: { name: slot } } : {}),
    };
    const grouped = await prisma.pointLog.groupBy({
      by: ["orgMemberId"],
      where: { orgId, ...logFilter },
      _sum: { point: true },
    });
    const rangeNetMap = new Map(grouped.map((g) => [g.orgMemberId, g._sum.point ?? 0]));

    // 高级筛选：姓名 / 分组 / 工作 / 模板 / 时段（模板+时段必须同一个 some 内 AND，之前两次赋值会互相覆盖）；归档成员不进公示榜
    const memberWhere: Record<string, unknown> = { orgId, active: true };
    const nameKws = splitKeywords(q);
    if (nameKws.length) memberWhere.OR = nameKws.map((kw) => ({ name: { contains: kw } }));
    if (groupId || workId) {
      memberWhere.groupMembers = { some: { ...(groupId && { groupId }), ...(workId && { workTemplateId: workId }) } };
    }
    if (template || slot) {
      memberWhere.pointLogs = {
        some: {
          active: true,
          ...(inRange ? { createdAt } : {}),
          ...(template ? { pointTemplate: { name: template } } : {}),
          ...(slot ? { timeSlot: { name: slot } } : {}),
        },
      };
    }

    const members = await prisma.orgMember.findMany({
      where: memberWhere,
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

    const order = searchParams.get("order") === "asc" ? "asc" : "desc";
    const dir = order === "asc" ? 1 : -1;
    const sorted = all.sort((a, b) => {
      if (sort === "rangeNet") return (a.rangeNet - b.rangeNet) * dir || (a.balance - b.balance) * dir;
      return (a.balance - b.balance) * dir;
    });

    // 同分同名次（并列）：按排序键分组编名次，跨分页一致（1,1,2…）
    const keyOf = (m: (typeof all)[number]) => (sort === "rangeNet" ? m.rangeNet : m.balance);
    const uniqVals = [...new Set(all.map(keyOf))].sort((a, b) => (a - b) * dir);
    const rankMap = new Map(uniqVals.map((v, i) => [v, i + 1]));
    const withRank = sorted.map((m) => ({ ...m, rank: rankMap.get(keyOf(m)) ?? null }));

    return ok({
      total: sorted.length,
      page,
      pageSize,
      list: withRank.slice(skip, skip + take),
    });
  } catch (e) {
    return handleError(e, "org/public/[orgId]/members");
  }
}
