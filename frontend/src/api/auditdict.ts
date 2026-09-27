/**
 * 审计详情中文映射（共享）：
 * - 中文版为主：字段名翻译 + 枚举值翻译 + 浮点/字节/日期格式化
 * - 技术版保留：formatAuditRaw 返回原始 JSON（排错用）
 * 与后端 report.ts 的 DETAIL_LABELS / DETAIL_VALUE_LABELS 同步维护。
 */

const FIELD_LABELS: Record<string, string> = {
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
  // 看门狗：负载监控
  kind: "对象", label: "名称", cpuPct: "CPU 使用率", memPct: "内存使用率", cores: "核心数",
  limitMB: "内存限额", diskPct: "磁盘使用率", path: "路径", ioMbps: "IO 吞吐",
  // 看门狗：对账 / 告警
  date: "日期", checkedMembers: "核对成员数", driftCount: "偏差数", drifts: "偏差明细",
  member: "成员", org: "组织", balance: "系统余额", sum: "流水合计", diff: "偏差",
  consecutiveFailures: "连续失败次数", result: "结果", fallbackTo: "兜底", taskName: "任务",
  // 其它
  value: "内容", count: "数量", filters: "筛选条件", error: "错误", errorText: "错误",
  proxyCount: "代打卡人数", target: "目标", taskId: "任务ID", runId: "运行ID", scheduledAt: "计划时间",
  algorithm: "算法", cost: "成本", difficulty: "难度", ttlMin: "有效期(分)",
};

const VALUE_LABELS: Record<string, Record<string, string>> = {
  action: { backup: "邮件备份", schedule: "生成日程", point: "发放积分" },
  scope: { all: "全站", org: "组织", users: "系统用户", public: "公共统计", archive: "存档" },
  backupScope: { all: "全站", org: "组织", users: "系统用户", public: "公共统计", archive: "存档" },
  format: { xlsx: "XLSX", json: "JSON", csv: "CSV" },
  backupFormat: { xlsx: "XLSX", json: "JSON", csv: "CSV" },
  backupTargetScope: { system: "系统邮箱", org: "组织邮箱", both: "系统+组织" },
  trigger: { "system-run": "自动", schedule: "定时", manual: "手动" },
  triggerType: { once: "单次", daily: "每日", weekly: "每周", monthly: "每月", member_created: "成员创建" },
  actionType: { backup: "邮件备份", schedule: "生成日程", point: "发放积分" },
  reportMode: { realtime: "实时", digest: "摘要", off: "关闭" },
  active: { "1": "是", "0": "否" },
  kind: { host_cpu: "主机 CPU", host_mem: "主机内存", ct_cpu: "容器 CPU", ct_mem: "容器内存", disk: "磁盘", io: "磁盘 IO" },
  result: { success: "成功", error: "失败" },
  fallbackTo: { superadmin: "超管兜底" },
};

const SKIP_KEYS = /pass|secret|token|key|sig|cookie/i;

function fmtVal(k: string, v: unknown): string {
  const vl = VALUE_LABELS[k];
  if (vl && typeof v === "string" && vl[v] !== undefined) return vl[v];
  if (v === null || v === undefined || v === "") return "";
  if (typeof v === "boolean") return v ? "是" : "否";
  if (typeof v === "number") {
    if (k === "bytes") return v >= 1024 * 1024 ? `${(v / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(v / 1024))} KB`;
    const num = Number.isInteger(v) ? String(v) : `${Number(v.toFixed(1))}`;
    return /Pct$|^diff$/.test(k) ? `${num}%` : num;
  }
  if (typeof v === "string") {
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return new Date(v).toLocaleString("zh-CN", { hour12: false });
    return v;
  }
  if (Array.isArray(v)) return v.slice(0, 3).map((x) => fmtVal(k, x)).join("、") + (v.length > 3 ? " 等" : "");
  if (typeof v === "object") {
    const entries = Object.entries(v as Record<string, unknown>).slice(0, 4);
    const text = entries.map(([ck, cv]) => `${FIELD_LABELS[ck] ?? ck} ${fmtVal(ck, cv)}`).join("、");
    return text || "{}";
  }
  return String(v);
}

/** 详情 → 中文键值串（默认展示版；最多 8 对，超长截断） */
export function formatAuditDetailZh(detail: unknown): string {
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) return "";
  const skip = new Set(["runId", "scheduledAt"]);
  const parts: string[] = [];
  for (const [k, v] of Object.entries(detail as Record<string, unknown>)) {
    if (SKIP_KEYS.test(k) || skip.has(k)) continue;
    if (v === null || v === undefined || v === "") continue;
    if (Array.isArray(v) && !v.length) continue;
    if (typeof v === "boolean" && !v && (k === "batch" || k === "migrated")) continue;
    let text = fmtVal(k, v);
    if (text.length > 60) text = text.slice(0, 60) + "…";
    parts.push(`${FIELD_LABELS[k] ?? k} ${text}`);
    if (parts.length >= 8) break;
  }
  return parts.join(" · ");
}

/** 详情 → 原始技术版 JSON 串（排错用；同样跳过敏感键） */
export function formatAuditRaw(detail: unknown): string {
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) return "";
  const safe: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(detail as Record<string, unknown>)) {
    if (SKIP_KEYS.test(k)) continue;
    safe[k] = v;
  }
  try {
    return JSON.stringify(safe).slice(0, 200);
  } catch {
    return "";
  }
}
