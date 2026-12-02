import { prisma } from "@/lib/prisma";
import { guardPublic } from "@/lib/ratelimit";
import { publicAccessGuard, isOrgAuthenticatedUser } from "@/lib/publicToken";
import { ok, fail, handleError } from "@/lib/response";

/**
 * 公示页单条流水详情（免登录）：
 * 仅当组织开启 publicStats 时可用；返回单条流水的完整展示字段
 * （时间/成员名/变动/模板/时段/原因备注全文/归档原因全文），不暴露操作人与内部 id。
 * 供列表页点击条目后进入详情使用（列表接口已含 note，此接口保证字段完整一致）。
 */
export async function GET(req: Request, { params }: { params: Promise<{ orgId: string; logId: string }> }) {
  try {
    const blocked = await guardPublic(req);
    if (blocked) return blocked;
    const { orgId, logId } = await params;
    // 公示页防刷：需持有 altcha 验证后签发的访问令牌
    const memberPass = await isOrgAuthenticatedUser(orgId);
    const gated = memberPass ? null : await publicAccessGuard(req, orgId);
    if (gated) return gated;
    const org = await prisma.org.findUnique({ where: { id: orgId } });
    if (!org || !org.active || (!org.publicStats && !memberPass)) return fail("该组织未公开分析页", 404);

    const log = await prisma.pointLog.findFirst({
      where: { id: logId, orgId },
      select: {
        point: true,
        active: true,
        createdAt: true,
        note: true,
        logDate: true,
        archiveReason: true,
        snapshot: true,
        orgMember: { select: { name: true, active: true } },
        pointTemplate: { select: { name: true } },
        timeSlot: { select: { name: true, startTime: true, endTime: true } },
      },
    });
    if (!log) return fail("流水不存在", 404);

    // 公示事件（归档/恢复/修正留痕）：只暴露类型/内容/时间，不暴露操作人
    const eventRows = await prisma.pointLogEvent.findMany({
      where: { logId },
      orderBy: { createdAt: "asc" },
      select: { type: true, content: true, createdAt: true },
    });

    const snap = (log.snapshot ?? {}) as { balanceBefore?: unknown; balanceAfter?: unknown };
    return ok({
      point: log.point,
      active: log.active,
      createdAt: log.createdAt,
      note: log.note,
      logDate: log.logDate,
      archiveReason: log.archiveReason,
      balanceBefore: typeof snap.balanceBefore === "number" ? snap.balanceBefore : null,
      balanceAfter: typeof snap.balanceAfter === "number" ? snap.balanceAfter : null,
      memberName: log.orgMember?.name ?? "已删除成员",
      memberActive: log.orgMember?.active ?? false,
      templateName: log.pointTemplate?.name ?? null,
      slotName: log.timeSlot?.name ?? null,
      slotTime: log.timeSlot ? `${log.timeSlot.startTime}-${log.timeSlot.endTime}` : null,
      events: eventRows,
    });
  } catch (e) {
    return handleError(e, "org/public/[orgId]/log/[logId]");
  }
}
