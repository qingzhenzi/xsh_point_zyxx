import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { createSchedulesWithEvents, issueTemplatePoints, resolveTaskTargets } from "./schedule";
import { recordAudit, SYSTEM_OPERATOR } from "./audit";
import { executeBackup } from "./backup";
import { dispatchReportDigest } from "./report";
import { deleteStoredFile } from "./storage";
import { addWallDays, daysInMonthWall, wallDayOfWeek, zonedParts, zonedWallTimeToUtc } from "./tz";
import { getTaskTimezone } from "./settings";
import { touchSchedulerBeat, maybeRunDailyReconciliation, alertTaskFailureIfNeeded } from "./watchdog";
import { startLoadMonitor } from "./loadmon";

/** 调度循环间隔（毫秒）：每 30s 巡检一次到期任务 */
const TICK_INTERVAL = 30_000;
/** 单轮最多处理的到期任务数（防止重启后积压一次性占满） */
const BATCH_LIMIT = 20;

export interface TaskTriggerConfig {
  triggerType: string;
  runTime?: string | null;
  weekday?: number | null;
  dayOfMonth?: number | null;
  month?: number | null;
  onceAt?: Date | null;
}

function parseHM(hm?: string | null): { h: number; m: number } | null {
  if (!hm || !/^\d{1,2}:\d{2}$/.test(hm)) return null;
  const [h, m] = hm.split(":").map(Number);
  if (h > 23 || m > 59) return null;
  return { h, m };
}

function at(hm: { h: number; m: number }, y: number, m: number, d: number): Date {
  return new Date(y, m - 1, d, hm.h, hm.m, 0, 0);
}

/**
 * 计算任务在 from 之后（不含 from 时刻本身，容差 1s）的下一次触发时间。
 * monthly/yearly 的日期超出当月天数时取当月最后一天。
 *
 * 时区语义：传入 tz（系统设置的任务时区）时，配置的执行时间按该时区的「墙上时间」解释
 * （如 Asia/Shanghai 的 00:00 = 北京时间零点，对应用户时区的 0 点）；
 * 不传或为空 = 跟随服务器系统时区（历史行为，保持向后兼容）。
 */
export function computeNextRun(task: TaskTriggerConfig, from: Date, tz?: string | null): Date | null {
  const tolerance = from.getTime() - 1000;
  // 条件任务（member_created）：由“新成员加入”事件触发，不走时间调度
  if (task.triggerType === "member_created") return null;
  if (task.triggerType === "once") {
    return task.onceAt && task.onceAt.getTime() > tolerance ? task.onceAt : null;
  }
  const hm = parseHM(task.runTime);
  if (!hm) return null;

  // 起始「墙上日历」字段：tz 模式取时区下的墙上时间；本地模式取服务器本地字段
  const base = tz
    ? zonedParts(from, tz)
    : { y: from.getFullYear(), mo: from.getMonth() + 1, d: from.getDate() };
  // 墙上日期 → 具体时刻：tz 模式转 UTC；本地模式直接本地构造
  const mk = (y: number, mo: number, d: number): Date =>
    tz ? zonedWallTimeToUtc(tz, y, mo, d, hm.h, hm.m) : at(hm, y, mo, d);

  if (task.triggerType === "daily") {
    let candidate = mk(base.y, base.mo, base.d);
    if (candidate.getTime() <= tolerance) {
      const n = addWallDays(base.y, base.mo, base.d, 1);
      candidate = mk(n.y, n.mo, n.d);
    }
    return candidate;
  }

  if (task.triggerType === "weekly") {
    const weekday = task.weekday;
    if (weekday == null || weekday < 0 || weekday > 6) return null;
    for (let i = 0; i <= 7; i++) {
      const w = addWallDays(base.y, base.mo, base.d, i);
      if (wallDayOfWeek(w.y, w.mo, w.d) !== weekday) continue;
      const candidate = mk(w.y, w.mo, w.d);
      if (candidate.getTime() > tolerance) return candidate;
    }
    return null;
  }

  if (task.triggerType === "monthly" || task.triggerType === "yearly") {
    const day = task.dayOfMonth;
    if (day == null || day < 1 || day > 31) return null;
    let y = base.y;
    let m = base.mo;
    for (let i = 0; i < 13; i++) {
      if (task.triggerType === "yearly") {
        if (task.month == null || task.month < 1 || task.month > 12) return null;
        if (m !== task.month) {
          m++;
          if (m > 12) { m = 1; y++; }
          continue;
        }
      }
      const d = Math.min(day, daysInMonthWall(y, m));
      const candidate = mk(y, m, d);
      if (candidate.getTime() > tolerance) return candidate;
      m++;
      if (m > 12) { m = 1; y++; }
      if (task.triggerType === "monthly" && i >= 1) break;
    }
    return null;
  }
  return null;
}

