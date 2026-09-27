/**
 * 看门狗（watchdog）：系统异常的自动识别与主动告警。
 *
 * 三个职责，全部由调度循环驱动（不依赖外部进程）：
 * 1. 心跳（beat）：每次巡检更新 scheduler_beat_at，管理端展示「调度器运行中/停摆」；
 * 2. 每日对账（reconcile）：按任务时区每天跑一次，核对全部组织「积分余额 ≡ SUM(active 流水)」，
 *    发现偏差发邮件（alert 类别订阅者）+ 落审计。只告警不自动修复——偏差原因需要人判断
 *    （历史 bug / 人工改库），确认后用 积分流水 → 重算余额（point/recalc）修复；
 * 3. 任务连续失败告警（alert）：定时任务连续 3 次执行失败时通知，24h 节流防轰炸。
 *    备份产物校验失败（backup.ts）同样返回 result=error，自然复用本告警链路。
 */

import { prisma } from "./prisma";
import { recordAudit, SYSTEM_OPERATOR } from "./audit";
import { resolveAlertTargets, enqueueToTargets } from "./mailtarget";
import { zonedParts } from "./tz";
import { getTaskTimezone, getSetting } from "./settings";

/** 心跳 / 巡检标记的 Config 键 */
const KEY_BEAT = "scheduler_beat_at";
const KEY_RECONCILE_LAST = "reconcile_last_date";

/** 连续失败告警：阈值与节流窗口 */
const ALERT_CONSECUTIVE = 3;
const ALERT_THROTTLE_MS = 24 * 3600 * 1000;

/** 心跳过期判定：超过该时长无心跳视为停摆（巡检 30s 一次，容忍 15 分钟） */
export const SCHEDULER_STALE_MS = 15 * 60 * 1000;

async function getConfigValue(key: string): Promise<string | null> {
  const row = await prisma.config.findUnique({ where: { key }, select: { value: true } });
  return row?.value ?? null;
}

async function setConfigValue(key: string, value: string): Promise<void> {
  await prisma.config.upsert({ where: { key }, create: { key, value }, update: { value } });
}

/**
 * 原子争抢占位（多实例安全）：把 key 的值改为 value，仅当当前值 ≠ value 时生效。
 * 基于 key 唯一约束 + INSERT ON CONFLICT DO UPDATE WHERE，多实例同时争抢只有一个返回 true。
 * 用途：每日对账/告警节流的「只跑一次」标记——替代 check-then-set 的竞态窗口。
 */
export async function claimConfigValue(key: string, value: string): Promise<boolean> {
  // 注：id/created_at/updated_at 的默认值是 Prisma 应用层生成的，数据库列无 DEFAULT，SQL 需显式提供
  const rows = await prisma.$executeRaw`
    INSERT INTO "config" ("id", "key", "value", "created_at", "updated_at")
    VALUES (${"sys_" + Math.random().toString(36).slice(2) + Date.now().toString(36)}, ${key}, ${value}, now(), now())
    ON CONFLICT ("key") DO UPDATE SET "value" = ${value}, "updated_at" = now()
    WHERE "config"."value" <> ${value}`;
  return rows > 0;
}

/* ============================== 心跳 ============================== */

/** 每次调度巡检调用：更新心跳（任一存活实例写同一键，多实例部署天然正确） */
export async function touchSchedulerBeat(): Promise<void> {
  await setConfigValue(KEY_BEAT, new Date().toISOString());
}

/** 调度器健康状态：最后心跳时刻 + 是否停摆 */
export async function getSchedulerHealth(): Promise<{ beatAt: string | null; stale: boolean; staleMs: number }> {
  const beatAt = await getConfigValue(KEY_BEAT);
  const age = beatAt ? Date.now() - new Date(beatAt).getTime() : null;
  return {
    beatAt,
    stale: age == null || age > SCHEDULER_STALE_MS,
    staleMs: SCHEDULER_STALE_MS,
  };
}

/* ============================== 每日对账 ============================== */

export interface ReconcileDrift {
  orgMemberId: string;
  orgId: string | null;
  memberName: string;
  orgName: string;
  balance: number;
  sum: number;
  diff: number;
}

export interface ReconcileSummary {
  checkedMembers: number;
  drifts: ReconcileDrift[];
}

/**
 * 对账全部组织：Point.point 与 SUM(active PointLog.point) 逐成员比对。
 * 两条聚合查询 + 内存比对，中小规模（万级成员）开销可忽略。
 */
