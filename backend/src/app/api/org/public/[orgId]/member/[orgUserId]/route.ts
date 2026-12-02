import { prisma } from "@/lib/prisma";
import { guardPublic } from "@/lib/ratelimit";
import { publicAccessGuard, isOrgAuthenticatedUser } from "@/lib/publicToken";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError } from "@/lib/response";
import { parseDayParam, INVALID_DATE_MESSAGE } from "@/lib/date-param";

/**
 * 公示页成员详细流水（免登录）：
 * 仅当组织开启 publicStats 时可用；仅返回展示字段（时间/变动/模板/时段/状态/备注），
 * 不暴露操作人、内部 id 与附件。
 * 高级查询：startDate/endDate 时间段；template/slot 模板/时段名筛选；返回余额与全组织排名。
 */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ orgId: string; orgUserId: string }> }
) {
  try {
    const blocked = await guardPublic(req);
    if (blocked) return blocked;
    const { orgId, orgUserId } = await params;
    // 公示页防刷：需持有 altcha 验证后签发的访问令牌
    const memberPass = await isOrgAuthenticatedUser(orgId);
    const gated = memberPass ? null : await publicAccessGuard(req, orgId);
    if (gated) return gated;
    const org = await prisma.org.findUnique({ where: { id: orgId } });
    if (!org || !org.active || (!org.publicStats && !memberPass)) return fail("该组织未公开分析页", 404);

    const member = await prisma.orgMember.findUnique({
      where: { id: orgUserId },
      include: { point: { select: { point: true } } },
    });
    if (!member || member.orgId !== orgId || !member.active) return fail("成员不存在", 404);

    const { searchParams } = new URL(req.url);
    const { page, pageSize, skip, take } = getPagination(searchParams);

    // 日期范围筛选（与内部流水列表同语义，含当天）
    const startDate = searchParams.get("startDate") || undefined;
    const endDate = searchParams.get("endDate") || undefined;
    const createdAt: { gte?: Date; lte?: Date } = {};
    const startAt = parseDayParam(startDate, false);
    const endAt = parseDayParam(endDate, true);
    if (startAt === null || endAt === null) return fail(INVALID_DATE_MESSAGE, 400);
    if (startAt) createdAt.gte = startAt;
    if (endAt) createdAt.lte = endAt;

    const template = (searchParams.get("template") || "").trim();
    const slot = (searchParams.get("slot") || "").trim();

    // URL 参数名保持 orgUserId（历史路径），PointLog 外键字段为 orgMemberId
    const logWhere: Record<string, unknown> = { orgMemberId: orgUserId, active: true };
    if (Object.keys(createdAt).length) logWhere.createdAt = createdAt;
    if (template) logWhere.pointTemplate = { name: template };
    if (slot) logWhere.timeSlot = { name: slot };

    // 排名与汇总（全部 active 流水口径）
    const [rankAgg, netAgg] = await Promise.all([
      prisma.point.findMany({
        // 归档成员不参与公示排名；直链也不允许绕过
        where: { orgId, orgMember: { active: true } },
        orderBy: [{ point: "desc" }, { orgMemberId: "asc" }],
        select: { orgMemberId: true, point: true },
      }),
      prisma.pointLog.groupBy({
        by: ["orgMemberId"],
        // rangeNet 必须与成员流水使用同一套日期/模板/时段条件，否则弹层顶部净分与列表对不上
        where: {
          orgId,
          orgMemberId: orgUserId,
          active: true,
          ...(Object.keys(createdAt).length ? { createdAt } : {}),
          ...(template ? { pointTemplate: { name: template } } : {}),
          ...(slot ? { timeSlot: { name: slot } } : {}),
        },
        _sum: { point: true },
      }),
    ]);
    const rank = rankAgg.findIndex((r) => r.orgMemberId === orgUserId) + 1;
    const totalActive = rankAgg.length;

    const [total, list] = await Promise.all([
      prisma.pointLog.count({ where: logWhere }),
      prisma.pointLog.findMany({
        where: logWhere,
        orderBy: { createdAt: "desc" },
        skip,
        take,
        select: {
          id: true,
          point: true,
          active: true,
          createdAt: true,
          note: true,
          logDate: true,
          archiveReason: true,
          /** 变动前后余额（仅取数字，不暴露操作人/内部信息） */
          snapshot: true,
          pointTemplate: { select: { name: true } },
          timeSlot: { select: { name: true, startTime: true, endTime: true } },
        },
      }),
    ]);

    // 公示事件（归档/恢复/修正留痕）：只暴露类型/内容/时间，不暴露操作人
    const ids = list.map((l) => l.id);
    const eventRows = ids.length
      ? await prisma.pointLogEvent.findMany({
          where: { logId: { in: ids } },
          orderBy: { createdAt: "asc" },
          select: { logId: true, type: true, content: true, createdAt: true },
        })
      : [];
    const evMap = new Map<string, { type: string; content: string | null; createdAt: Date }[]>();
    for (const ev of eventRows) {
      const arr = evMap.get(ev.logId) ?? [];
      arr.push({ type: ev.type, content: ev.content, createdAt: ev.createdAt });
      evMap.set(ev.logId, arr);
    }

    return ok({
      member: {
        name: member.name,
        description: member.description,
        active: member.active,
        balance: member.point?.point ?? 0,
        rank,
        totalActive,
        rangeNet: netAgg[0]?._sum.point ?? 0,
      },
      total,
      page,
      pageSize,
      list: list.map((l) => {
        const snap = (l.snapshot ?? {}) as { balanceBefore?: unknown; balanceAfter?: unknown };
        return {
          point: l.point,
          active: l.active,
          createdAt: l.createdAt,
          note: l.note,
          logDate: l.logDate,
          archiveReason: l.archiveReason,
          balanceBefore: typeof snap.balanceBefore === "number" ? snap.balanceBefore : null,
          balanceAfter: typeof snap.balanceAfter === "number" ? snap.balanceAfter : null,
          templateName: l.pointTemplate?.name ?? null,
          slotName: l.timeSlot?.name ?? null,
          slotTime: l.timeSlot ? `${l.timeSlot.startTime}-${l.timeSlot.endTime}` : null,
          events: evMap.get(l.id) ?? [],
        };
      }),
    });
  } catch (e) {
    return handleError(e, "org/public/[orgId]/member/[orgUserId]");
  }
}