/** 执行一个任务（不写记录），返回结果与明细 */
async function executeTask(
  task: {
    id: string; orgId: string | null; name: string; triggerType?: string | null; actionType: string; targetType: string;
    targetUserId?: string | null; targetGroupId?: string | null;
    title?: string | null; content?: string | null; timeSlotId?: string | null;
    /** 任务多时段（子表，创建日程时展开） */
    slotIds?: string[];
    /** 任务多目标池（子表行，kind: member|group + 逐目标模板覆盖） */
    targets?: unknown;
    workTemplateId?: string | null; pointTemplateId?: string | null; failPointTemplateId?: string | null;
    /** actionType=point：实际发放分值（空 = 模板默认分） */
    point?: number | null;
    expireHours?: number | null;
    /** actionType=schedule：触发生成的日程统一写入的代打卡授权 */
    proxyMemberIds?: string[] | null;
    // ---- 邮件备份（actionType=backup）----
    backupScope?: string | null; backupFormat?: string | null; backupOrgId?: string | null;
    backupDataset?: string | null; backupTargetScope?: string | null;
  },
  scheduledAt: Date,
  /** 手动执行时传入触发用户；定时调度传空 → 流水操作人记为“系统” */
  operator?: { id?: string | null; name?: string | null } | null,
  /** 条件任务直传目标成员（如 member_created：新加入的成员），跳过目标解析 */
  forceMemberIds?: string[]
): Promise<{ result: "success" | "error"; detail: Record<string, unknown> }> {
  try {
    // 备份任务：无成员目标，直接生成导出并入队收件邮箱
    if (task.actionType === "backup") {
      return await executeBackup(
        {
          id: task.id,
          orgId: task.orgId,
          name: task.name,
          backupScope: task.backupScope ?? null,
          backupFormat: task.backupFormat ?? null,
          backupOrgId: task.backupOrgId ?? null,
          backupDataset: task.backupDataset ?? null,
          backupTargetScope: task.backupTargetScope ?? null,
        },
        operator ?? null
      );
    }

    // 条件任务直传目标；否则多目标池（成员+动态组混合）→ 成员列表 + 逐成员模板覆盖；空则回落旧单目标字段
    // （系统级任务仅支持 backup，已在上方拦截；日程/积分动作必有 orgId）
    if (!task.orgId) return { result: "error", detail: { error: "系统级任务仅支持「邮件备份」动作" } };
    const orgId = task.orgId;
    const { orgMemberIds, overrides } = forceMemberIds?.length
      ? { orgMemberIds: [...new Set(forceMemberIds)], overrides: {} }
      : await resolveTaskTargets(orgId, {
          targetType: task.targetType,
          targetUserId: task.targetUserId,
          targetGroupId: task.targetGroupId,
          targets: task.targets as Parameters<typeof resolveTaskTargets>[1]["targets"],
        });
    if (!orgMemberIds.length) return { result: "error", detail: { error: "目标成员为空（成员/组不存在或均已归档）" } };

    if (task.actionType === "schedule") {
      if (!task.title) return { result: "error", detail: { error: "任务缺少日程标题" } };
      const expireTime =
        task.expireHours != null ? new Date(scheduledAt.getTime() + task.expireHours * 3_600_000) : null;
      const ids = await prisma.$transaction(async (tx) => {
        const created = await createSchedulesWithEvents(tx, {
          orgId,
          orgMemberIds,
          content: {
            title: task.title!,
            content: task.content,
            timeSlotIds: task.slotIds?.length ? task.slotIds : task.timeSlotId ? [task.timeSlotId] : [],
            workTemplateId: task.workTemplateId,
            pointTemplateId: task.pointTemplateId,
            failPointTemplateId: task.failPointTemplateId,
            expireTime,
          },
          memberOverrides: overrides,
          eventType: "task",
          operatorName: "系统",
        });
        // 代打卡授权：任务配置的授权成员 → 本次生成的每条日程（失效成员静默跳过，与创建日程接口一致）
        if (task.proxyMemberIds?.length) {
          const proxies = await tx.orgMember.findMany({
            where: { id: { in: task.proxyMemberIds }, orgId, active: true },
            select: { id: true },
          });
          if (proxies.length) {
            await tx.scheduleProxySubmitter.createMany({
              data: created.flatMap((scheduleId) => proxies.map((p) => ({ orgId, scheduleId, orgMemberId: p.id }))),
            });
          }
        }
        return created;
      });
      return { result: "success", detail: { action: "schedule", created: ids.length } };
    }

    // actionType === "point"：逐人发放（单人失败不影响其他人，失败明细写入记录）
    if (!task.pointTemplateId && !Object.values(overrides).some((o) => o.pointTemplateId)) {
      return { result: "error", detail: { error: "任务缺少积分模板" } };
    }
    let issued = 0;
    const errors: string[] = [];
    for (const orgMemberId of orgMemberIds) {
      const tplId = overrides[orgMemberId]?.pointTemplateId || task.pointTemplateId!;
      if (!tplId) {
        errors.push("该成员未配置积分模板（全局未配置且无覆盖）");
        continue;
      }
      try {
        await prisma.$transaction(
          (tx) =>
            issueTemplatePoints(tx, {
              orgId,
              orgMemberId,
              templateId: tplId,
              // 实际分覆盖：任务级 point（空 = 模板默认分）；与所选模板范围不符时该成员发放失败并记入明细
              amountOverride: task.point ?? null,
              note: `${task.triggerType === "member_created" ? "条件任务" : "定时任务"}：${task.name}`,
              operator: operator ?? { id: null, name: "系统" },
              notify: true,
            }),
          // 同成员高并发时在余额锁上排队，放宽默认 5s 事务超时
          { timeout: 30_000, maxWait: 10_000 }
        );
        issued++;
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e));
      }
    }
    const detail: Record<string, unknown> = { action: "point", total: orgMemberIds.length, issued };
    if (errors.length) detail.errors = errors;
    return { result: issued === orgMemberIds.length ? "success" : "error", detail };
  } catch (e) {
    return { result: "error", detail: { error: e instanceof Error ? e.message : String(e) } };
  }
}