export async function runReconciliation(): Promise<ReconcileSummary> {
  const members = await prisma.orgMember.findMany({
    select: {
      id: true,
      name: true,
      orgId: true,
      point: { select: { point: true } },
      org: { select: { name: true } },
    },
  });
  const sums = await prisma.pointLog.groupBy({
    by: ["orgMemberId"],
    where: { active: true },
    _sum: { point: true },
  });
  const sumMap = new Map(sums.map((s) => [s.orgMemberId, s._sum.point ?? 0]));

  const drifts: ReconcileDrift[] = [];
  for (const m of members) {
    const sum = sumMap.get(m.id) ?? 0;
    const balance = m.point?.point ?? 0;
    if (balance !== sum) {
      drifts.push({
        orgMemberId: m.id,
        orgId: m.orgId,
        memberName: m.name,
        orgName: m.org?.name ?? "未知组织",
        balance,
        sum,
        diff: balance - sum,
      });
    }
  }
  return { checkedMembers: members.length, drifts };
}

/**
 * 每日对账触发器（tick 内调用）：按任务时区，当天 03:00 后首次巡检执行一次。
 * 上一轮对账日期用「任务时区的墙上日期」记录；无任务时区时退回服务器时区。
 * 返回本次是否执行了对账（供测试与日志）。
 */
