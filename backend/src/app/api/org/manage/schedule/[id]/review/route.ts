import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage, BizError } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { buildScheduleSnapshot, issueTemplatePoints, maybeCompleteSchedule } from "@/lib/schedule";
import { notifyScheduleMarked } from "@/lib/notify";
import type { Prisma } from "@prisma/client";

const reviewSchema = z.object({
  /** 管理者直接标记的结论：done 完成 / failed 失败 */
  targetType: z.enum(["done", "failed"]),
  /** 覆盖模板分值（需在模板 min/max 范围内）；缺省按模板分值 */
  point: z.number().refine((v) => v !== 0, "积分不能为 0").optional(),
  /** 结评原因：直接完成/标记失败均必填；写入状态事件 statusNote、申请审核意见 reviewContent
   *  与积分流水备注「意见：…」，成员端时间线/积分记录均可见 */
  content: z.string().trim().min(1, "直接结评需填写原因").max(500),
  /** 结评时段（可选，多时段日程：指定本次完成/失败覆盖哪些时段，每个时段各记一条状态事件） */
  timeSlotIds: z.array(z.string()).max(20).optional(),
  /** 直接标记状态但不结评发分：不按模板发放任何积分、不产生积分流水（仅整条结评支持） */
  noPoint: z.boolean().optional(),
  /** 直审附件（先传后提：暂存附件 id，挂到自提自批/回写的申请事件上，成员端申请记录可见） */
  attachmentIds: z.array(z.string()).max(5).optional(),
  /** 业务发生日期（ISO 字符串，如 2026-11-04；空 = 提交日即日程创建日） */
  logDate: z.string().optional(),
});

