import { prisma } from "@/lib/prisma";
import { guardPublic } from "@/lib/ratelimit";
import { publicAccessGuard, isOrgAuthenticatedUser } from "@/lib/publicToken";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError } from "@/lib/response";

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
    const gated = memberPass ? null : publicAccessGuard(req, orgId);
    if (gated) return gated;
    const org = await prisma.org.findUnique({ where: { id: orgId } });
    if (!org || !org.active || (!org.publicStats && !memberPass)) return fail("该组织未公开分析页", 404);

    const { searchParams } = new URL(req.url);
    const { page, pageSize, skip, take } = getPagination(searchParams);

    const startDate = searchParams.get("startDate") || undefined;
    const endDate = searchParams.get("endDate") || undefined;
    const createdAt: { gte?: Date; lte?: Date } = {};
    if (startDate) createdAt.gte = new Date(`${startDate}T00:00:00`);
    if (endDate) createdAt.lte = new Date(`${endDate}T23:59:59.999`);

    const where = { orgId, active: true, ...(Object.keys(createdAt).length ? { createdAt } : {}) };
    const [total, list] = await Promise.all([
      prisma.pointLog.count({ where }),
      prisma.pointLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take,
        select: {
          point: true,
          createdAt: true,
          note: true,
          logDate: true,
          orgMember: { select: { name: true } },
          pointTemplate: { select: { name: true } },
          timeSlot: { select: { name: true, startTime: true, endTime: true } },
        },
      }),
    ]);

    return ok({
      total,
      page,
      pageSize,
      list: list.map((l) => ({
        point: l.point,
        createdAt: l.createdAt,
        note: l.note,
        logDate: l.logDate,
        memberName: l.orgMember?.name ?? "已删除成员",
        templateName: l.pointTemplate?.name ?? null,
        slotName: l.timeSlot?.name ?? null,
        slotTime: l.timeSlot ? `${l.timeSlot.startTime}-${l.timeSlot.endTime}` : null,
      })),
    });
  } catch (e) {
    return handleError(e, "org/public/[orgId]/logs");
  }
}
