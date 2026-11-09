import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage , safeErrMsg } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { reviewAttendance } from "@/lib/attendance";
import { notifyAttendanceReview } from "@/lib/notify";

const batchSchema = z.object({
  orgId: z.string().min(1),
  /** 待审核记录 id（去重后逐条独立事务，单条失败不影响其余） */
  recordIds: z.array(z.string().min(1)).min(1).max(100),
  /** 审核结论：done 完成（下班必选模板发分）/ questioned 未完成（可选模板发分，可扣分） */
  targetType: z.enum(["done", "questioned"]),
  /** 积分模板（done 必填；questioned 选填；批量固定分/范围分规则同单条审核） */
  pointTemplateId: z.string().optional(),
  /** 覆盖模板分值 */
  point: z.number().refine((v) => v !== 0, "积分不能为 0").optional(),
  /** 审核意见（逐条写入流水备注） */
  content: z.string().trim().max(500).optional(),
  /** 审核针对的打卡：in 上班 / out 下班（缺省 = 整条记录）；上班不发分，下班完成才发分 */
  target: z.enum(["in", "out"]).optional(),
  /** 业务发生日期（ISO 字符串，如 2026-11-04；空 = 考勤日期） */
  logDate: z.string().optional(),
});

/**
 * 批量考勤审核（org.attendance.review）：多选记录按同一结论/模板逐条审核。
 * - 整条记录（不带针对打卡的 target）
 * - 已归档/不存在/未打上班卡的记录计失败，其余继续
 * - 单条审计留痕合并为一条批量审计；逐条发邮件通知
 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = batchSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgId, recordIds, targetType, pointTemplateId, point, content, target, logDate } = parsed.data;
    let logDateValue: Date | null = null;
    if (logDate) {
      const d = new Date(`${logDate}T00:00:00`);
      if (isNaN(d.getTime())) return fail("发生日期格式非法", 400);
      logDateValue = d;
    }
    const wr = await canWriteOrg(auth.user, orgId, "org.attendance.review");
    if (!wr.ok) return fail(wr.error, wr.status);

    // 发分规则同单条审核：上班永不发分；下班「完成」必发分、「未完成」选了模板才发；无 target 保持旧语义
    const willIssue = target === "in" ? false : targetType === "done" ? true : !!pointTemplateId;
    if (targetType === "done" && willIssue && !pointTemplateId) return fail("下班审核标记完成需选择积分模板", 400);

    const self = await prisma.orgMember.findFirst({
      where: { orgId, userId: auth.user.id, active: true },
      select: { id: true },
    });

    // 预取记录（归属校验 + 归档预检 + 通知所需信息）
    const uniqueIds = [...new Set(recordIds)];
    const rows = await prisma.attendanceRecord.findMany({
      where: { id: { in: uniqueIds }, orgId },
      select: {
        id: true, date: true, slotName: true, active: true, clockInAt: true,
        orgMember: { select: { id: true, name: true, userId: true, active: true } },
      },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));

    const results: { recordId: string; ok: boolean; skipped?: boolean; error?: string; issuedPoint?: number | null }[] = [];
    for (const id of uniqueIds) {
      const rec = byId.get(id);
      if (!rec) {
        results.push({ recordId: id, ok: false, error: "考勤记录不存在" });
        continue;
      }
      if (!rec.active) {
        results.push({ recordId: id, ok: false, error: "记录已归档" });
        continue;
      }
      if (!rec.clockInAt) {
        results.push({ recordId: id, ok: false, error: "未打上班卡，无法审核" });
        continue;
      }
      if (!rec.orgMember.active) {
        results.push({ recordId: id, ok: false, error: "成员已归档" });
        continue;
      }
      try {
        const r = await reviewAttendance({
          recordId: id,
          operatorUserId: auth.user.id,
          operatorMemberId: self?.id ?? null,
          operatorName: auth.user.name,
          targetType,
          pointTemplateId: willIssue ? pointTemplateId : undefined,
          point: willIssue ? point : undefined,
          content,
          target: target ?? null,
          logDate: logDateValue,
        });
        results.push({ recordId: id, ok: true, issuedPoint: r.issuedPoint });
        notifyAttendanceReview(rec.orgMember.userId, {
          memberName: rec.orgMember.name,
          date: rec.date,
          slotName: rec.slotName,
          result: targetType,
          content: content ?? null,
          issuedPoint: r.issuedPoint,
          archivedPoint: r.archivedPoint,
          balanceAfter: r.balanceAfter,
          operatorName: auth.user.name,
        }).catch(() => {});
      } catch (e) {
        results.push({ recordId: id, ok: false, error: safeErrMsg(e, "审核失败，请稍后重试") });
      }
    }

    const okCount = results.filter((r) => r.ok).length;
    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "attendance",
      action: "review",
      targetType: "考勤记录",
      targetId: uniqueIds[0],
      targetLabel: `批量考勤审核（${okCount}/${uniqueIds.length}）`,
      detail: briefDetail({
        batch: true,
        total: uniqueIds.length,
        ok: okCount,
        fail: uniqueIds.length - okCount,
        targetType,
        ...(pointTemplateId && { pointTemplateId }),
        ...(point != null && { point }),
        ...(content && { content }),
      }),
    });

    return ok({ results, okCount, failCount: uniqueIds.length - okCount });
  } catch (e) {
    return handleError(e, "org/attendance/review/batch");
  }
}