/**
 * 巡检到期任务并执行（补跑 + 正常触发共用）。
 * 原子认领：仅当 nextRunAt 未被其他实例修改时推进，避免并发重复执行。
 * 错过的触发补跑一次（不逐日回填），下一次触发时间从当前时间滚动计算。
 */
export async function runDueTasks(limit = BATCH_LIMIT): Promise<number> {
  const now = new Date();
  const due = await prisma.scheduledTask.findMany({
    where: { active: true, nextRunAt: { not: null, lte: now } },
    orderBy: { nextRunAt: "asc" },
    take: limit,
    include: { slots: { select: { timeSlotId: true } }, targets: true },
  });
  if (due.length) console.log(`[scheduler] 到期任务 ${due.length} 个`);
  let ran = 0;
  const taskTz = await getTaskTimezone();
  for (const task of due) {
    const scheduledAt = task.nextRunAt as Date;
    const next = computeNextRun(task, new Date(Math.max(now.getTime(), scheduledAt.getTime() + 1000)), taskTz);
    const claimed = await prisma.scheduledTask.updateMany({
      where: { id: task.id, nextRunAt: scheduledAt },
      data: { nextRunAt: next },
    });
    if (!claimed.count) continue; // 已被其他实例认领
    ran++;
    const { result, detail } = await executeTask({ ...task, slotIds: task.slots.map((s) => s.timeSlotId) }, scheduledAt);
    const run = await prisma.scheduledTaskRun.create({
      data: {
        orgId: task.orgId,
        taskId: task.id,
        scheduledAt,
        executedAt: new Date(),
        result,
        detail: detail as Prisma.InputJsonValue,
      },
    });
    // 系统自动触发的审计（操作人 = 系统，与手动执行区分）
    await recordAudit({
      ...SYSTEM_OPERATOR,
      orgId: task.orgId,
      scope: "task",
      action: "system-run",
      targetType: "定时任务",
      targetId: task.id,
      targetLabel: task.name,
      detail: { ...(detail as Record<string, unknown>), runId: run.id, result, scheduledAt: scheduledAt.toISOString() },
    });
    // 失败告警（看门狗）：连续失败才通知，内部自带节流；绝不阻塞后续任务
    await alertTaskFailureIfNeeded({ id: task.id, orgId: task.orgId, name: task.name }, detail as Record<string, unknown>, result).catch((e) =>
      console.error("[watchdog] 失败告警检查异常:", e)
    );
  }
  return ran;
}

