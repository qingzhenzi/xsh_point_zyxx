import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg, canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage, BizError } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { buildScheduleSnapshot, buildSlotsSnapshot, validateScheduleRefs, validateScheduleSlots } from "@/lib/schedule";
import { notifyScheduleLifecycle } from "@/lib/notify";
import type { Prisma } from "@prisma/client";

const scheduleInclude = {
  orgMember: { select: { id: true, name: true, active: true, userId: true } },
  timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
  slots: { orderBy: { createdAt: "asc" }, include: { timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } } } },
  workTemplate: { select: { id: true, name: true } },
  pointTemplate: { select: { id: true, name: true, point: true, minPoint: true, maxPoint: true } },
  failPointTemplate: { select: { id: true, name: true, point: true, minPoint: true, maxPoint: true } },
  proxySubmitters: { include: { orgMember: { select: { name: true } } } },
} satisfies Prisma.ScheduleInclude;

/** 管理者（owner/superadmin 或持日程读权限的 RBAC 用户）OR 日程目标成员（已绑定账号）可查看详情 */
async function canViewSchedule(userId: string, scheduleId: string) {
  const schedule = await prisma.schedule.findUnique({ where: { id: scheduleId } });
  if (!schedule) return { schedule: null, allowed: false, manager: false };
  // 原 canManageOrg 仅 owner/superadmin，持 org.schedule.* 权限的 RBAC 管理员会被 403；改为按日程权限判定
  const manager = await canReadOrg({ id: userId } as never, schedule.orgId, [
    "org.schedule.manage",
    "org.schedule.review",
    "org.schedule.submit",
  ]).catch(() => false);
  if (manager) return { schedule, allowed: true, manager: true };
  const mine = await prisma.orgMember.findFirst({ where: { orgId: schedule.orgId, userId } });
  return { schedule, allowed: !!mine && schedule.orgMemberId === mine.id, manager: false };
}

/** 日程详情（事件流 + 状态变化申请线程） */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;

    const { schedule, allowed, manager } = await canViewSchedule(auth.user.id, id);
    if (!schedule) return fail("日程不存在", 404);
    if (!allowed) return fail("无权查看该日程", 403);

    const full = await prisma.schedule.findUnique({
      where: { id },
      include: {
        ...scheduleInclude,
        events: { orderBy: { createdAt: "asc" } },
        changeRequests: {
          orderBy: { createdAt: "desc" },
          ...(manager ? {} : { where: { active: true } }),
          include: {
            events: {
              orderBy: { createdAt: "asc" },
              ...(manager ? {} : { where: { active: true } }),
              include: {
                attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true, createdAt: true } },
                scheduleSlot: { include: { timeSlot: { select: { id: true, name: true } } } },
              },
            },
          },
        },
      },
    });
    if (!full) return fail("日程不存在", 404);
    // 拍平代打卡授权（嵌套 orgMember → name）
    const { proxySubmitters, ...rest } = full;
    return ok({
      ...rest,
      proxySubmitters: proxySubmitters.map((p) => ({ id: p.id, orgMemberId: p.orgMemberId, name: p.orgMember.name })),
    });
  } catch (e) {
    return handleError(e, "org/manage/schedule/[id]");
  }
}

const patchSchema = z.object({
  title: z.string().trim().min(1, "标题不能为空").max(100).optional(),
  content: z.string().trim().max(2000).nullable().optional(),
  /** 主时段（兼容单时段客户端；timeSlotIds 未传时生效） */
  timeSlotId: z.string().nullable().optional(),
  /** 多时段重建（undefined = 不变；[] = 清空全部时段） */
  timeSlotIds: z.array(z.string()).optional(),
  /** 换绑目标成员 */
  orgMemberId: z.string().nullable().optional(),
  workTemplateId: z.string().nullable().optional(),
  pointTemplateId: z.string().nullable().optional(),
  failPointTemplateId: z.string().nullable().optional(),
  expireTime: z.string().nullable().optional(),
  /** 批次 id（管理端追加成员时为单条日程补批次；null = 清除批次） */
  batchId: z.string().trim().max(64).nullable().optional(),
  /** 代打卡授权全量覆盖（undefined = 不变；[] = 清空） */
  proxyMemberIds: z.array(z.string()).max(50, "代打卡人最多 50 人").optional(),
});

