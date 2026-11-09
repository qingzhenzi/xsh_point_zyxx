import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { reviewAttendance } from "@/lib/attendance";
import { notifyAttendanceReview } from "@/lib/notify";

const reviewSchema = z.object({
  orgId: z.string().min(1),
  /** 考勤记录 id */
  recordId: z.string().min(1),
  /** 审核结论：done 完成（下班必选模板发分）/ questioned 未完成（可选模板发分，可扣分） */
  targetType: z.enum(["done", "questioned"]),
  /** 积分模板（done 必填；questioned 选填） */
  pointTemplateId: z.string().optional(),
  /** 覆盖模板分值（范围分模板需在 min/max 内；固定分模板不可覆盖） */
  point: z.number().refine((v) => v !== 0, "积分不能为 0").optional(),
  /** 审核意见 */
  content: z.string().trim().max(500).optional(),
  /** 审核针对的打卡：in 上班 / out 下班（缺省 = 整条记录） */
  target: z.enum(["in", "out"]).optional(),
  /** 业务发生日期（ISO 字符串，如 2026-11-04；空 = 考勤日期） */
  logDate: z.string().optional(),
});

/**
 * 考勤审核（独立权限 org.attendance.review，成员级同键可授权组长）：
 * - done：标记完成 + 按积分模板发放（流水/余额/邮件通知，同日程结评流程）
 * - questioned：标记未完成，可同时选择模板发分（如按扣分模板酌情扣分）
 * - 可重复审核：新结论覆盖旧结论，每次独立事件留痕
 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = reviewSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgId, recordId, targetType, pointTemplateId, point, content, target, logDate } = parsed.data;
    let logDateValue: Date | null = null;
    if (logDate) {
      const d = new Date(`${logDate}T00:00:00`);
      if (isNaN(d.getTime())) return fail("发生日期格式非法", 400);
      logDateValue = d;
    }
    const wr = await canWriteOrg(auth.user, orgId, "org.attendance.review");
    if (!wr.ok) return fail(wr.error, wr.status);

    // 操作人成员档案（审核人留痕；管理用户无成员档案时为空）
    const self = await prisma.orgMember.findFirst({
      where: { orgId, userId: auth.user.id, active: true },
      select: { id: true },
    });

    const result = await reviewAttendance({
      recordId,
      operatorUserId: auth.user.id,
      operatorMemberId: self?.id ?? null,
      operatorName: auth.user.name,
      targetType,
      pointTemplateId,
      point,
      content,
      target: target ?? null,
      logDate: logDateValue,
    });

    // 通知打卡人绑定账号（审核结果 + 发分/归档变动；无邮箱/未绑定则跳过）
    const targetRecord = await prisma.attendanceRecord.findUnique({
      where: { id: recordId },
      select: {
        date: true, slotName: true, orgMember: { select: { name: true, userId: true } },
      },
    });
    if (targetRecord) {
      notifyAttendanceReview(targetRecord.orgMember.userId, {
        memberName: targetRecord.orgMember.name,
        date: targetRecord.date,
        slotName: targetRecord.slotName,
        result: targetType,
        content: content ?? null,
        issuedPoint: result.issuedPoint,
        archivedPoint: result.archivedPoint,
        balanceAfter: result.balanceAfter,
        operatorName: auth.user.name,
      }).catch(() => {});
    }

    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "attendance",
      action: "review",
      targetType: "考勤记录",
      targetId: recordId,
      targetLabel: "考勤审核",
      detail: briefDetail({
        targetType,
        ...(pointTemplateId && { pointTemplateId }),
        ...(point != null && { point }),
        ...(result.issuedPoint != null && { issuedPoint: result.issuedPoint }),
        ...(content && { content }),
      }),
    });

    return ok(result);
  } catch (e) {
    return handleError(e, "org/attendance/review");
  }
}