/** 手动立即执行一次（管理端测试/重试用），执行后滚动下一次触发时间 */
export async function runTaskNow(taskId: string, operator?: { id?: string | null; name?: string | null } | null) {
  const task = await prisma.scheduledTask.findUnique({
    where: { id: taskId },
    include: { slots: { select: { timeSlotId: true } }, targets: true },
  });
  if (!task) throw new Error("任务不存在");
  if (task.triggerType === "member_created") throw new Error("条件任务由新成员加入事件自动触发，无固定目标，不可手动执行");
  const now = new Date();
  const { result, detail } = await executeTask({ ...task, slotIds: task.slots.map((s) => s.timeSlotId) }, now, operator);
  const next = computeNextRun(task, new Date(now.getTime() + 1000), await getTaskTimezone());
  const [run] = await prisma.$transaction([
    prisma.scheduledTaskRun.create({
      data: {
        orgId: task.orgId,
        taskId: task.id,
        scheduledAt: now,
        executedAt: now,
        result,
        detail: detail as Prisma.InputJsonValue,
      },
    }),
    prisma.scheduledTask.update({ where: { id: task.id }, data: { nextRunAt: next } }),
  ]);
  return { run, nextRunAt: next };
}

/**
 * 条件任务触发：新成员加入时执行该组织内所有启用的 member_created 任务。
 * 目标 = 本次新加入的成员；每个任务各写一条执行记录（scheduledAt = 实际触发时间）。
 * 返回执行的任务数；单任务失败不影响其他任务，也不影响成员创建本身。
 */
export async function runMemberCreatedTasks(
  orgId: string,
  member: { id: string; name: string }
): Promise<number> {
  const tasks = await prisma.scheduledTask.findMany({
    where: { orgId, active: true, triggerType: "member_created" },
    include: { slots: { select: { timeSlotId: true } }, targets: true },
  });
  if (!tasks.length) return 0;
  const now = new Date();
  let ran = 0;
  for (const task of tasks) {
    ran++;
    const { result, detail } = await executeTask(
      { ...task, slotIds: task.slots.map((s) => s.timeSlotId) },
      now,
      null,
      [member.id]
    );
    await prisma.scheduledTaskRun.create({
      data: {
        orgId,
        taskId: task.id,
        scheduledAt: now,
        executedAt: new Date(),
        result,
        detail: { ...detail, trigger: "member_created", memberName: member.name } as Prisma.InputJsonValue,
      },
    });
    await recordAudit({
      ...SYSTEM_OPERATOR,
      orgId,
      scope: "task",
      action: "system-run",
      targetType: "定时任务",
      targetId: task.id,
      targetLabel: task.name,
      detail: { trigger: "member_created", memberName: member.name, result },
    });
  }
  return ran;
}

