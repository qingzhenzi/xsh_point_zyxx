import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { notifyReviewResult } from "@/lib/notify";
import { buildScheduleSnapshot, issueTemplatePoints, maybeCompleteSchedule } from "@/lib/schedule";
import type { Prisma } from "@prisma/client";

/**
 * 审核结果通知：优先通知日程归属成员（绑定账号者）。
 * 代提交（代打卡）场景提交人是管理员，结果应告知目标成员；目标成员未绑定账号时回退提交人。
 */
function notifyReviewResultFor(schedule: { orgMember: { userId: string | null; name: string | null } | null }, submitterUserId: string | null, title: string, approved: boolean, operatorName: string) {
  const to = schedule.orgMember?.userId ?? submitterUserId;
  notifyReviewResult(to, title, approved, operatorName).catch((err) => console.error("[notify] 审核结果邮件入队失败:", err));
}

const reviewSchema = z.object({
  /** 审核结论：done 通过（按 putActive 落地）/ failed 驳回（保持 open，可重新提交）/ close 关闭 */
  result: z.enum(["done", "failed", "close"]),
  /** 通过且 putActive=done 时的发放分值覆盖（走模板范围校验） */
  point: z.number().refine((v) => v !== 0, "积分不能为 0").optional(),
  /** 审核备注 */
  content: z.string().trim().max(500).optional(),
  /** 业务发生日期（ISO 字符串，如 2026-11-04；空 = 提交日即日程创建日） */
  logDate: z.string().optional(),
});

