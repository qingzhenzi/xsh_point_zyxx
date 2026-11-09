import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg, canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { lockBalance } from "@/lib/pglock";
import { roundPoint } from "@/lib/point";
import { notifyPointLogAdjusted } from "@/lib/notify";

/** 单条积分流水详情（含成员/模板/时段/附件） */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const log = await prisma.pointLog.findUnique({
      where: { id },
      include: {
        orgMember: { select: { id: true, name: true } },
        pointTemplate: { select: { id: true, name: true, point: true } },
        timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
        attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true, createdAt: true } },
        events: {
          orderBy: { createdAt: "desc" as const },
          select: { id: true, type: true, content: true, operatorName: true, createdAt: true },
        },
      },
    });
    if (!log) return fail("流水不存在", 404);
    if (!(await canReadOrg(auth.user, log.orgId, ["org.point.log", "org.point.exec"]))) return fail("无权访问该组织流水", 403);

    return ok(log);
  } catch (e) {
    return handleError(e, "org/manage/point/log/[id]");
  }
}

const patchSchema = z.object({
  /** false 归档（不进入余额计算，需填写原因）/ true 恢复（需填写原因，作为该得分的最新备注） */
  active: z.boolean(),
  /** 归档原因（归档时必填，1~100 字） */
  archiveReason: z.string().trim().min(1).max(100).optional(),
  /** 恢复原因（恢复时必填，1~100 字；包装后追加到流水备注，不覆盖原备注） */
  restoreReason: z.string().trim().min(1).max(100).optional(),
  /** 恢复时可选的新分值（不传 = 保留原分值） */
  point: z.number().optional(),
  /** 恢复时可选的新积分模板 id（不传 = 保留原模板） */
  pointTemplateId: z.string().optional(),
  /** 恢复时可选的新时段 id（不传 = 保留原时段） */
  timeSlotId: z.string().optional(),
  /** 恢复时可选的新备注（不传 = 保留原备注，仅追加恢复原因） */
  note: z.string().optional(),
  /** 恢复时可选的新发生日期（ISO 字符串，如 2026-11-04；不传 = 保留原日期） */
  logDate: z.string().optional(),
});