/** 启动进程内调度循环（instrumentation 调用；构建期/重复注册时跳过） */
export function startScheduler() {
  const g = globalThis as { __scheduleSchedulerStarted?: boolean };
  if (g.__scheduleSchedulerStarted) return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  g.__scheduleSchedulerStarted = true;
  startLoadMonitor();
  console.log("[scheduler] 日程定时任务调度器已启动（每 30s 巡检）");
  // 启动 2s 后先补跑一轮错过的触发，并立即建立心跳 / 尝试当日对账
  setTimeout(() => {
    runDueTasks().catch((e) => console.error("[scheduler] 启动补跑失败:", e));
    dispatchMailQueue().catch((e) => console.error("[mail-queue] 启动投递失败:", e));
    touchSchedulerBeat().catch((e) => console.error("[watchdog] 心跳失败:", e));
    maybeRunDailyReconciliation().catch((e) => console.error("[watchdog] 每日对账失败:", e));
  }, 2_000);
  const timer = setInterval(() => {
    runDueTasks()
      .then(() =>
        // 看门狗：心跳 + 每日对账（失败不影响巡检主流程）
        touchSchedulerBeat().catch((e) => console.error("[watchdog] 心跳失败:", e))
      )
      .then(() => maybeRunDailyReconciliation().catch((e) => console.error("[watchdog] 每日对账失败:", e)))
      .catch((e) => console.error("[scheduler] 巡检失败:", e));
  }, TICK_INTERVAL);
  if (typeof timer.unref === "function") timer.unref();

  // 邮件队列：独立间隔（系统设置 notify_interval_sec，默认 60s），改动后下一轮生效
  const mailTimer = setInterval(() => {
    dispatchMailQueue().catch((e) => console.error("[mail-queue] 投递失败:", e));
    dispatchReportDigest().catch((e) => console.error("[report] 摘要报告失败:", e));
  }, MAIL_TICK_INTERVAL);
  if (typeof mailTimer.unref === "function") mailTimer.unref();

  // 暂存附件清理：每小时删除 24h 未被引用的独立上传附件（含落盘文件）
  cleanupStaleStaging().catch((e) => console.error("[staging] 启动清理失败:", e));
  const stagingTimer = setInterval(() => {
    cleanupStaleStaging().catch((e) => console.error("[staging] 清理失败:", e));
  }, 60 * 60_000);
  if (typeof stagingTimer.unref === "function") stagingTimer.unref();
}

/** 清理超过 24h 未被引用的暂存附件 */
async function cleanupStaleStaging() {
  const cutoff = new Date(Date.now() - 24 * 60 * 60_000);
  const stale = await prisma.attachmentStaging.findMany({ where: { createdAt: { lt: cutoff } }, take: 200 });
  if (!stale.length) return;
  await Promise.allSettled(stale.map((s) => deleteStoredFile(s.storageKey)));
  await prisma.attachmentStaging.deleteMany({ where: { id: { in: stale.map((s) => s.id) } } });
  console.log(`[staging] 已清理 ${stale.length} 个过期暂存附件`);
}

/** 邮件队列扫描间隔（毫秒）：固定 30s 巡检，但每轮投递前检查 notify_interval_sec 节流 */
const MAIL_TICK_INTERVAL = 30_000;
let lastMailDispatchAt = 0;