/**
 * 编辑日程内容（仅管理者，仅进行中/未归档日程；每次修改追加一条 edit 事件快照）。
 * undefined = 不变，null = 清空。
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = patchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { id } = await params;

    const schedule = await prisma.schedule.findUnique({ where: { id } });
    if (!schedule) return fail("日程不存在", 404);
    const wr = await canWriteOrg(auth.user, schedule.orgId, "org.schedule.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织
    if (!schedule.active) return fail("已归档日程不可编辑", 400);
    if (schedule.status !== "pending") return fail("仅进行中的日程可编辑", 400);

    const data = parsed.data;
    // 多时段解析：timeSlotIds 显式传参优先（含 [] 清空）；否则沿用现有 slots；仅传 timeSlotId = 单时段替换
    let nextSlotIds: string[] | null;
    if (data.timeSlotIds !== undefined) {
      nextSlotIds = [...new Set(data.timeSlotIds.filter(Boolean))];
    } else if (data.timeSlotId !== undefined) {
      nextSlotIds = data.timeSlotId ? [data.timeSlotId] : [];
    } else {
      nextSlotIds = null; // 不变
    }
    const mainTimeSlotId =
      nextSlotIds !== null ? nextSlotIds[0] ?? null : data.timeSlotId !== undefined ? data.timeSlotId : schedule.timeSlotId;

    const next = {
      title: (data.title ?? schedule.title).trim(),
      content: data.content !== undefined ? data.content : schedule.content,
      timeSlotId: mainTimeSlotId,
      orgMemberId: data.orgMemberId !== undefined ? data.orgMemberId : schedule.orgMemberId,
      workTemplateId: data.workTemplateId !== undefined ? data.workTemplateId : schedule.workTemplateId,
      pointTemplateId: data.pointTemplateId !== undefined ? data.pointTemplateId : schedule.pointTemplateId,
      failPointTemplateId: data.failPointTemplateId !== undefined ? data.failPointTemplateId : schedule.failPointTemplateId,
      expireTime:
        data.expireTime !== undefined
          ? data.expireTime
            ? new Date(data.expireTime)
            : null
          : schedule.expireTime,
      batchId: data.batchId !== undefined ? data.batchId || null : schedule.batchId,
    };
    if (!next.orgMemberId) return fail("日程必须绑定目标成员", 400);
    if (!next.title) return fail("标题不能为空", 400);
    if (next.expireTime && isNaN(next.expireTime.getTime())) return fail("过期时间格式无效", 400);

    if (nextSlotIds !== null && nextSlotIds.length) {
      const slotCheck = await validateScheduleSlots(schedule.orgId, nextSlotIds);
      if (slotCheck.error) return fail(slotCheck.error, 400);
      nextSlotIds = slotCheck.uniqueIds;
    }
    const refError = await validateScheduleRefs(schedule.orgId, {
      workTemplateId: next.workTemplateId,
      pointTemplateId: next.pointTemplateId,
      failPointTemplateId: next.failPointTemplateId,
    });
    if (refError) return fail(refError, 400);
    const targetUser = await prisma.orgMember.findFirst({ where: { id: next.orgMemberId!, orgId: schedule.orgId } });
    if (!targetUser) return fail("目标成员不存在", 404);
    if (!targetUser.active) return fail("目标成员已归档", 400);

    const updated = await prisma.$transaction(async (tx) => {
      const row = await tx.schedule.update({ where: { id }, data: next, include: scheduleInclude });
      if (nextSlotIds !== null) {
        // 重建时段（仅 pending 日程可编辑）：已发放奖励/负奖励的时段不可移除，且保留原行，
        // 避免抹掉发放时间戳后成员重复申请 → 重复发分（时段级结评后日程仍是 pending）
        const existingSlots = await tx.scheduleSlot.findMany({
          where: { scheduleId: id },
          include: { timeSlot: { select: { name: true } } },
        });
        const issuedSlots = existingSlots.filter((s) => s.rewardIssuedAt || s.punishIssuedAt);
        const nextTsSet = new Set(nextSlotIds);
        const removedIssued = issuedSlots.filter((s) => !nextTsSet.has(s.timeSlotId));
        if (removedIssued.length) {
          throw new BizError(
            `时段「${removedIssued.map((s) => s.timeSlot?.name ?? s.timeSlotId).join("、")}」已发放过分值，不可移除；如需调整请先处理该时段`,
            400
          );
        }
        const keepIds = issuedSlots.map((s) => s.id);
        await tx.scheduleSlot.deleteMany({
          where: { scheduleId: id, ...(keepIds.length ? { id: { notIn: keepIds } } : {}) },
        });
        const keptTs = new Set(issuedSlots.map((s) => s.timeSlotId));
        const toCreate = nextSlotIds.filter((ts) => !keptTs.has(ts));
        if (toCreate.length) {
          await tx.scheduleSlot.createMany({
            data: toCreate.map((timeSlotId) => ({ orgId: schedule.orgId, scheduleId: id, timeSlotId })),
          });
        }
      }
      const slotsSnapshot = await buildSlotsSnapshot(
        tx,
        nextSlotIds !== null ? nextSlotIds : (await tx.scheduleSlot.findMany({ where: { scheduleId: id }, orderBy: { createdAt: "asc" } })).map((s) => s.timeSlotId)
      );
      const snapshot = await buildScheduleSnapshot(tx, next);
      await tx.scheduleEvent.create({
        data: {
          orgId: schedule.orgId,
          scheduleId: id,
          type: "edit",
          title: next.title,
          content: next.content,
          timeSlotId: next.timeSlotId,
          orgMemberId: next.orgMemberId,
          workTemplateId: next.workTemplateId,
          pointTemplateId: next.pointTemplateId,
          failPointTemplateId: next.failPointTemplateId,
          expireTime: next.expireTime,
          status: row.status,
          snapshot: snapshot as unknown as Prisma.InputJsonValue,
          ...(slotsSnapshot.length && { slots: slotsSnapshot as unknown as Prisma.InputJsonValue }),
          operatorUserId: auth.user.id,
          operatorName: auth.user.name,
        },
      });
      // 代打卡授权全量覆盖（undefined = 不变；[] = 清空）；需为本组织启用中成员
      if (data.proxyMemberIds !== undefined) {
        const proxyIds = [...new Set(data.proxyMemberIds)];
        if (proxyIds.length) {
          const proxyCnt = await tx.orgMember.count({ where: { id: { in: proxyIds }, orgId: schedule.orgId, active: true } });
          if (proxyCnt !== proxyIds.length) throw new BizError("部分代打卡人不存在或已归档", 400);
        }
        await tx.scheduleProxySubmitter.deleteMany({ where: { scheduleId: id } });
        if (proxyIds.length) {
          await tx.scheduleProxySubmitter.createMany({
            data: proxyIds.map((orgMemberId) => ({ orgId: schedule.orgId, scheduleId: id, orgMemberId })),
          });
        }
      }
      return row;
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: schedule.orgId,
      scope: "schedule",
      action: "update",
      targetType: "日程",
      targetId: updated.id,
      targetLabel: updated.title,
      detail: briefDetail({ ...(parsed.data as Record<string, unknown>) }),
    });
    // 邮件通知：日程更新 → 新目标成员；若指派对象变更，旧成员收到取消通知
    const when = updated.slots.map((s) => s.timeSlot?.name).filter(Boolean).join("、") || "未指定时段";
    notifyScheduleLifecycle("updated", [{ orgMemberId: next.orgMemberId, orgId: schedule.orgId }], updated.title, when, auth.user.name).catch(
      (err) => console.error("[notify] 日程更新邮件入队失败:", err)
    );
    if (schedule.orgMemberId && schedule.orgMemberId !== next.orgMemberId) {
      notifyScheduleLifecycle("cancelled", [{ orgMemberId: schedule.orgMemberId, orgId: schedule.orgId }], schedule.title, when, auth.user.name).catch(
        (err) => console.error("[notify] 日程取消（换人）邮件入队失败:", err)
      );
    }
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/schedule/[id]");
  }
}
