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
  login: "登录", "password-reset": "密码重置", export: "导出", recalc: "重算余额",
};

function labelOf(m: Record<string, string>, key: string | null): string {
  if (!key) return "未知";
  return m[key] ?? key;
}

/* ---------- 详情渲染：把审计 detail JSON 转成紧凑可读键值 ---------- */
const DETAIL_LABELS: Record<string, string> = {
  triggerType: "触发", actionType: "动作", backupScope: "范围", backupFormat: "格式", backupDataset: "数据集",
  backupOrgId: "组织", backupTargetScope: "收件", recipients: "收件", filename: "文件", bytes: "大小",
  queued: "入队", deleted: "删除", created: "新建", issued: "发放", total: "合计", scope: "范围",
  format: "格式", trigger: "来源", memberName: "成员", point: "分值", note: "备注", balanceAfter: "变动后余额",
  template: "模板", email: "邮箱", prems: "角色", active: "启用", archiveReason: "原因", description: "描述",
  categories: "订阅", reportMode: "报告", title: "标题", expireTime: "到期", fromGroupId: "原分组",
  toGroupId: "新分组", migrated: "迁移", boundUserId: "绑定用户", file: "附件", minPoint: "下限",
  maxPoint: "上限", permissions: "权限", keys: "变更项", name: "名称", reason: "原因", batch: "批量",
  attachments: "附件数", groupId: "分组", orgMemberId: "成员", workTemplateId: "工作模板",
  action: "动作", publicStats: "公示", counts: "条数",
  // —— 看门狗：负载监控 ——
  kind: "对象", label: "名称", cpuPct: "CPU 使用率", memPct: "内存使用率", cores: "核心数",
  limitMB: "内存限额", diskPct: "磁盘使用率", path: "路径", ioMbps: "IO 吞吐",
  // —— 看门狗：对账 / 告警 ——
  date: "日期", checkedMembers: "核对成员数", driftCount: "偏差数", drifts: "偏差明细",
  member: "成员", org: "组织", balance: "系统余额", sum: "流水合计", diff: "偏差",
  consecutiveFailures: "连续失败次数", result: "结果", fallbackTo: "兑底", taskName: "任务",
  // —— 其它 ——
  value: "内容", count: "数量", filters: "筛选条件", error: "错误", errorText: "错误",
  proxyCount: "代打卡人数", target: "目标", taskId: "任务ID", runId: "运行ID", scheduledAt: "计划时间",
  algorithm: "算法", cost: "成本", difficulty: "难度", ttlMin: "有效期(分)",
};
/** 这些键的值不进报告（安全/噪讯） */
const SKIP_DETAIL_KEYS = /pass|secret|token|key|sig|cookie/i;
/** 枚举值翻译（仅用于特定键，避免误伤名称/邮箱） */
const DETAIL_VALUE_LABELS: Record<string, Record<string, string>> = {
  action: { backup: "邮件备份", schedule: "生成日程", point: "发放积分" },
  scope: { all: "全站", org: "组织", users: "系统用户", public: "公共统计", archive: "存档" },
  backupScope: { all: "全站", org: "组织", users: "系统用户", public: "公共统计", archive: "存档" },
  format: { xlsx: "XLSX", json: "JSON", csv: "CSV" },
  backupFormat: { xlsx: "XLSX", json: "JSON", csv: "CSV" },
  backupTargetScope: { system: "系统邮箱", org: "组织邮箱", both: "系统+组织" },
  trigger: { "system-run": "手动", schedule: "定时" },
  reportMode: { realtime: "实时", digest: "摘要", off: "关闭" },
  active: { "1": "是", "0": "否" },
  kind: { host_cpu: "主机 CPU", host_mem: "主机内存", ct_cpu: "容器 CPU", ct_mem: "容器内存", disk: "磁盘", io: "磁盘 IO" },
  result: { success: "成功", error: "失败" },
  fallbackTo: { superadmin: "超管兑底" },
};

function fmtDetailValue(k: string, v: unknown): string {
  const vl = DETAIL_VALUE_LABELS[k];
  if (vl && typeof v === "string" && vl[v] !== undefined) return vl[v];
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "是" : "否";
  if (typeof v === "number") {
    if (k === "bytes") return v >= 1024 * 1024 ? `${(v / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(v / 1024))} KB`;
    // 浮点保留 1 位小数（如使用率 60.936097… → 60.9），整数原样
    const num = Number.isInteger(v) ? String(v) : `${Number(v.toFixed(1))}`;
    return /Pct$|^diff$/.test(k) ? `${num}%` : num;
  }
  if (typeof v === "string") {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return new Date(v).toLocaleString("zh-CN", { hour12: false });
    return v;
  }
  if (Array.isArray(v)) return v.slice(0, 3).map((x) => fmtDetailValue(k, x)).join("、") + (v.length > 3 ? " 等" : "");
  if (typeof v === "object") {
    // 对象值（如备份条数 counts）：转成紧凑键值串
    const entries = Object.entries(v as Record<string, unknown>).slice(0, 4);
    const text = entries.map(([ck, cv]) => `${DETAIL_LABELS[ck] ?? ck} ${fmtDetailValue(ck, cv)}`).join("、");
    return text || "{}";
  }
  try {
    return JSON.stringify(v).slice(0, 80);
  } catch {
    return String(v);
  }
}