/**
 * 邮件队列投递一轮：
 * 1) 回收卡死的 sending（>10min）→ pending；2) 节流检查（notify_interval_sec）；
 * 3) 取到期 pending 批量发送（dev 模式打印并标记成功）；4) 失败重试退避 / 超限入死信；
 * 5) 清理过期已发送记录。
 * force=true 时忽略节流（管理端手动触发）。
 */
export async function dispatchMailQueue(force = false): Promise<{ sent: number; failed: number; dead: number }> {
  const { prisma } = await import("@/lib/prisma");
  const { sendMail } = await import("@/lib/mail");
  const { getNotifyConfig } = await import("@/lib/notify");

  const cfg = await getNotifyConfig();
  const now = Date.now();
  if (!force && now - lastMailDispatchAt < cfg.intervalSec * 1000) return { sent: 0, failed: 0, dead: 0 };
  lastMailDispatchAt = now;

  // 回收卡死任务：sending 超过 10 分钟视为进程中断
  await prisma.mailJob.updateMany({
    where: { status: "sending", nextAttemptAt: { lt: new Date(now - 10 * 60 * 1000) } },
    data: { status: "pending" },
  });

  const stats = { sent: 0, failed: 0, dead: 0 };
  if (!cfg.enabled) return stats;

  // force = 管理端手动投递：忽略单封到期时间，把所有待发邮件立即清出
  const jobs = await prisma.mailJob.findMany({
    where: force ? { status: "pending" } : { status: "pending", nextAttemptAt: { lte: new Date() } },
    orderBy: { createdAt: "asc" },
    take: force ? 500 : cfg.batchSize,
  });

  // 先全部抢占（pending → sending），再并发出站（多封同时发，不再逐封串行）
  const claimedJobs: typeof jobs = [];
  for (const job of jobs) {
    const claimed = await prisma.mailJob.updateMany({
      where: { id: job.id, status: "pending" },
      data: { status: "sending" },
    });
    if (claimed.count) claimedJobs.push(job);
  }

  /** 单封投递（成功/重试/死信） */
  const deliverOne = async (job: (typeof claimedJobs)[number]) => {
    try {
      const r = await sendMail(
        job.to,
        job.subject,
        job.text,
        job.html ?? undefined,
        job.attachmentB64 && job.attachmentName ? [{ filename: job.attachmentName, base64: job.attachmentB64 }] : undefined
      );
      await prisma.mailJob.update({
        where: { id: job.id },
        data: {
          status: "sent",
          sentAt: new Date(),
          attempts: { increment: 1 },
          lastError: r.dev ? "dev 模式（未配置 SMTP，内容已打印到服务端日志）" : null,
        },
      });
      stats.sent++;
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 300) : String(err);
      const attempts = job.attempts + 1;
      if (attempts >= cfg.retryMax + 1) {
        await prisma.mailJob.update({
          where: { id: job.id },
          data: { status: "dead", attempts, lastError: msg },
        });
        stats.dead++;
      } else {
        const delay = cfg.backoffSec * Math.pow(2, attempts - 1) * 1000;
        await prisma.mailJob.update({
          where: { id: job.id },
          data: { status: "failed", attempts, lastError: msg, nextAttemptAt: new Date(Date.now() + delay) },
        });
        stats.failed++;
      }
    }
  };

  // 并发 4 封同时出站（SMTP 服务商普遍限制并发连接数，4 为安全值）
  const CONCURRENCY = 4;
  for (let i = 0; i < claimedJobs.length; i += CONCURRENCY) {
    await Promise.all(claimedJobs.slice(i, i + CONCURRENCY).map((job) => deliverOne(job)));
  }

  // 清理过期已发送记录
  if (stats.sent > 0) {
    await prisma.mailJob.deleteMany({
      where: { status: "sent", sentAt: { lt: new Date(Date.now() - cfg.sentKeepDays * 86400 * 1000) } },
    });
  }
  if (stats.sent || stats.failed || stats.dead) {
    console.log(`[mail-queue] 本轮：发送 ${stats.sent}，重试 ${stats.failed}，死信 ${stats.dead}`);
  }
  return stats;
}