export async function maybeRunDailyReconciliation(now = new Date()): Promise<boolean> {
  // 总开关（默认开启）：关闭后既不执行也不占位，当天可随时重新打开
  if ((await getSetting("reconcile_enabled")) === "0") return false;
  const tz = await getTaskTimezone();
  const p = zonedParts(now, tz ?? "UTC");
  const today = `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
  // 任务时区 03:00 之后才跑（避开 0 点任务高峰）；无时区时按 UTC 墙钟
  if (tz && p.hh < 3) return false;

  const last = await getConfigValue(KEY_RECONCILE_LAST);
  if (last === today) return false;
  // 原子争抢（多实例安全）：同一天多实例同时到达只有一个能占位成功，其余直接跳过；
  // 占位后执行失败的实例当天不再重试，标记留到次日由下一次争抢重开（失败次日重试语义不变）
  if (!(await claimConfigValue(KEY_RECONCILE_LAST, today))) return false;

  const { checkedMembers, drifts } = await runReconciliation();

  // 偏差落审计（系统操作人）——无论是否发出邮件，对账事实必须留痕
  await recordAudit({
    ...SYSTEM_OPERATOR,
    scope: "task",
    action: "reconcile",
    targetType: "积分对账",
    targetId: today,
    detail: {
      date: today,
      checkedMembers,
      driftCount: drifts.length,
      drifts: drifts.slice(0, 20).map((d) => ({
        member: d.memberName,
        org: d.orgName,
        balance: d.balance,
        sum: d.sum,
        diff: d.diff,
      })),
    },
  });

  if (drifts.length) {
    console.error(`[watchdog] 积分对账发现 ${drifts.length} 处余额与流水不一致`);
    await sendAlertMail(
      `【异常告警】积分余额与流水不一致（${drifts.length} 人）`,
      reconcileMailText(today, checkedMembers, drifts),
      null,
      { date: today, checkedMembers, driftCount: drifts.length }
    );
  } else {
    console.log(`[watchdog] 每日对账完成（${today}）：${checkedMembers} 名成员全部一致`);
  }
  return true;
}

function reconcileMailText(date: string, checked: number, drifts: ReconcileDrift[]): string {
  const lines = drifts
    .slice(0, 30)
    .map((d) => `- ${d.orgName} / ${d.memberName}：余额 ${d.balance}，流水合计 ${d.sum}，差 ${d.diff > 0 ? "+" : ""}${d.diff}`);
  return (
    `每日对账（${date}）发现 ${drifts.length} 名成员的积分余额与流水合计不一致：\n\n` +
    lines.join("\n") +
    (drifts.length > 30 ? `\n……（其余 ${drifts.length - 30} 条见系统审计日志）` : "") +
    `\n\n核对成员总数：${checked}\n` +
    `处理方式：确认偏差原因后，在 组织管理 → 积分流水 → 重算余额 中按流水修复。\n` +
    `此邮件由系统看门狗自动发送。`
  );
}

/* ============================== 任务失败告警 ============================== */

/**
 * 定时任务执行失败后的告警检查（runDueTasks / runTaskNow 落 run 记录后调用）。
 * 最近 3 次执行全部失败才告警（偶发一次不打扰），同任务 24h 只发一次。
 */
export async function alertTaskFailureIfNeeded(task: {
  id: string;
  orgId: string | null;
  name: string;
}, runDetail: Record<string, unknown>, result: "success" | "error"): Promise<void> {
  if (result !== "error") {
    // 成功即清节流标记：下次再坏时能立即告警
    await prisma.config.deleteMany({ where: { key: `alert_task_${task.id}` } });
    return;
  }

  const recent = await prisma.scheduledTaskRun.findMany({
    where: { taskId: task.id },
    orderBy: { executedAt: "desc" },
    take: ALERT_CONSECUTIVE,
    select: { result: true },
  });
  if (recent.length < ALERT_CONSECUTIVE || recent.some((r) => r.result !== "error")) return;

  const throttleKey = `alert_task_${task.id}`;
  const lastAlert = await getConfigValue(throttleKey);
  if (lastAlert && Date.now() - new Date(lastAlert).getTime() < ALERT_THROTTLE_MS) return;
  // 原子争抢（多实例安全）：同任务多实例同时失败也只有一个能发告警
  if (!(await claimConfigValue(throttleKey, new Date().toISOString()))) return;

  const error = typeof runDetail.error === "string" ? runDetail.error : "未知错误（详见执行记录）";
  const orgName = task.orgId
    ? (await prisma.org.findUnique({ where: { id: task.orgId }, select: { name: true } }))?.name ?? "未知组织"
    : null;
  const scopeText = orgName ? `组织「${orgName}」` : "系统级";

  console.error(`[watchdog] 定时任务连续 ${ALERT_CONSECUTIVE} 次失败：${task.name}`);
  await recordAudit({
    ...SYSTEM_OPERATOR,
    orgId: task.orgId,
    scope: "task",
    action: "alert",
    targetType: "定时任务",
    targetId: task.id,
    targetLabel: task.name,
    detail: { consecutiveFailures: ALERT_CONSECUTIVE, error },
  });
  await sendAlertMail(
    `【异常告警】定时任务「${task.name}」连续 ${ALERT_CONSECUTIVE} 次执行失败`,
    taskFailureMailText(task.name, scopeText, error),
    task.orgId,
    { taskId: task.id, consecutiveFailures: ALERT_CONSECUTIVE, error }
  );
}

function taskFailureMailText(name: string, scopeText: string, error: string): string {
  return (
    `定时任务「${name}」（${scopeText}）最近 ${ALERT_CONSECUTIVE} 次执行均失败：\n\n` +
    `错误信息：${error}\n\n` +
    `请前往管理后台查看该任务的执行记录（runs），修复后可在任务列表手动「立即执行」验证。\n` +
    `若为备份任务，失败期间不会产生备份邮件，请尽快处理。\n` +
    `本告警对同一任务 24 小时内只发送一次；任务执行成功后自动复位。\n` +
    `此邮件由系统看门狗自动发送。`
  );
}

/* ============================== 告警投递 ============================== */

/**
 * 告警邮件统一出口：入队到订阅了 alert 类别的收件目标（系统级 + 组织级）。
 * 没有任何订阅者时兜底发超管邮箱（超管必然要看到系统级异常）；仍无人可发则只落审计 + 控制台。
 */
export async function sendAlertMail(
  subject: string,
  text: string,
  orgId: string | null,
  auditDetail: Record<string, unknown>
): Promise<void> {
  try {
    const targets = await resolveAlertTargets(orgId);
    if (targets.length) {
      const queued = await enqueueToTargets(targets, { subject, text, kind: "alert", orgId });
      if (queued) return;
    }
    // 兜底：超管邮箱
    const supers = await prisma.user.findMany({
      where: { prems: "superadmin", active: true, email: { not: "" } },
      select: { email: true },
    });
    const fallback = [...new Set(supers.map((s) => s.email!.trim()).filter(Boolean))];
    if (!fallback.length) {
      console.error(`[watchdog] 告警无法投递（无 alert 订阅者且无超管邮箱）：${subject}`);
      return;
    }
    const { getNotifyConfig } = await import("./notify");
    const cfg = await getNotifyConfig();
    for (const email of fallback) {
      await prisma.mailJob.create({
        data: { to: email, subject, text, kind: "alert", orgId: orgId ?? null, nextAttemptAt: new Date(Date.now() + Math.min(cfg.intervalSec, 15) * 1000) },
      });
    }
    await recordAudit({
      ...SYSTEM_OPERATOR,
      orgId,
      scope: "task",
      action: "alert",
      targetType: "告警投递兜底",
      targetId: subject,
      detail: { ...auditDetail, fallbackTo: "superadmin", queued: fallback.length },
    });
  } catch (e) {
    // 告警投递自身失败绝不能影响主流程；只记控制台与审计
    console.error("[watchdog] 告警邮件投递失败:", e);
    await recordAudit({
      ...SYSTEM_OPERATOR,
      orgId,
      scope: "task",
      action: "alert",
      targetType: "告警投递失败",
      targetId: subject,
      detail: { ...auditDetail, error: e instanceof Error ? e.message : String(e) },
    }).catch(() => {});
  }
}