/**
 * 审核日程状态变化申请（管理者）。
 * done：日程状态改为申请人主张的 putActive，按模板发分（done→pointTemplateId / failed→failPointTemplateId），申请关闭；
 * failed：驳回本次提交，申请保持 open，成员可重新提交；
 * close：关闭申请，成员此后不可再提交（管理者不受限）。
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = reviewSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { result, point, content, logDate: logDateInput } = parsed.data;
    let customLogDate: Date | null = null;
    if (logDateInput) {
      const d = new Date(`${logDateInput}T00:00:00`);
      if (isNaN(d.getTime())) return fail("发生日期格式非法", 400);
      customLogDate = d;
    }
    const { id } = await params;

    const request = await prisma.scheduleChangeRequest.findUnique({
      where: { id },
      include: {
        schedule: {
          include: {
            slots: {
              orderBy: { createdAt: "asc" },
              include: { timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } } },
            },
            orgMember: { select: { userId: true, name: true } },
          },
        },
        events: { where: { getActive: null, active: true }, orderBy: { createdAt: "desc" }, take: 1 },
      },
    });
    if (!request) return fail("申请不存在", 404);
    const wr = await canWriteOrg(auth.user, request.orgId, "org.schedule.review");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织
    if (!request.active) return fail("已归档申请不可审核", 400);
    if (request.status !== "open") return fail("该申请已关闭", 400);

    // 待审核事件 = 最新一条未审核的提交
    const pendingEvent = request.events[0] ?? null;

    if (result === "close") {
      // 直接关闭（有待审提交时先将其标记为已处理，防止队列积压）
      if (pendingEvent) {
        await prisma.scheduleChangeEvent.update({
          where: { id: pendingEvent.id },
          data: {
            getActive: "failed",
            reviewContent: content ?? null,
            reviewerUserId: auth.user.id,
            reviewerName: auth.user.name,
          },
        });
      }
      // 多时段日程：仅当无其他待审核事件时才关闭申请（各时段独立审核，避免未审核事件成为孤儿）
      const restPending = await prisma.scheduleChangeEvent.count({
        where: { requestId: id, getActive: null, active: true },
      });
      await prisma.scheduleChangeRequest.update({ where: { id }, data: { status: restPending ? "open" : "closed" } });
      if (pendingEvent) {
        notifyReviewResultFor(request.schedule, pendingEvent.submitterUserId, request.schedule.title, false, auth.user.name);
      }
      await recordAudit({
        ...userOperator(auth.user),
        orgId: request.orgId,
        scope: "scheduleRequest",
        action: "review",
        targetType: "日程申请",
        targetId: request.id,
        detail: briefDetail({ result: "close", scheduleId: request.scheduleId, content: content ?? null }),
      });
      return ok({ action: "close" });
    }
    if (!pendingEvent) return fail("没有待审核的申请", 400);

    const schedule = request.schedule;
    const putActive = pendingEvent.putActive as "done" | "failed";

    if (result === "failed") {
      // 驳回：仅记录结论，申请保持 open
      await prisma.scheduleChangeEvent.update({
        where: { id: pendingEvent.id },
        data: {
          getActive: "failed",
          reviewContent: content ?? null,
          reviewerUserId: auth.user.id,
          reviewerName: auth.user.name,
        },
      });
      notifyReviewResultFor(request.schedule, pendingEvent.submitterUserId, request.schedule.title, false, auth.user.name);
      await recordAudit({
        ...userOperator(auth.user),
        orgId: request.orgId,
        scope: "scheduleRequest",
        action: "review",
        targetType: "日程申请",
        targetId: request.id,
        detail: briefDetail({ result: "failed", scheduleId: request.scheduleId, content: content ?? null }),
      });
      return ok({ action: "failed" });
    }

    // result === "done"：通过并落地（schedule 必须仍是 pending 且未归档）
    if (!schedule.active) return fail("日程已归档，无法审核", 400);
    if (schedule.status !== "pending") return fail("该日程已处理，无法审核", 400);

    // 多时段：定位申请时段并防重（每时段一次奖励 + 一次负奖励）
    const targetSlot = pendingEvent.scheduleSlotId
      ? await prisma.scheduleSlot.findUnique({
          where: { id: pendingEvent.scheduleSlotId },
          include: { timeSlot: { select: { id: true, name: true } } },
        })
      : null;
    if (targetSlot && targetSlot.scheduleId !== schedule.id) return fail("申请时段与日程不匹配", 400);
    const issueSlotFallback =
      schedule.slots.find((s) => s.timeSlotId === schedule.timeSlotId) ?? schedule.slots[0] ?? null;
    for (const s of targetSlot ? [targetSlot] : issueSlotFallback ? [issueSlotFallback] : []) {
      if (putActive === "done" && s.rewardIssuedAt) return fail("该时段已发放过奖励分，不可重复发放", 400);
      if (putActive === "failed" && s.punishIssuedAt) return fail("该时段已发放过负奖励分，不可重复发放", 400);
    }

    const issuedPoint = await prisma.$transaction(async (tx) => {
      // 期望分（point 字段）仅作参考记录，不改动；实际发放 = 审核人显式覆盖分 ?? 模板默认
      await tx.scheduleChangeEvent.update({
        where: { id: pendingEvent.id },
        data: {
          getActive: "done",
          reviewContent: content ?? null,
          reviewerUserId: auth.user.id,
          reviewerName: auth.user.name,
        },
      });
      // 多时段日程：仅当无其他待审核事件时才关闭申请（各时段独立审核，避免未审核事件成为孤儿）
      const restPending = await tx.scheduleChangeEvent.count({
        where: { requestId: id, getActive: null, active: true, id: { not: pendingEvent.id } },
      });
      await tx.scheduleChangeRequest.update({ where: { id }, data: { status: restPending ? "open" : "closed" } });

      // 发分时段：申请指定时段 > 主时段；发分后标记该时段已发（奖励/负奖励各一次）
      const issueSlot = targetSlot ?? issueSlotFallback;
      const issueTimeSlotId = issueSlot?.timeSlotId ?? schedule.timeSlotId;
      const slotLabel = issueSlot ? `（时段：${issueSlot.timeSlot.name}）` : "";

      // 多时段日程：逐时段发分，全部时段有结论后整体置 done；否则保持原逻辑（status 置为 putActive）
      let scheduleStatus: string = putActive;
      if (issueSlot) {
        await tx.scheduleSlot.update({
          where: { id: issueSlot.id },
          data: putActive === "done" ? { rewardIssuedAt: new Date() } : { punishIssuedAt: new Date() },
        });
        if (schedule.slots.length > 1) {
          await maybeCompleteSchedule(tx, schedule.id);
          const after = await tx.schedule.findUnique({ where: { id: schedule.id }, select: { status: true } });
          scheduleStatus = after?.status ?? "pending";
        }
      }
      if (schedule.slots.length <= 1) {
        await tx.schedule.update({ where: { id: schedule.id }, data: { status: putActive } });
      }

      const snapshot = await buildScheduleSnapshot(tx, schedule);
      await tx.scheduleEvent.create({
        data: {
          orgId: schedule.orgId,
          scheduleId: schedule.id,
          type: "status",
          title: schedule.title,
          content: schedule.content,
          timeSlotId: issueTimeSlotId,
          orgMemberId: schedule.orgMemberId,
          workTemplateId: schedule.workTemplateId,
          pointTemplateId: schedule.pointTemplateId,
          failPointTemplateId: schedule.failPointTemplateId,
          expireTime: schedule.expireTime,
          status: scheduleStatus,
          statusNote: content ?? null,
          snapshot: snapshot as unknown as Prisma.InputJsonValue,
          ...(issueSlot && {
            slots: [
              { timeSlotId: issueSlot.timeSlotId, name: issueSlot.timeSlot.name, range: null },
            ] as unknown as Prisma.InputJsonValue,
          }),
          operatorUserId: auth.user.id,
          operatorName: auth.user.name,
        },
      });
      let issued: { point: number } | null = null;
      // 流水备注附当时的日程备注与审核意见；业务日期 = 提交日
      const logDate = customLogDate ?? schedule.createdAt;
      const noteSuffix = [
        schedule.content?.trim() ? `备注：${schedule.content.trim()}` : "",
        content?.trim() ? `意见：${content.trim()}` : "",
      ].filter(Boolean).join("｜");
      if (putActive === "done" && schedule.pointTemplateId) {
        issued = await issueTemplatePoints(tx, {
          orgId: schedule.orgId,
          orgMemberId: schedule.orgMemberId!,
          templateId: schedule.pointTemplateId,
          amountOverride: point ?? null,
          note: [`日程完成：${schedule.title}${slotLabel}`, noteSuffix].filter(Boolean).join("｜"),
          logDate,
          timeSlotId: issueTimeSlotId,
          operator: { id: auth.user.id, name: auth.user.name },
          notify: true,
        });
      } else if (putActive === "failed" && schedule.failPointTemplateId) {
        issued = await issueTemplatePoints(tx, {
          orgId: schedule.orgId,
          orgMemberId: schedule.orgMemberId!,
          templateId: schedule.failPointTemplateId,
          amountOverride: point ?? null,
          note: [`日程失败：${schedule.title}${slotLabel}`, noteSuffix].filter(Boolean).join("｜"),
          logDate,
          timeSlotId: issueTimeSlotId,
          operator: { id: auth.user.id, name: auth.user.name },
          notify: true,
        });
      }
      // 回写实际发放分（未配置模板/未发分 → null）
      await tx.scheduleChangeEvent.update({
        where: { id: pendingEvent.id },
        data: { issuedPoint: issued?.point ?? null },
      });
      return issued?.point ?? null;
    }, { timeout: 30_000, maxWait: 10_000 });

    const updated = await prisma.schedule.findUnique({
      where: { id: schedule.id },
      include: {
        orgMember: { select: { id: true, name: true, active: true } },
        timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
      },
    });
    // 邮件通知：审核结果 → 日程归属成员（绑定账号优先，否则回退提交人）；积分变动通知已由 issueTemplatePoints 同事务入队
    notifyReviewResultFor(schedule, pendingEvent.submitterUserId, schedule.title, true, auth.user.name);
    await recordAudit({
      ...userOperator(auth.user),
      orgId: request.orgId,
      scope: "scheduleRequest",
      action: "review",
      targetType: "日程申请",
      targetId: request.id,
      detail: briefDetail({ result: "done", scheduleId: request.scheduleId, putActive, point: point ?? null, issuedPoint, content: content ?? null }),
    });
    return ok({ action: "done", schedule: updated, issuedPoint });
  } catch (e) {
    return handleError(e, "org/manage/schedule/request/[id]/review");
  }
}