/** 详情 JSON → 紧凑键值串（最多 8 对，超长截断） */
export function formatDetail(detail: unknown): string {
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) return "";
  // runId/scheduledAt 在报告里无信息量（审计日志页才需要），不占对数
  const reportSkip = new Set(["runId", "scheduledAt"]);
  const parts: string[] = [];
  for (const [k, v] of Object.entries(detail as Record<string, unknown>)) {
    if (SKIP_DETAIL_KEYS.test(k) || reportSkip.has(k)) continue;
    if (v === null || v === undefined || v === "") continue;
    if (Array.isArray(v) && !v.length) continue;
    if (typeof v === "boolean" && !v && (k === "batch" || k === "migrated")) continue;
    const label = DETAIL_LABELS[k] ?? k;
    let text = fmtDetailValue(k, v);
    if (text.length > 60) text = text.slice(0, 60) + "…";
    parts.push(`${label} ${text}`);
    if (parts.length >= 8) break;
  }
  return parts.join(" · ");
}

/** 详情原始技术版（英文键值 JSON，保留给排错；同样跳过敏感键） */
export function formatDetailRaw(detail: unknown): string {
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) return "";
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(detail as Record<string, unknown>)) {
    if (SKIP_DETAIL_KEYS.test(k)) continue;
    safe[k] = v;
  }
  try {
    return JSON.stringify(safe).slice(0, 200);
  } catch {
    return "";
  }
}

/** 格式化一条审计行为报告行（含详情键值；多行时换行符分隔） */
export function formatAuditLine(log: {
  scope: string; action: string; targetType: string; targetLabel: string | null;
  operatorType: string; operatorName: string | null; createdAt: Date; detail?: unknown;
}): string {
  const op = log.operatorType === "system" ? "系统" : log.operatorName ?? "未知";
  const time = log.createdAt.toLocaleString("zh-CN", { hour12: false });
  const main = `[${time}] ${labelOf(SCOPE_LABELS, log.scope)} · ${labelOf(ACTION_LABELS, log.action)} 「${log.targetLabel ?? log.targetType}」（操作人：${op}）`;
  const detail = formatDetail(log.detail);
  const raw = formatDetailRaw(log.detail);
  let line = main;
  if (detail) line += `\n　　↳ ${detail}`;
  if (raw && raw !== detail) line += `\n　　↳ 原始数据：${raw}`;
  return line;
}

function reportHtml(title: string, lines: string[], truncated: boolean): string {
  return `<div style="font-family:system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif;max-width:640px;margin:0 auto;padding:24px;">
<h2 style="font-size:17px;color:#1f2329;margin:0 0 12px;">${title}</h2>
<div style="font-size:13px;color:#333;line-height:1.9;">${lines.map((l) => `<div>${l.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>")}</div>`).join("")}</div>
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
  targetLabel: string | null; operatorType: string; operatorName: string | null; createdAt: Date; detail?: unknown;
}): Promise<void> {
  try {
    const s = await getSettingsMap();
    if (s.report_enabled === "0") return;
    // 排除范围（默认空 = 全部推送，含登录；用户可在设置里填 auth 屏蔽登录通知）
    const excluded = new Set((s.report_exclude_scopes ?? "").split(",").map((t) => t.trim()).filter(Boolean));
    if (excluded.has("*") || excluded.has(log.scope)) return;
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
      operatorType: true, operatorName: true, createdAt: true, detail: true,
    },
  });
  if (!logs.length) {
    await bumpCursor(now);
    return { sent: 0, skipped: true };
  }
  const truncated = logs.length > maxRows;
  let rows = truncated ? logs.slice(0, maxRows) : logs;
  const nextCursor = rows[rows.length - 1].createdAt.getTime();
  // 排除范围（默认空 = 全部推送）：与实时报告同规则
  const excluded = new Set((s.report_exclude_scopes ?? "").split(",").map((t) => t.trim()).filter(Boolean));
  if (excluded.has("*")) rows = [];
  else if (excluded.size) rows = rows.filter((r) => !excluded.has(r.scope));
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
  if (sysTargets.length && rows.length) {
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
