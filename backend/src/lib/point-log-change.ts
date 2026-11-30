/**
 * 单条积分流水的归档 / 恢复 / 原地修正（事务 + 余额重算 + 事件留痕 + 审计 + 通知）。
 *
 * 抽成服务层的原因：单条 PATCH 与批量接口必须共用同一套校验/事务/留痕语义，
 * 避免批量修正与单条修正出现两套行为。调用方只负责鉴权入口与响应包装。
 */
import type { User } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { canWriteOrg } from "@/lib/org";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { lockBalance } from "@/lib/pglock";
import { roundPoint } from "@/lib/point";
import { notifyPointLogAdjusted } from "@/lib/notify";

/** 业务校验错误（由调用方转换为 4xx 响应 / 逐条失败） */
export class PointLogChangeError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "PointLogChangeError";
    this.status = status;
  }
}

export interface PointLogChangeInput {
  user: User;
  logId: string;
  active: boolean;
  archiveReason?: string;
  restoreReason?: string;
  point?: number;
  pointTemplateId?: string;
  timeSlotId?: string;
  note?: string;
  logDate?: string;
  /**
   * 批量修正专用：目标流水已被并发归档时，用这个原因按「恢复 + 更正」处理，
   * 而不是报「恢复必须填写原因」。
   */
  archivedFallbackReason?: string;
  /** 批量场景跳过逐条审计（由批量接口统一记一条） */
  skipAudit?: boolean;
  /** 批量场景预取的操作人成员档案，避免逐条查询 */
  operatorMemberId?: string | null;
}

export type PointLogEventType = "archive" | "restore" | "correct" | "skipped";

