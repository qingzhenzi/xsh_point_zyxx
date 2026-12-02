import { prisma } from "@/lib/prisma";
import { guardPublic } from "@/lib/ratelimit";
import { publicAccessGuard, isOrgAuthenticatedUser } from "@/lib/publicToken";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError } from "@/lib/response";
import { parseDayParam, INVALID_DATE_MESSAGE } from "@/lib/date-param";
import { splitKeywords } from "@/lib/keywords";

/**
 * 公示页积分记录流（免登录，分页）：
 * 仅当组织开启 publicStats 时可用；仅返回展示字段（时间/成员名/变动/模板/时段/备注），
 * 不暴露操作人、内部 id 与附件。仅 active 流水（归档不进入公示口径）。
 * startDate/endDate 可选时间筛选；与主页时间范围联动。
 */
export async function GET(req: Request, { params }: { params: Promise<{ orgId: string }> }) {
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

    // 与排行榜同一套公开筛选：姓名 / 分组 / 工作 / 模板 / 时段（模板+时段为 AND）
    // 公示流水的成员口径 = 在册；归档成员的流水不进入公开列表/计数
    const memberWhere: Record<string, unknown> = { active: true };
    const nameKws = splitKeywords(q);
    if (nameKws.length) memberWhere.OR = nameKws.map((kw) => ({ name: { contains: kw } }));
    if (groupId || workId) {
      memberWhere.groupMembers = { some: { ...(groupId && { groupId }), ...(workId && { workTemplateId: workId }) } };
    }
    const where: Record<string, unknown> = {
      orgId,
      active: true,
      ...(Object.keys(createdAt).length ? { createdAt } : {}),
      ...(template ? { pointTemplate: { name: template } } : {}),
      ...(slot ? { timeSlot: { name: slot } } : {}),
      orgMember: { is: memberWhere },
    };
    const [total, list] = await Promise.all([
      prisma.pointLog.count({ where }),
      prisma.pointLog.findMany({
        where,
        // createdAt 同毫秒的批量流水必须有 id 兜底，否则跨页会重复/漏行
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip,
        take,
        select: {
          id: true,
          point: true,
          createdAt: true,
          note: true,
          logDate: true,
          /** 变动前后余额（仅取数字，不暴露操作人/内部信息） */
          snapshot: true,
          orgMember: { select: { name: true } },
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
      total,
      page,
      pageSize,
      list: list.map((l) => {
        const snap = (l.snapshot ?? {}) as { balanceBefore?: unknown; balanceAfter?: unknown };
        return {
          point: l.point,
          createdAt: l.createdAt,
          note: l.note,
          logDate: l.logDate,
          balanceBefore: typeof snap.balanceBefore === "number" ? snap.balanceBefore : null,
          balanceAfter: typeof snap.balanceAfter === "number" ? snap.balanceAfter : null,
          memberName: l.orgMember?.name ?? "已删除成员",
          templateName: l.pointTemplate?.name ?? null,
          slotName: l.timeSlot?.name ?? null,
          slotTime: l.timeSlot ? `${l.timeSlot.startTime}-${l.timeSlot.endTime}` : null,
          events: evMap.get(l.id) ?? [],
        };
      }),
    });
  } catch (e) {
    return handleError(e, "org/public/[orgId]/logs");
  }
}
