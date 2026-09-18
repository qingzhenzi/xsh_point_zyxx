import { prisma } from "@/lib/prisma";
import { guardPublic } from "@/lib/ratelimit";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError } from "@/lib/response";

/**
 * 公示页成员积分榜（免登录，分页）：
 * 仅当组织开启 publicStats 时可用。
 * sort=rangeNet（默认）：范围内净分降序；sort=balance：启用优先、累计余额降序。
 * startDate/endDate 可选（不传 = 全部 active 流水的净分），余额始终为累计值。
 * 高级筛选：q 姓名模糊搜索；groupId 分组；workId 工作；template/slot 模板/时段名（范围内有相关 active 流水）。
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ orgId: string }> }
) {
  try {
    const blocked = guardPublic(req);
    if (blocked) return blocked;
    const { orgId } = await params;
    const org = await prisma.org.findUnique({ where: { id: orgId } });
    if (!org || !org.active || !org.publicStats) return fail("该组织未公开分析页", 404);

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

    // 高级筛选：姓名 / 分组 / 工作 / 模板 / 时段（后两者 = 范围内有相关 active 流水）
    const memberWhere: Record<string, unknown> = { orgId };
    if (q) memberWhere.name = { contains: q };
    if (groupId || workId) {
      memberWhere.groupMembers = { some: { ...(groupId && { groupId }), ...(workId && { workTemplateId: workId }) } };
    }
    if (template) memberWhere.pointLogs = { some: { active: true, ...(inRange ? { createdAt } : {}), pointTemplate: { name: template } } };
    if (slot) memberWhere.pointLogs = { some: { active: true, ...(inRange ? { createdAt } : {}), timeSlot: { name: slot } } };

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
      if (a.active !== b.active) return a.active ? -1 : 1; // 余额排序：启用成员始终优先展示，升降序仅反转数值
      return (a.balance - b.balance) * dir;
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