/**
 * 管理者直接标记完成/失败。
 * 若该日程存在未决状态申请：回写审核结论（getActive=targetType、审核人、备注）并关闭申请，不再另建合并记录；
 * 否则自提自批：一次性创建申请 + 提交审核合并事件。
 * done → 按 target_template_point_id 发分（可覆盖，走模板范围校验）；failed → 仅在标记失败时触发 fail_point_template_id；
 * noPoint → 跳过发分（不产生积分流水），状态事件备注注明「未结评发分」；
 * attachmentIds → 暂存附件转正挂到申请事件（自提自批的合并事件，或回写的待审事件）；同一批附件会复用于
 *   同批次多条日程的循环直审，故转正不删除 staging（24h 未引用自动清理，且 staging 不计入组织配额）。
 * 过期不在此流程内（仅前端展示，不改状态）。
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = reviewSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { targetType, point, content, timeSlotIds, noPoint, attachmentIds = [], logDate: logDateInput } = parsed.data;
    let customLogDate: Date | null = null;
    if (logDateInput) {
      const d = new Date(`${logDateInput}T00:00:00`);
      if (isNaN(d.getTime())) return fail("发生日期格式非法", 400);
      customLogDate = d;
    }
    const { id } = await params;

    const schedule = await prisma.schedule.findUnique({ where: { id }, include: { slots: { include: { timeSlot: { select: { name: true } } } } } });
    if (!schedule) return fail("日程不存在", 404);
    const wr = await canWriteOrg(auth.user, schedule.orgId, "org.schedule.review");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织
    if (!schedule.active) return fail("已归档日程不可操作", 400);
    if (schedule.status !== "pending") return fail("该日程已处理，不可重复操作", 400);

    // 结评时段校验：必须属于该日程；已发分的时段自动跳过
    const reviewedSlots = (timeSlotIds ?? [])
      .map((tsid) => schedule.slots.find((s) => s.id === tsid))
      .filter((s): s is NonNullable<typeof s> => !!s);
    if (timeSlotIds?.length && reviewedSlots.length !== timeSlotIds.length) return fail("所选时段不属于该日程", 400);
    const slotMode = reviewedSlots.length > 0; // 时段级结评：只处理所选时段，全部时段有结论后日程自动完成
    const skippedSlotNames = reviewedSlots.filter((s) => s.rewardIssuedAt || s.punishIssuedAt).map((s) => s.timeSlot?.name ?? s.id);
    const actionableSlots = reviewedSlots.filter((s) => !s.rewardIssuedAt && !s.punishIssuedAt);

    // noPoint/附件约束预检：时段级结评涉及「已发放」时间戳标记，不发分语义不适用；附件只挂申请事件（时段级无合并/回写事件兜底）
    if (noPoint && point != null) return fail("不发分结评时不能同时调整分值", 400);
    if (noPoint && slotMode) return fail("时段级结评需按模板发分；不发分请使用整条直接完成", 400);
    if (slotMode && attachmentIds.length) return fail("时段级结评暂不支持附件，请使用整条结评", 400);
    if (attachmentIds.length) {
      const staged = await prisma.attachmentStaging.findMany({ where: { id: { in: attachmentIds }, orgId: schedule.orgId, userId: auth.user.id }, select: { id: true } });
      if (staged.length !== attachmentIds.length) return fail("部分上传附件已失效或不存在，请重新上传", 400);
    }

    const result = await prisma.$transaction(async (tx) => {
      // 0. 挂起的 open 申请回写：整条结评 → 全部回写关闭；时段级结评 → 仅回写对应时段的申请（其余保持受理中）
      const openRequests = await tx.scheduleChangeRequest.findMany({
        where: { scheduleId: id, status: "open" },
        select: { id: true },
      });
      let mergedEventId: string | null = null;
      let closedRequests = 0;
      const pendingEventsWhere = {
        requestId: { in: openRequests.map((r) => r.id) },
        active: true,
        getActive: null as string | null,
        ...(slotMode && { scheduleSlotId: { in: actionableSlots.map((s) => s.id) } }),
      };
      const pendingEvents = openRequests.length ? await tx.scheduleChangeEvent.findMany({ where: pendingEventsWhere, select: { id: true, requestId: true } }) : [];
      if (openRequests.length) {
        if (pendingEvents.length) {
          await tx.scheduleChangeEvent.updateMany({
            where: { id: { in: pendingEvents.map((e) => e.id) } },
            data: {
              getActive: targetType,
              reviewerUserId: auth.user.id,
              reviewerName: auth.user.name,
              reviewContent: noPoint ? [content?.trim() || null, "未结评发分"].filter(Boolean).join("；") : content ?? null,
            },
          });
        }
        // 关闭申请：仅当该申请下不再有待审事件（时段级结评后其他时段仍受理中 → 保持 open）
        const affectedRequestIds = [...new Set(pendingEvents.map((e) => e.requestId))];
        for (const rid of affectedRequestIds) {
          const restPending = await tx.scheduleChangeEvent.count({ where: { requestId: rid, active: true, getActive: null } });
          await tx.scheduleChangeRequest.update({ where: { id: rid }, data: { status: restPending ? "open" : "closed" } });
          if (!restPending) closedRequests++;
        }
      } else if (!slotMode) {
        // 1. 申请单（直接审核 → 立即关闭）
        const request = await tx.scheduleChangeRequest.create({
          data: { orgId: schedule.orgId, scheduleId: id, status: "closed" },
        });
        // 2. 提交 + 审核合并事件
        const merged = await tx.scheduleChangeEvent.create({
          data: {
            orgId: schedule.orgId,
            requestId: request.id,
            putActive: targetType,
            getActive: "done",
            reviewContent: content ?? null,
            point: point ?? null,
            submitterUserId: auth.user.id,
            submitterName: auth.user.name,
            reviewerUserId: auth.user.id,
            reviewerName: auth.user.name,
          },
        });
        mergedEventId = merged.id;
      }
      const snapshot = await buildScheduleSnapshot(tx, schedule);
      // 流水备注附当时的日程备注与审核意见；业务日期 = 提交日
      const logDate = customLogDate ?? schedule.createdAt;
      const noteSuffix = [
        schedule.content?.trim() ? `备注：${schedule.content.trim()}` : "",
        content?.trim() ? `意见：${content.trim()}` : "",
      ].filter(Boolean).join("｜");
      let issued: { point: number; logId: string } | null = null;
      let skippedPoints = false;
      let autoCompleted = false;
      if (slotMode) {
        // 时段级结评：逐时段标记发分 + 留痕事件；不改动整条状态，全部时段有结论后自动完成
        for (const slot of actionableSlots) {
          await tx.scheduleSlot.update({
            where: { id: slot.id },
            data: targetType === "done" ? { rewardIssuedAt: new Date() } : { punishIssuedAt: new Date() },
          });
          const slotLabel = slot.timeSlot?.name ?? "所选时段";
          await tx.scheduleEvent.create({
            data: {
              orgId: schedule.orgId,
              scheduleId: id,
              type: "status",
              title: schedule.title,
              content: schedule.content,
              timeSlotId: slot.timeSlotId,
              orgMemberId: schedule.orgMemberId,
              workTemplateId: schedule.workTemplateId,
              pointTemplateId: schedule.pointTemplateId,
              failPointTemplateId: schedule.failPointTemplateId,
              expireTime: schedule.expireTime,
              status: targetType,
              statusNote: [`时段：${slotLabel}`, content].filter(Boolean).join("；") || null,
              scheduleSlotId: slot.id,
              snapshot: snapshot as unknown as Prisma.InputJsonValue,
              operatorUserId: auth.user.id,
              operatorName: auth.user.name,
            },
          });
          if (targetType === "done" && schedule.pointTemplateId) {
            await issueTemplatePoints(tx, {
              orgId: schedule.orgId,
              orgMemberId: schedule.orgMemberId!,
              templateId: schedule.pointTemplateId,
              amountOverride: point ?? null,
              note: [`日程完成（时段：${slotLabel}）：${schedule.title}`, noteSuffix].filter(Boolean).join("｜"),
              logDate,
              timeSlotId: slot.timeSlotId,
              operator: { id: auth.user.id, name: auth.user.name },
              notify: true,
            });
          } else if (targetType === "failed" && schedule.failPointTemplateId) {
            await issueTemplatePoints(tx, {
              orgId: schedule.orgId,
              orgMemberId: schedule.orgMemberId!,
              templateId: schedule.failPointTemplateId,
              amountOverride: point ?? null,
              note: [`日程失败（时段：${slotLabel}）：${schedule.title}`, noteSuffix].filter(Boolean).join("｜"),
              logDate,
              timeSlotId: slot.timeSlotId,
              operator: { id: auth.user.id, name: auth.user.name },
              notify: true,
            });
          }
        }
        autoCompleted = await maybeCompleteSchedule(tx, id);
        if (autoCompleted) {
          await tx.scheduleEvent.create({
            data: {
              orgId: schedule.orgId,
              scheduleId: id,
              type: "status",
              title: schedule.title,
              content: schedule.content,
              timeSlotId: schedule.timeSlotId,
              orgMemberId: schedule.orgMemberId,
              workTemplateId: schedule.workTemplateId,
              pointTemplateId: schedule.pointTemplateId,
              failPointTemplateId: schedule.failPointTemplateId,
              expireTime: schedule.expireTime,
              status: "done",
              statusNote: "全部时段已处理，日程自动完成",
              snapshot: snapshot as unknown as Prisma.InputJsonValue,
              operatorUserId: auth.user.id,
              operatorName: auth.user.name,
            },
          });
        }
      } else {
        // 整条结评：整条置状态 + 主事件；已有时段级发分时不再重复发分
        await tx.schedule.update({ where: { id }, data: { status: targetType } });
        await tx.scheduleEvent.create({
          data: {
            orgId: schedule.orgId,
            scheduleId: id,
            type: "status",
            title: schedule.title,
            content: schedule.content,
            timeSlotId: schedule.timeSlotId,
            orgMemberId: schedule.orgMemberId,
            workTemplateId: schedule.workTemplateId,
            pointTemplateId: schedule.pointTemplateId,
            failPointTemplateId: schedule.failPointTemplateId,
            expireTime: schedule.expireTime,
            status: targetType,
            statusNote: noPoint ? [content?.trim() || null, "未结评发分"].filter(Boolean).join("；") : content ?? null,
            snapshot: snapshot as unknown as Prisma.InputJsonValue,
            operatorUserId: auth.user.id,
            operatorName: auth.user.name,
          },
        });
        const slotIssued = schedule.slots.some((s) => s.rewardIssuedAt || s.punishIssuedAt);
        if (slotIssued) {
          skippedPoints = true;
        } else if (targetType === "done" && schedule.pointTemplateId && !noPoint) {
          issued = await issueTemplatePoints(tx, {
            orgId: schedule.orgId,
            orgMemberId: schedule.orgMemberId!,
            templateId: schedule.pointTemplateId,
            amountOverride: point ?? null,
            note: [`日程完成：${schedule.title}`, noteSuffix].filter(Boolean).join("｜"),
            logDate,
            timeSlotId: schedule.timeSlotId,
            operator: { id: auth.user.id, name: auth.user.name },
            notify: true,
          });
        } else if (targetType === "failed" && schedule.failPointTemplateId && !noPoint) {
          issued = await issueTemplatePoints(tx, {
            orgId: schedule.orgId,
            orgMemberId: schedule.orgMemberId!,
            templateId: schedule.failPointTemplateId,
            amountOverride: point ?? null,
            note: [`日程失败：${schedule.title}`, noteSuffix].filter(Boolean).join("｜"),
            logDate,
            timeSlotId: schedule.timeSlotId,
            operator: { id: auth.user.id, name: auth.user.name },
            notify: true,
          });
        }
        // 直审附件转正：挂到自提自批合并事件，或回写的待审事件；不删除 staging（同批次多条日程循环直审复用同一组附件）
        if (attachmentIds.length) {
          const targetEventIds = mergedEventId ? [mergedEventId] : pendingEvents.map((e) => e.id);
          if (!targetEventIds.length) throw new BizError("没有可挂载附件的申请事件", 400);
          const stagedRows = await tx.attachmentStaging.findMany({ where: { id: { in: attachmentIds }, orgId: schedule.orgId, userId: auth.user.id } });
          if (stagedRows.length !== attachmentIds.length) throw new BizError("部分上传附件已失效或不存在，请重新上传", 400);
          await tx.scheduleChangeEventAttachment.createMany({
            data: targetEventIds.flatMap((eventId) =>
              stagedRows.map((s) => ({ orgId: s.orgId, eventId, fileName: s.fileName, fileSize: s.fileSize, mimeType: s.mimeType, storageKey: s.storageKey }))
            ),
          });
        }
      }
      // 回写实际发放分：被审核的成员申请事件 / 自提自批合并事件
      if (mergedEventId) {
        await tx.scheduleChangeEvent.update({ where: { id: mergedEventId }, data: { issuedPoint: issued?.point ?? null } });
      } else if (closedRequests) {
        await tx.scheduleChangeEvent.updateMany({
          where: { requestId: { in: openRequests.map((r) => r.id) }, active: true, getActive: targetType },
          data: { issuedPoint: issued?.point ?? null },
        });
      }
      return { issuedPoint: issued?.point ?? null, closedRequests, skippedPoints, autoCompleted, skippedSlotNames };
    }, { timeout: 30_000, maxWait: 10_000 });

    const updated = await prisma.schedule.findUnique({
      where: { id },
      include: {
        orgMember: { select: { id: true, name: true, active: true } },
        timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
        pointTemplate: { select: { id: true, name: true, point: true } },
        failPointTemplate: { select: { id: true, name: true, point: true } },
      },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: schedule.orgId,
      scope: "schedule",
      action: "review",
      targetType: "日程直审",
      targetId: schedule.id,
      targetLabel: schedule.title,
      detail: briefDetail({ targetType, point: point ?? null, noPoint: noPoint || null, issuedPoint: result.issuedPoint, content: content ?? null, closedRequests: result.closedRequests, attachments: attachmentIds.length }),
    });
    // 邮件通知：日程被直接标记 → 目标成员绑定账号（积分变动通知已由 issueTemplatePoints 同事务入队）
    if (updated?.orgMember) {
      const target = await prisma.orgMember.findUnique({ where: { id: updated.orgMember.id }, select: { userId: true } });
      notifyScheduleMarked(target?.userId ?? null, schedule.title, targetType, result.issuedPoint, auth.user.name).catch(
        (err) => console.error("[notify] 直审标记邮件入队失败:", err)
      );
    }
    return ok({ schedule: updated, issuedPoint: result.issuedPoint, closedRequests: result.closedRequests, skippedPoints: result.skippedPoints, autoCompleted: result.autoCompleted, skippedSlotNames: result.skippedSlotNames });
  } catch (e) {
    return handleError(e, "org/manage/schedule/[id]/review");
  }
}
