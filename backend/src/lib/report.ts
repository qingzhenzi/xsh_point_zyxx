import { prisma } from "@/lib/prisma";
import { getSettingsMap } from "@/lib/settings";
import { resolveReportTargets, enqueueToTargets, categoryMatch, type MailTargetRow } from "@/lib/mailtarget";

/**
 * 变动报告邮件：
 * - 实时逐条（realtime）：审计日志写入后即刻入队单条变动邮件（旁路，不阻断主流程）；
 * - 定期摘要（digest）：调度器按 report_digest_interval_min 汇总新增审计行成报告邮件；
 * - 收件人 = MailTarget 中订阅 report 类别的目标（系统级全收，组织级只收本组织）。
 */

const SCOPE_LABELS: Record<string, string> = {
  org: "组织", orgMember: "组织成员", orgUser: "组织用户", point: "积分发放", pointLog: "积分流水",
  pointTemplate: "积分模板", pointAttachment: "流水附件", work: "工作模板", timeSlot: "时段",
  group: "分组", groupMember: "组成员", schedule: "日程", scheduleRequest: "日程申请",
  task: "定时任务", alert: "公告", user: "系统用户",
  system: "系统", systemCfg: "系统配置", auth: "认证", audit: "审计",
};

const ACTION_LABELS: Record<string, string> = {
  create: "创建", update: "修改", delete: "删除", archive: "归档", restore: "恢复",
  exec: "执行", review: "审核", submit: "提交", run: "手动执行", "system-run": "系统执行",
  login: "登录", "password-reset": "密码重置", export: "导出",
};

function labelOf(m: Record<string, string>, key: string | null): string {
  if (!key) return "未知";
  return m[key] ?? key;
}

/** 格式化一条审计行为报告行 */
export function formatAuditLine(log: {
  scope: string; action: string; targetType: string; targetLabel: string | null;
  operatorType: string; operatorName: string | null; createdAt: Date;
}): string {
  const op = log.operatorType === "system" ? "系统" : log.operatorName ?? "未知";
  const time = log.createdAt.toLocaleString("zh-CN", { hour12: false });
  return `[${time}] ${labelOf(SCOPE_LABELS, log.scope)} · ${labelOf(ACTION_LABELS, log.action)} 「${log.targetLabel ?? log.targetType}」（操作人：${op}）`;
}

