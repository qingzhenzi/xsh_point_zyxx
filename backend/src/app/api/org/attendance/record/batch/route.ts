import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage , safeErrMsg } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { setAttendanceRecordActive } from "@/lib/attendance";

const batchSchema = z.object({
  orgId: z.string().min(1),
  /** 记录 id（去重后逐条独立事务；与积分流水批量归档同语义） */
  recordIds: z.array(z.string().min(1)).min(1).max(100),
  /** false = 归档 / true = 恢复 */
  active: z.boolean(),
  /** 原因必填：归档=归档原因（同步归档其积分流水）；恢复=恢复原因（流水备注更新为该原因） */
  reason: z.string().trim().min(1, "原因必填").max(100),
});

/**
 * 批量归档/恢复考勤记录（org.attendance.review）：
 * - 归档：记录隐藏 + 同步归档关联积分流水（余额重算）+ 事件留痕
 * - 恢复：记录回显 + 同步恢复关联积分流水（流水备注=恢复原因）
 * - 同状态幂等 skip 计成功；单条失败不影响其余；批量审计一条
 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = batchSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgId, recordIds, active, reason } = parsed.data;
    const wr = await canWriteOrg(auth.user, orgId, "org.attendance.review");
    if (!wr.ok) return fail(wr.error, wr.status);

    const self = await prisma.orgMember.findFirst({
      where: { orgId, userId: auth.user.id, active: true },
      select: { id: true },
    });

    const uniqueIds = [...new Set(recordIds)];
    const results: { recordId: string; ok: boolean; skipped?: boolean; error?: string }[] = [];
    for (const id of uniqueIds) {
      try {
        const r = await setAttendanceRecordActive({
          orgId,
          recordId: id,
          operatorUserId: auth.user.id,
          operatorMemberId: self?.id ?? null,
          operatorName: auth.user.name,
          active,
          reason,
        });
        results.push({ recordId: id, ok: true, skipped: r.skipped });
      } catch (e) {
        results.push({ recordId: id, ok: false, error: safeErrMsg(e, "操作失败，请稍后重试") });
      }
    }

    const okCount = results.filter((r) => r.ok).length;
    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "attendance",
      action: active ? "restore" : "archive",
      targetType: "考勤记录",
      targetId: uniqueIds[0],
      targetLabel: `批量${active ? "恢复" : "归档"}考勤记录（${okCount}/${uniqueIds.length}）`,
      detail: briefDetail({ batch: true, total: uniqueIds.length, ok: okCount, fail: uniqueIds.length - okCount, reason }),
    });

    return ok({ results, okCount, failCount: uniqueIds.length - okCount });
  } catch (e) {
    return handleError(e, "org/attendance/record/batch");
  }
}