/**
 * 归档/恢复单条流水（事务，余额同步）
 * 余额语义：Point.point = 全部 active 流水之和。
 * - 归档：该流水退出计算，余额重算 = SUM(active)
 * - 恢复：重新计入，余额重算；可选传入 point/pointTemplateId/timeSlotId/note 对分值、模板、时段、备注进行更正
 * 幂等：状态相同时直接返回。
 */
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const parsed = patchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { id } = await params;
    const log = await prisma.pointLog.findUnique({
      where: { id },
      include: {
        pointTemplate: { select: { id: true, name: true, point: true } },
        timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
      },
    });
    if (!log) return fail("流水不存在", 404);
    const wr = await canWriteOrg(auth.user, log.orgId, "org.point.log");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织流水
    // 操作人成员档案（事件留痕展示用；可空：未绑定成员）
    const operatorMemberId = (
      await prisma.orgMember.findFirst({ where: { orgId: log.orgId, userId: auth.user.id }, select: { id: true } })
    )?.id ?? null;

    const { active, archiveReason, restoreReason, point, pointTemplateId, timeSlotId, note, logDate } = parsed.data;
    if (!active && !archiveReason) return fail("归档必须填写原因", 400);
    // 仅“归档→恢复”（active 由 false 变 true）必须填写恢复原因；
    // 原地修正（active 保持不变）不强制恢复原因，可由前端在 note/恢复原因中填写修正说明
    if (active && !log.active && !restoreReason) return fail("恢复必须填写原因", 400);

    const hasCorrection = point !== undefined || pointTemplateId !== undefined || timeSlotId !== undefined || note !== undefined || logDate !== undefined;

    if (log.active === active && !hasCorrection) {
      // 纯幂等：状态相同且无修正字段，直接返回
      const balance = (await prisma.point.findUnique({ where: { orgMemberId: log.orgMemberId } }))?.point ?? 0;
      return ok({ log, balance });
    }

    // ---------- 覆盖值校验（恢复或原地修正时生效，active 均为 true） ----------
    let tpl: { name: string; point: number } | null = null;
    let slot: { name: string; startTime: string | null; endTime: string | null } | null = null;
    const changes: string[] = []; // 记录变更字段，用于事件/审计

    // 校验模板
    if (pointTemplateId) {
      const found = await prisma.pointTemplate.findFirst({ where: { id: pointTemplateId, orgId: log.orgId } });
      if (!found) return fail("积分模板不存在", 404);
      if (!found.active) return fail("积分模板已归档", 400);
      const effPoint = point !== undefined ? point : log.point;
      if (effPoint !== 0) {
        if (found.minPoint == null && found.maxPoint == null) {
          if (effPoint !== found.point) return fail(`模板「${found.name}」为固定分模板（${found.point} 分），分值需与模板一致`, 400);
        } else {
          if (found.minPoint != null && effPoint < found.minPoint) return fail(`分值低于模板「${found.name}」下限 ${found.minPoint}`, 400);
          if (found.maxPoint != null && effPoint > found.maxPoint) return fail(`分值超过模板「${found.name}」上限 ${found.maxPoint}`, 400);
        }
      }
      tpl = { name: found.name, point: found.point };
      if (log.pointTemplateId !== pointTemplateId) changes.push(`模板：${(log.pointTemplate?.name ?? "未关联")} → ${found.name}`);
    }

    // 校验时段
    if (timeSlotId) {
      const found = await prisma.timeSlot.findFirst({ where: { id: timeSlotId, orgId: log.orgId } });
      if (!found) return fail("时段不存在", 404);
      slot = { name: found.name, startTime: found.startTime, endTime: found.endTime };
      if (log.timeSlotId !== timeSlotId) changes.push(`时段：${(log.timeSlot?.name ?? "未关联")} → ${found.name}`);
    }

    // 校验分值/备注/日期变更
    const effPoint = point !== undefined ? point : log.point;
    if (point !== undefined && point !== log.point) {
      changes.push(`分值：${log.point} → ${point}`);
    }
    if (note !== undefined && note !== log.note) {
      changes.push(`备注：${(log.note ?? "（无）")} → ${note}`);
    }
    if (logDate !== undefined && logDate !== null) {
      const ld = new Date(`${logDate}T00:00:00`);
      if (isNaN(ld.getTime())) return fail("发生日期格式非法", 400);
      const oldLd = log.logDate ? new Date(log.logDate).toISOString().slice(0, 10) : "（无）";
      if (oldLd !== logDate) changes.push(`发生日期：${oldLd} → ${logDate}`);
    }

    const isRestore = active && !log.active;   // 归档 → 激活
    const isCorrection = active && log.active && hasCorrection; // 激活 → 激活，字段更正（原地修正）
    const eventType = isCorrection ? "correct" : active ? "restore" : "archive";

    const result = await prisma.$transaction(async (tx) => {
      // 按成员串行化余额读改写（与发分路径互斥，防止并发丢更新）
      await lockBalance(tx, log.orgMemberId);

      // 构建新备注：保留原备注 + 可选新备注 + 恢复/修正原因
      const noteParts: string[] = [];
      if (active) {
        if (note !== undefined && note.trim()) noteParts.push(note.trim());
        else if (log.note) noteParts.push(log.note);
        if (isRestore) {
          noteParts.push(`恢复：${restoreReason}`);
        } else if (isCorrection && restoreReason) {
          noteParts.push(`修正：${restoreReason}`);
        }
      }
      const newNote = noteParts.join("；").slice(0, 200);

      const updated = await tx.pointLog.update({
        where: { id },
        data: {
          active,
          point: active && point !== undefined ? point : log.point,
          pointTemplateId: active && pointTemplateId !== undefined ? pointTemplateId : log.pointTemplateId,
          timeSlotId: active && timeSlotId !== undefined ? timeSlotId : log.timeSlotId,
          ...(active && logDate !== undefined && { logDate: new Date(`${logDate}T00:00:00`) }),
          note: newNote,
          ...(active ? { archiveReason: null } : { archiveReason: archiveReason! }),
        },
        include: {
          orgMember: { select: { id: true, name: true } },
          pointTemplate: { select: { id: true, name: true, point: true } },
          timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
          attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true } },
        },
      });
      // 变动留痕：归档 / 恢复 / 原地修正 三类事件
      const eventContent = isCorrection
        ? (restoreReason ? `修正：${restoreReason}` : (changes.length ? changes.join("；") : "修正流水"))
        : active
          ? changes.length
            ? `${restoreReason}；更正：${changes.join("；")}`
            : restoreReason
          : archiveReason!;
      await tx.pointLogEvent.create({
        data: {
          orgId: log.orgId,
          logId: id,
          type: eventType,
          content: eventContent,
          operatorUserId: auth.user.id,
          operatorMemberId,
          operatorName: auth.user.name,
        },
        select: { id: true },
      });
      // 重算余额 = SUM(active 流水)（自动修复历史不一致）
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
      // 修正/恢复改了该笔分值后，同步快照里的“变动前/后余额”，避免详情页展示旧余额与新分值不一致
      let resultLog = updated;
      if ((isCorrection || isRestore) && updated.snapshot && typeof updated.snapshot === "object") {
        const snap = {
          ...(updated.snapshot as Record<string, unknown>),
          balanceBefore: roundPoint(balance - updated.point),
          balanceAfter: balance,
        };
        resultLog = await tx.pointLog.update({
          where: { id },
          data: { snapshot: snap },
          include: {
            orgMember: { select: { id: true, name: true } },
            pointTemplate: { select: { id: true, name: true, point: true } },
            timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
            attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true } },
          },
        });
      }
      return { log: resultLog, balance };
    }, { timeout: 30_000, maxWait: 10_000 });

    await recordAudit({
      ...userOperator(auth.user),
      orgId: result.log.orgId,
      scope: "pointLog",
      action: eventType,
      targetType: "积分流水",
      targetId: result.log.id,
      detail: briefDetail({
        point: result.log.point,
        memberName: result.log.orgMember?.name,
        archiveReason,
        restoreReason,
        isCorrection,
        changes: changes.length ? changes : undefined,
        newTemplate: tpl?.name ?? null,
        newTimeSlot: slot?.name ?? null,
        balanceAfter: result.balance,
      }),
    });

    // 通知被操作成员绑定账号（归档/恢复/修正 → 余额变动；受 pointChange 订阅控制，队列异步失败不阻断）
    const beforeBalance = active
      ? roundPoint(result.balance - result.log.point)
      : roundPoint(result.balance + result.log.point);
    notifyPointLogAdjusted({
      orgId: result.log.orgId,
      orgMemberId: log.orgMemberId,
      point: result.log.point,
      archived: !active,
      isCorrection,
      archiveReason: active ? null : archiveReason ?? null,
      restoreReason: active && !isCorrection ? restoreReason ?? null : null,
      correctionReason: isCorrection ? restoreReason ?? null : null,
      changes,
      templateName: result.log.pointTemplate?.name ?? null,
      slotName: result.log.timeSlot?.name ?? null,
      note: result.log.note ?? null,
      logDate: result.log.logDate ?? null,
      balanceBefore: beforeBalance,
      balanceAfter: result.balance,
      operatorName: auth.user.name,
    }).catch(() => {});

    return ok(result);
  } catch (e) {
    return handleError(e, "org/manage/point/log/[id]");
  }
}