function reportHtml(title: string, lines: string[], truncated: boolean): string {
  return `<div style="font-family:system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;max-width:640px;margin:0 auto;padding:24px;">
<h2 style="font-size:17px;color:#1f2329;margin:0 0 12px;">${title}</h2>
<div style="font-size:13px;color:#333;line-height:1.9;">${lines.map((l) => `<div>${l.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</div>`).join("")}</div>
${truncated ? `<p style="font-size:12px;color:#d97706;">…变动条数超出上限，仅展示部分；完整记录请登录系统查看审计日志。</p>` : ""}
<hr style="border:none;border-top:1px solid #eee;margin:20px 0 10px;" />
<p style="font-size:11px;color:#999;">此邮件由积分管理系统变动报告发送，可在「系统设置 → 邮件投递」中调整订阅。</p>
</div>`;
}

/**
 * 审计日志写入后调用（fire-and-forget）：向 realtime 模式目标投递单条变动报告。
 * 任何异常只打日志，绝不影响主流程。
 */
export async function maybeEnqueueRealtimeReport(log: {
  id: string; orgId: string | null; scope: string; action: string; targetType: string;
  targetLabel: string | null; operatorType: string; operatorName: string | null; createdAt: Date;
}): Promise<void> {
  try {
    const s = await getSettingsMap();
    if (s.report_enabled === "0") return;
    const targets = (await resolveReportTargets(log.orgId)).filter((t) => t.reportMode === "realtime");
    if (!targets.length) return;
    const line = formatAuditLine(log);
    const subject = `【变动报告】${labelOf(SCOPE_LABELS, log.scope)} · ${labelOf(ACTION_LABELS, log.action)}「${log.targetLabel ?? log.targetType}」`;
    await enqueueToTargets(targets, {
      subject,
      text: `${line}\n\n来源：实时变动报告（可在系统设置中切换为定期摘要）`,
      html: reportHtml(subject, [line], false),
      kind: "report",
      orgId: log.orgId,
    });
  } catch (e) {
    console.error("[report] 实时变动报告入队失败（忽略）:", e);
  }
}

const DIGEST_CURSOR_KEY = "report_digest_cursor";

/**
 * 定期摘要投递一轮（调度器调用）：汇总上次游标以来的审计行，按目标范围分组发报告。
 * 系统级目标收全部变动；组织级目标只收本组织变动（数据隔离）。游标存 Config 表。
 * 返回 { sent, skipped }。
 */
export async function dispatchReportDigest(force = false): Promise<{ sent: number; skipped: boolean }> {
  const s = await getSettingsMap();
  if (s.report_enabled === "0") return { sent: 0, skipped: true };

  const num = (v: string | undefined, dflt: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : dflt;
  };
  const intervalMs = num(s.report_digest_interval_min, 60) * 60_000;
  const maxRows = num(s.report_digest_max_rows, 200);

  // 节流：距上次摘要不足间隔则跳过（force = 管理端手动触发）
  const cursorRow = await prisma.config.findUnique({ where: { key: DIGEST_CURSOR_KEY }, select: { value: true } });
  const lastMs = Number(cursorRow?.value) || 0;
  const now = Date.now();
  if (!force && now - lastMs < intervalMs) return { sent: 0, skipped: true };

  // 游标起点：无游标 = 从现在开始（避免首次启用把历史全发一遍）
  const since = lastMs ? new Date(lastMs) : new Date(now);
  const logs = await prisma.auditLog.findMany({
    where: { createdAt: { gt: since } },
    orderBy: { createdAt: "asc" },
    take: maxRows + 1,
    select: {
      id: true, orgId: true, scope: true, action: true, targetType: true, targetLabel: true,
      operatorType: true, operatorName: true, createdAt: true,
    },
  });
  if (!logs.length) {
    await bumpCursor(now);
    return { sent: 0, skipped: true };
  }
  const truncated = logs.length > maxRows;
  const rows = truncated ? logs.slice(0, maxRows) : logs;
  const nextCursor = rows[rows.length - 1].createdAt.getTime();
  const rangeText = `${since.toLocaleString("zh-CN", { hour12: false })} 起`;

  // 订阅 report 且未关闭的目标（分系统级 / 组织级两组）
  const all = await prisma.mailTarget.findMany({
    where: { active: true },
    select: { id: true, email: true, label: true, categories: true, reportMode: true, scope: true, orgId: true },
  });
  const sysTargets = all.filter((t) => t.scope === "system" && t.reportMode !== "off" && categoryMatch(t.categories, "report"));
  const orgTargets = all.filter((t) => t.scope === "org" && t.reportMode !== "off" && categoryMatch(t.categories, "report"));

  let sent = 0;

  // —— 系统级目标：全部变动 ——
  if (sysTargets.length) {
    const lines = rows.map(formatAuditLine);
    sent += await enqueueToTargets(sysTargets, {
      subject: `【变动摘要】${rangeText} ${rows.length} 条变动`,
      text: `自 ${rangeText} 以来的系统变动（${rows.length}${truncated ? "+" : ""} 条）：\n\n` +
        lines.join("\n") +
        (truncated ? "\n…（超出上限，仅展示部分）" : "") +
        `\n\n来源：定期摘要报告（间隔 ${s.report_digest_interval_min || 60} 分钟）`,
      html: reportHtml(`系统变动摘要（${rows.length}${truncated ? "+" : ""} 条）`, lines, truncated),
      kind: "report",
      orgId: null,
    });
  }

  // —— 组织级目标：本组织变动（无变动不发） ——
  const orgIdSet = new Set(orgTargets.map((t) => t.orgId).filter(Boolean) as string[]);
  for (const orgId of orgIdSet) {
    const orgRows = rows.filter((r) => r.orgId === orgId);
    if (!orgRows.length) continue;
    const targets = orgTargets.filter((t) => t.orgId === orgId);
    if (!targets.length) continue;
    const lines = orgRows.map(formatAuditLine);
    sent += await enqueueToTargets(targets, {
      subject: `【组织变动摘要】${rangeText} ${orgRows.length} 条变动`,
      text: `自 ${rangeText} 以来的本组织变动（${orgRows.length} 条）：\n\n` + lines.join("\n") +
        `\n\n来源：定期摘要报告（间隔 ${s.report_digest_interval_min || 60} 分钟）`,
      html: reportHtml(`组织变动摘要（${orgRows.length} 条）`, lines, false),
      kind: "report",
      orgId,
    });
  }

  await bumpCursor(nextCursor);
  return { sent, skipped: false };
}

function bumpCursor(value: number) {
  return prisma.config.upsert({
    where: { key: DIGEST_CURSOR_KEY },
    create: { key: DIGEST_CURSOR_KEY, value: String(value) },
    update: { value: String(value) },
  });
}
