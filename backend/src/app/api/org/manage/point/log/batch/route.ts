import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { lockBalance } from "@/lib/pglock";
import { roundPoint } from "@/lib/point";
import { notifyPointLogAdjusted } from "@/lib/notify";

const batchSchema = z.object({
  /** 流水 id 列表（1~100 条） */
  ids: z.array(z.string().min(1)).min(1).max(100),
  /** false 批量归档（需原因）/ true 批量恢复（需原因，作为各得分的最新备注） */
  active: z.boolean(),
  /** 归档原因 / 恢复原因（必填，1~100 字） */
  reason: z.string().trim().min(1).max(100),
});

/**
 * 批量归档/恢复积分流水（逐条独立事务，余额逐条重算；幂等：已处于目标状态的跳过为成功）。
 * - 归档：active=false，archiveReason=原因
 * - 恢复：active=true，archiveReason 清空，note=恢复原因（该得分的最新备注）
 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const parsed = batchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { ids, active, reason } = parsed.data;

    // 去重 + 权限（每个涉及组织校验一次）
    const uniqueIds = [...new Set(ids)];
    const orgIds = await prisma.pointLog.findMany({ where: { id: { in: uniqueIds } }, select: { orgId: true }, distinct: ["orgId"] });
    for (const { orgId } of orgIds) {
      const wr = await canWriteOrg(auth.user, orgId, "org.point.log");
      if (!wr.ok) return fail(wr.error, wr.status);
    }
    // 操作人成员档案（事件留痕展示用，按组织缓存；可空：未绑定成员）
    const operatorMemberByOrg = new Map<string, string | null>();
    for (const { orgId } of orgIds) {
      operatorMemberByOrg.set(
        orgId,
        (await prisma.orgMember.findFirst({ where: { orgId, userId: auth.user.id }, select: { id: true } }))?.id ?? null
      );
    }

    const results: { id: string; ok: boolean; skipped?: boolean; error?: string }[] = [];
    for (const id of uniqueIds) {
      try {
        const log = await prisma.pointLog.findUnique({
          where: { id },
          include: {
            pointTemplate: { select: { name: true } },
            timeSlot: { select: { name: true } },
          },
        });
        if (!log) {
          results.push({ id, ok: false, error: "流水不存在" });
          continue;
        }
        if (log.active === active) {
          results.push({ id, ok: true, skipped: true }); // 幂等
          continue;
        }
        const balanceAfter = await prisma.$transaction(async (tx) => {
          await lockBalance(tx, log.orgMemberId);
          await tx.pointLog.update({
            where: { id },
            data: active
              ? { active: true, archiveReason: null, note: [log.note, `恢复：${reason}`].filter(Boolean).join("；").slice(0, 200) }
              : { active: false, archiveReason: reason },
          });
          // 变动留痕：归档/恢复事件（对齐考勤事件流，恢复原因同时已在备注中）
          await tx.pointLogEvent.create({
            data: {
              orgId: log.orgId,
              logId: id,
              type: active ? "restore" : "archive",
              content: reason,
              operatorUserId: auth.user.id,
              operatorMemberId: operatorMemberByOrg.get(log.orgId) ?? null,
              operatorName: auth.user.name,
            },
            select: { id: true },
          });
          const sum = await tx.pointLog.aggregate({
            _sum: { point: true },
            where: { orgMemberId: log.orgMemberId, active: true },
          });
          const balance = roundPoint(sum._sum.point ?? 0);
          await tx.point.upsert({
            where: { orgMemberId: log.orgMemberId },
            create: { orgId: log.orgId, orgMemberId: log.orgMemberId, point: balance },
            update: { point: balance },
          });
          return balance;
        }, { timeout: 30_000, maxWait: 10_000 });
        results.push({ id, ok: true });
        // 逐条通知被操作成员绑定账号（受 pointChange 订阅控制，队列异步失败不阻断）
        const beforeBalance = active ? roundPoint(balanceAfter - log.point) : roundPoint(balanceAfter + log.point);
        notifyPointLogAdjusted({
          orgId: log.orgId,
          orgMemberId: log.orgMemberId,
          point: log.point,
          archived: !active,
          archiveReason: active ? null : reason,
          restoreReason: active ? reason : null,
          templateName: log.pointTemplate?.name ?? null,
          slotName: log.timeSlot?.name ?? null,
          note: log.note,
          logDate: log.logDate,
          balanceBefore: beforeBalance,
          balanceAfter,
          operatorName: auth.user.name,
        }).catch(() => {});
      } catch (e) {
        results.push({ id, ok: false, error: e instanceof Error ? e.message : "操作失败" });
      }
    }

    const okCount = results.filter((r) => r.ok).length;
    await recordAudit({
      ...userOperator(auth.user),
      orgId: orgIds[0]?.orgId ?? null,
      scope: "pointLog",
      action: active ? "restore" : "archive",
      targetType: "积分流水",
      targetId: "batch",
      detail: briefDetail({ batch: true, total: uniqueIds.length, ok: okCount, fail: uniqueIds.length - okCount, reason }),
    });

    return ok({ results, okCount, failCount: uniqueIds.length - okCount });
  } catch (e) {
    return handleError(e, "org/manage/point/log/batch");
  }
}