/** 本地日期 YYYY-MM-DD（业务发生日期；不用 toISOString 以免时区偏移一天） */
function localDay(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 余额语义：Point.point = 全部 active 流水之和。
 * - 归档：该流水退出计算，余额重算 = SUM(active)
 * - 恢复：重新计入，余额重算；可选 point/pointTemplateId/timeSlotId/note/logDate 更正
 * - 原地修正：active 不变，仅更正字段；可选 restoreReason 作为修正说明
 * 幂等：状态相同且无修正字段时直接返回 skipped。
 */
export async function applyPointLogChange(input: PointLogChangeInput) {
  const { user, logId, active } = input;
  let { archiveReason, restoreReason } = input;
  const { point, pointTemplateId, timeSlotId, note, logDate } = input;

  const log = await prisma.pointLog.findUnique({
    where: { id: logId },
    include: {
      pointTemplate: { select: { id: true, name: true, point: true } },
      timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
    },
  });
  if (!log) throw new PointLogChangeError("流水不存在", 404);
  const wr = await canWriteOrg(user, log.orgId, "org.point.log");
  if (!wr.ok) throw new PointLogChangeError(wr.error, wr.status);

  // 操作人成员档案（事件留痕展示用；可空：未绑定成员）
  const operatorMemberId =
    input.operatorMemberId !== undefined
      ? input.operatorMemberId
      : (await prisma.orgMember.findFirst({ where: { orgId: log.orgId, userId: user.id }, select: { id: true } }))?.id ?? null;

  if (!active && !archiveReason) throw new PointLogChangeError("归档必须填写原因", 400);
  // 仅“归档→恢复”（active 由 false 变 true）必须填写恢复原因；
  // 原地修正不强制原因。批量修正遇到并发归档时用 fallback 原因按恢复处理。
  if (active && !log.active && !restoreReason) {
    if (input.archivedFallbackReason) restoreReason = input.archivedFallbackReason;
    else throw new PointLogChangeError("恢复必须填写原因", 400);
  }

  const hasCorrection =
    point !== undefined || pointTemplateId !== undefined || timeSlotId !== undefined || note !== undefined || logDate !== undefined;

  if (log.active === active && !hasCorrection) {
    // 纯幂等：状态相同且无修正字段，直接返回
    const balance = (await prisma.point.findUnique({ where: { orgMemberId: log.orgMemberId } }))?.point ?? 0;
    return { log, balance, eventType: "skipped" as PointLogEventType, skipped: true };
  }

  // ---------- 覆盖值校验（恢复或原地修正时生效，active 均为 true） ----------
  let tpl: { name: string; point: number } | null = null;
  let slot: { name: string; startTime: string | null; endTime: string | null } | null = null;
  const changes: string[] = []; // 记录变更字段，用于事件/审计

  // 校验模板
  if (pointTemplateId) {
    const found = await prisma.pointTemplate.findFirst({ where: { id: pointTemplateId, orgId: log.orgId } });
    if (!found) throw new PointLogChangeError("积分模板不存在", 404);
    if (!found.active) throw new PointLogChangeError("积分模板已归档", 400);
    const effPoint = point !== undefined ? point : log.point;
    if (effPoint !== 0) {
      if (found.minPoint == null && found.maxPoint == null) {
        if (effPoint !== found.point)
          throw new PointLogChangeError(`模板「${found.name}」为固定分模板（${found.point} 分），分值需与模板一致`, 400);
      } else {
        if (found.minPoint != null && effPoint < found.minPoint)
          throw new PointLogChangeError(`分值低于模板「${found.name}」下限 ${found.minPoint}`, 400);
        if (found.maxPoint != null && effPoint > found.maxPoint)
          throw new PointLogChangeError(`分值超过模板「${found.name}」上限 ${found.maxPoint}`, 400);
      }
    }
    tpl = { name: found.name, point: found.point };
    if (log.pointTemplateId !== pointTemplateId)
      changes.push(`模板：${log.pointTemplate?.name ?? "未关联"} → ${found.name}`);
  }

  // 校验时段
  if (timeSlotId) {
    const found = await prisma.timeSlot.findFirst({ where: { id: timeSlotId, orgId: log.orgId } });
    if (!found) throw new PointLogChangeError("时段不存在", 404);
    slot = { name: found.name, startTime: found.startTime, endTime: found.endTime };
    if (log.timeSlotId !== timeSlotId)
      changes.push(`时段：${log.timeSlot?.name ?? "未关联"} → ${found.name}`);
  }

  // 校验分值/备注/日期变更
  if (point !== undefined && point !== log.point) {
    changes.push(`分值：${log.point} → ${point}`);
  }
  if (note !== undefined && note !== log.note) {
    changes.push(`备注：${log.note ?? "（无）"} → ${note}`);
  }
  if (logDate !== undefined && logDate !== null) {
    const ld = new Date(`${logDate}T00:00:00`);
    if (isNaN(ld.getTime())) throw new PointLogChangeError("发生日期格式非法", 400);
    // 本地日期口径：与前端 fmtDate / 入库的本地零点一致，避免 toISOString 在东八区少一天
    const oldLd = log.logDate ? localDay(log.logDate) : "（无）";
    if (oldLd !== logDate) changes.push(`发生日期：${oldLd} → ${logDate}`);
  }

  const isRestore = active && !log.active; // 归档 → 激活
  const isCorrection = active && log.active && hasCorrection; // 激活 → 激活，字段更正
  const eventType: PointLogEventType = isCorrection ? "correct" : active ? "restore" : "archive";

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
      where: { id: logId },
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
      ? restoreReason
        ? changes.length
          ? `修正：${restoreReason}；更正：${changes.join("；")}`
          : `修正：${restoreReason}`
        : changes.length
          ? changes.join("；")
          : "修正流水"
      : active
        ? changes.length
          ? `${restoreReason}；更正：${changes.join("；")}`
          : restoreReason
        : archiveReason!;
    await tx.pointLogEvent.create({
      data: {
        orgId: log.orgId,
        logId,
        type: eventType,
        content: eventContent,
        operatorUserId: user.id,
        operatorMemberId,
        operatorName: user.name,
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
        where: { id: logId },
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

  if (!input.skipAudit) {
    await recordAudit({
      ...userOperator(user),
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
  }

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
    operatorName: user.name,
  }).catch(() => {});

  return { ...result, eventType, skipped: false };
}
