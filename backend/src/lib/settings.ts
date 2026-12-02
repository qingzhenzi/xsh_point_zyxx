import { prisma } from "@/lib/prisma";
import { isValidTimezone } from "@/lib/tz";

/**
 * 系统设置服务：设置项存 Config 表（KV），未配置时回退环境变量。
 * - string：留空 = 清除数据库值（回退 env / 未配置）
 * - password：回显遮蔽；"" = 不修改，"-" = 清除
 * - bool：存 "1"/"0"
 * SESSION_SECRET / UPLOAD_DIR 属部署级环境变量，不支持在线修改（只读展示）。
 */

export type SettingType = "string" | "password" | "number" | "bool" | "info" | "orglist" | "timezone";

export interface SettingDef {
  key: string;
  label: string;
  type: SettingType;
  description: string;
  group: "mail" | "site" | "security" | "notify" | "report" | "monitor";
  env?: string; // 环境变量兜底键名
  options?: string[]; // 枚举可选值（string 类型专属）：配置后仅允许取列表内值，前端渲染为选择器
}

export const SETTING_DEFS: SettingDef[] = [
  { key: "app_url", label: "站点对外地址", type: "string", description: "用于邮件中的链接等，如 https://kms.example.com", group: "site", env: "APP_URL" },
  { key: "public_org_ids", label: "首页公开组织", type: "orglist", description: "登录页展示的公开组织（可多选，按选择顺序展示，需组织启用）", group: "site" },
  { key: "smtp_host", label: "SMTP 主机", type: "string", description: "如 smtp.exmail.qq.com；留空 = 未配置（重置码打印到服务端日志）", group: "mail", env: "SMTP_HOST" },
  { key: "smtp_port", label: "SMTP 端口", type: "number", description: "465 = SSL，587 = STARTTLS，默认 587", group: "mail", env: "SMTP_PORT" },
  { key: "smtp_user", label: "SMTP 账号", type: "string", description: "发信邮箱账号", group: "mail", env: "SMTP_USER" },
  { key: "smtp_pass", label: "SMTP 密码/授权码", type: "password", description: "留空不修改，输入 - 清除", group: "mail", env: "SMTP_PASS" },
  { key: "mail_from", label: "发件人显示", type: "string", description: `如 "积分系统 <noreply@example.com>"`, group: "mail", env: "SMTP_FROM" },
  { key: "task_timezone", label: "定时任务时区", type: "timezone", description: "定时/周期任务（系统任务与组织日程任务）的执行时间按该 IANA 时区解释（如 Asia/Shanghai，则 00:00 即北京时间零点）；留空 = 跟随服务器系统时区（Docker 容器通常为 UTC，可能导致与你所在时区的 0 点不一致）。改动后各任务在下一次触发时自动按新时区重算后续时间，无需逐个编辑", group: "site", env: "TASK_TIMEZONE" },
  { key: "altcha_hmac_key", label: "人机验证密钥", type: "password", description: "altcha HMAC 密钥；未配置时人机验证会被跳过，生产必须设置。留空不修改，输入 - 清除", group: "security", env: "ALTCHA_HMAC_KEY" },
  { key: "altcha_algorithm", label: "人机验证算法", type: "string", description: "工作量证明摘要算法：SHA-256（默认）/ SHA-384 / SHA-512（越往后单次求解越重）；随挑战自描述下发，浏览器端自动适配，改动即时对新挑战生效", group: "security", options: ["SHA-256", "SHA-384", "SHA-512"] },
  { key: "altcha_cost", label: "人机验证求解成本", type: "number", description: "单次试探的摘要迭代轮数（1-1000，默认 5）。实际强度 = 难度 × 成本：默认 难度3×成本5 ≈ 2 万次摘要（比旧默认强 5 倍），桌面求解约 1-2 秒；攻击期建议 难度4 × 成本 5-10（桌面求解 15-60 秒，劝退脚本党；切勿超过，难度5×成本20 会超过浏览器 90 秒求解上限导致无人能通过），过后调回", group: "security" },
  { key: "altcha_difficulty", label: "人机验证难度", type: "number", description: "工作量证明前缀难度（1-5，每级×16）：1≈16次试探，2≈256，3≈4千（推荐默认），4≈6.5万，5≈100万；实际强度 = 难度 × 求解成本（PBKDF2 迭代轮数）；公示页可用组织设置单独覆盖难度", group: "security" },
  { key: "altcha_ttl_min", label: "人机验证挑战有效期（分钟）", type: "number", description: "challenge 有效窗口（1-60，默认 10），过期自动作废，限制重放窗口", group: "security" },
  { key: "email_change_daily_limit", label: "邮箱自助修改每日上限", type: "number", description: "用户每天可请求的修改邮箱验证码次数（验证码发到新邮箱验证所有权，altcha 人机验证防刷；0 = 禁止自助修改，只能由管理员代改；默认 3。管理员在用户管理中代改不受此限制）", group: "security" },
  { key: "upload_max_size_mb", label: "附件单文件上限（MB）", type: "number", description: "发分/日程申请的每个附件大小上限（1-50，默认 5）", group: "site" },
  { key: "upload_max_count", label: "单次附件数量上限", type: "number", description: "单条流水/单次申请可附文件个数（1-20，默认 5）", group: "site" },
  { key: "upload_org_quota_mb", label: "组织附件总配额（MB）", type: "number", description: "每组织所有附件占用磁盘总量上限（10-4096，默认 200），超出后拒绝新上传", group: "site" },
  { key: "public_export_hours", label: "公示导出缓存时长（小时）", type: "number", description: "公示页 XLSX 导出使用服务器定期生成的缓存表格（访客不可自选时间范围）；该值控制缓存多久后在下一次下载时重新生成（1-168，默认 24）", group: "site" },
  { key: "public_verify_ttl_min", label: "公示页验证有效期（分钟）", type: "number", description: "访客完成公示页防刷验证后的免重复验证时长（5-1440，默认 30）；可用组织设置单独覆盖", group: "site" },
  { key: "public_token_rate_limit", label: "公示 token 每分钟请求上限", type: "number", description: "同一公示 token 每分钟最多请求数（10-600，默认 120）；除 per-IP 限流外的第二道限流，防一个 token 被多人共享/脚本狂刷，超出返回 429", group: "site", env: "PUBLIC_TOKEN_RATE_LIMIT" },
  { key: "audit_ip_mask_org", label: "组织端审计 IP 打码", type: "bool", description: "开启后组织管理端看到的操作 IP 部分隐藏", group: "security" },
  { key: "notify_enabled", label: "邮件通知总开关", type: "bool", description: "关闭后队列暂停投递（新邮件仍会入队），用户订阅同时失效", group: "notify" },
  { key: "reconcile_enabled", label: "每日自动对账", type: "bool", description: "开启后系统看门狗每天按定时任务时区 03:00 后核对全部组织「积分余额 ≡ 流水合计」，发现偏差向订阅「告警」类别的邮箱发邮件并落审计；只告警不自动改数，确认原因后用「重算余额」修复", group: "site" },
  { key: "load_monitor_enabled", label: "服务器负载监控", type: "bool", description: "开启后系统按采样间隔采集负载并告警：容器部署时同时监控「主机」与「容器」（按 cgroup 配额各自判定，各自独立告警），裸机直接监控主机；磁盘为应用所在文件系统（容器与主机同一份）；IO 吞吐容器内取 cgroup 数据、裸机取进程 IO（仅 Linux，Windows 自动禁用）。告警发往订阅「异常告警」的邮箱（无订阅者时超管兑底），每类 24 小时节流一次", group: "monitor" },
  { key: "load_sample_interval_sec", label: "负载采样间隔（秒）", type: "number", description: "负载采集频率，默认 5 秒；持续时长按此间隔换算为连续超标次数", group: "monitor" },
  { key: "load_cpu_threshold", label: "CPU 告警阈值（%）", type: "number", description: "使用率超过该值即计入超标（主机整机与容器各自判定，共用此阈值），默认 90", group: "monitor" },
  { key: "load_cpu_duration_sec", label: "CPU 持续时长（秒）", type: "number", description: "CPU 连续超标达到该时长才告警，默认 60 秒；回落后重新计数", group: "monitor" },
  { key: "load_mem_threshold", label: "内存告警阈值（%）", type: "number", description: "主机内存使用率与容器内存使用率（相对 cgroup 限额）超过该值即计入，默认 90", group: "monitor" },
  { key: "load_mem_duration_sec", label: "内存持续时长（秒）", type: "number", description: "内存连续超标达到该时长才告警，默认 60 秒", group: "monitor" },
  { key: "load_disk_threshold", label: "磁盘告警阈值（%）", type: "number", description: "应用所在文件系统使用率超过该值即计入，默认 90", group: "monitor" },
  { key: "load_disk_duration_sec", label: "磁盘持续时长（秒）", type: "number", description: "磁盘连续超标达到该时长才告警，默认 300 秒（磁盘使用率变化慢，无需过短）", group: "monitor" },
  { key: "load_io_threshold_mbps", label: "IO 告警阈值（MB/s）", type: "number", description: "磁盘读写吞吐超过该值即计入，默认 50 MB/s；容器内为容器总 IO，裸机为进程 IO", group: "monitor" },
  { key: "load_io_duration_sec", label: "IO 持续时长（秒）", type: "number", description: "IO 连续超标达到该时长才告警，默认 60 秒", group: "monitor" },
  { key: "notify_batch_size", label: "每轮投递上限", type: "number", description: "调度器每轮最多发送的邮件数（1-500，默认 10）", group: "notify" },
  { key: "notify_interval_sec", label: "调度间隔（秒）", type: "number", description: "队列扫描间隔，改动后下一轮生效（10-3600，默认 60）", group: "notify" },
  { key: "notify_retry_max", label: "最大重试次数", type: "number", description: "发送失败后重试上限，超过进入死信（0-10，默认 3）", group: "notify" },
  { key: "notify_retry_backoff_sec", label: "重试退避基数（秒）", type: "number", description: "第 n 次重试等待 基数×2^(n-1) 秒（10-86400，默认 300）", group: "notify" },
  { key: "notify_sent_keep_days", label: "已发送保留天数", type: "number", description: "超期已发送记录自动清理（1-365，默认 30）", group: "notify" },
  { key: "report_enabled", label: "变动报告邮件总开关", type: "bool", description: "关闭后不再向「邮件投递」目标发送变动报告（定时备份不受影响）", group: "report" },
  { key: "report_exclude_scopes", label: "报告排除范围", type: "string", description: "不推送的变动类型，逗号分隔（默认留空 = 全部推送，含登录通知；填 auth 可不推送登录/密码重置）", group: "report" },
  { key: "report_digest_interval_min", label: "摘要报告间隔（分钟）", type: "number", description: "定期摘要模式的报告汇邮间隔（5-1440，默认 60）", group: "report" },
  { key: "report_digest_max_rows", label: "摘要报告条数上限", type: "number", description: "每封摘要最多包含的变动条数（10-1000，默认 200，超出提示截断）", group: "report" },
  { key: "backup_attachment_max_mb", label: "备份附件上限（MB）", type: "number", description: "定时备份邮件附件大小上限（1-25，默认 20；超出则中止发送并记录失败）", group: "report" },
  { key: "SESSION_SECRET", label: "Session 签名密钥", type: "info", description: "部署级环境变量，仅可随 .env 修改；更换后所有登录会话失效", group: "security" },
  { key: "UPLOAD_DIR", label: "附件存储目录", type: "info", description: "部署级环境变量（默认 backend/uploads），仅可随 .env 修改", group: "site" },
];

const DB_KEYS = new Set(SETTING_DEFS.filter((d) => d.type !== "info").map((d) => d.key));

/** 数值设置项的合法范围（超出自动截断到边界） */
const NUM_RANGES: Record<string, [number, number]> = {
  smtp_port: [1, 65535],
  altcha_difficulty: [1, 5],
  altcha_cost: [1, 1000],
  altcha_ttl_min: [1, 60],
  upload_max_size_mb: [1, 50],
  upload_max_count: [1, 20],
  upload_org_quota_mb: [10, 4096],
  public_export_hours: [1, 168],
  public_verify_ttl_min: [5, 1440],
  public_token_rate_limit: [10, 600],
  notify_batch_size: [1, 500],
  notify_interval_sec: [10, 3600],
  notify_retry_max: [0, 10],
  notify_retry_backoff_sec: [10, 86400],
  notify_sent_keep_days: [1, 365],
  email_change_daily_limit: [0, 100],
  report_digest_interval_min: [5, 1440],
  report_digest_max_rows: [10, 1000],
  backup_attachment_max_mb: [1, 25],
  load_sample_interval_sec: [1, 60],
  load_cpu_threshold: [1, 100],
  load_cpu_duration_sec: [10, 3600],
  load_mem_threshold: [1, 100],
  load_mem_duration_sec: [10, 3600],
  load_disk_threshold: [1, 100],
  load_disk_duration_sec: [10, 3600],
  load_io_threshold_mbps: [1, 2000],
  load_io_duration_sec: [10, 3600],
};

/** 读取单个设置：数据库 → 环境变量 → 空 */export async function getSetting(key: string): Promise<string> {
  const def = SETTING_DEFS.find((d) => d.key === key);
  const row = await prisma.config.findUnique({ where: { key }, select: { value: true } });
  if (row?.value) return row.value;
  if (def?.env) return process.env[def.env] ?? "";
  return "";
}

/** 全量读取（合并 env 兜底），供业务层使用 */
export async function getSettingsMap(): Promise<Record<string, string>> {
  const rows = await prisma.config.findMany({ where: { key: { in: [...DB_KEYS] } }, select: { key: true, value: true } });
  const map = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  for (const def of SETTING_DEFS) {
    if (!map[def.key] && def.env) map[def.key] = process.env[def.env] ?? "";
  }
  return map;
}

export interface SettingView {
  key: string;
  label: string;
  type: SettingType;
  description: string;
  group: SettingDef["group"];
  /** password 类型：有值但回显空；info 类型：来自环境变量 */
  value: string;
  hasValue: boolean;
  source: "db" | "env" | "unset";
}

/** 面向设置界面的视图（密码遮蔽） */
export async function getSettingsView(): Promise<SettingView[]> {
  const rows = await prisma.config.findMany({ where: { key: { in: [...DB_KEYS] } }, select: { key: true, value: true } });
  const dbMap = new Map(rows.map((r) => [r.key, r.value]));
  return SETTING_DEFS.map((def) => {
    if (def.type === "info") {
      const v = def.env ? (process.env[def.env] ?? "") : "";
      return { ...def, value: def.key === "SESSION_SECRET" ? `（已配置，长度 ${v.length}）` : v || "（未设置，使用默认 backend/uploads）", hasValue: !!v, source: "env" as const };
    }
    const dbv = dbMap.get(def.key) ?? "";
    const envv = def.env ? (process.env[def.env] ?? "") : "";
    const hasValue = !!(dbv || envv);
    return {
      ...def,
      value: def.type === "password" ? "" : dbv || envv,
      hasValue,
      source: dbv ? ("db" as const) : envv ? ("env" as const) : ("unset" as const),
    };
  });
}

export class SettingError extends Error {}

/** 写入设置。返回实际发生变化的 key 列表。 */
export async function setSettings(values: Record<string, string>): Promise<string[]> {
  const changed: string[] = [];
  for (const [key, raw] of Object.entries(values)) {
    const def = SETTING_DEFS.find((d) => d.key === key);
    if (!def || def.type === "info") throw new SettingError(`不支持的设置项: ${key}`);

    if (def.type === "bool") {
      const v = raw === "1" ? "1" : "0";
      const cur = await getSetting(key);
      if (cur !== v) changed.push(key);
      await prisma.config.upsert({ where: { key }, create: { key, value: v }, update: { value: v } });
      continue;
    }

    if (def.type === "number") {
      if (raw && !/^\d{1,5}$/.test(raw.trim())) throw new SettingError(`${def.label} 必须为数字`);
      let v = raw.trim();
      if (v && NUM_RANGES[key]) {
        const [min, max] = NUM_RANGES[key];
        v = String(Math.min(max, Math.max(min, Number(v))));
      }
      if (!v) {
        const del = await prisma.config.deleteMany({ where: { key } });
        if (del.count) changed.push(key);
      } else {
        const cur = await getSetting(key);
        if (cur !== v) changed.push(key);
        await prisma.config.upsert({ where: { key }, create: { key, value: v }, update: { value: v } });
      }
      continue;
    }

    if (def.type === "password") {
      // "" = 不修改；"-" = 清除；其他 = 新值
      if (raw === "") continue;
      if (raw === "-") {
        const del = await prisma.config.deleteMany({ where: { key } });
        if (del.count) changed.push(key);
        continue;
      }
      if (raw.length < 6) throw new SettingError(`${def.label} 至少 6 位`);
      const cur = await prisma.config.findUnique({ where: { key }, select: { value: true } });
      if (cur?.value !== raw) changed.push(key);
      await prisma.config.upsert({ where: { key }, create: { key, value: raw }, update: { value: raw } });
      continue;
    }

    if (def.type === "timezone") {
      // IANA 时区名：空 = 清除（回退服务器时区）；非法值直接拒绝
      const v = raw.trim();
      if (v && !isValidTimezone(v)) throw new SettingError(`${def.label} 不是合法的 IANA 时区（如 Asia/Shanghai）`);
      const cur = await getSetting(key);
      if (cur !== v) changed.push(key);
      if (v) await prisma.config.upsert({ where: { key }, create: { key, value: v }, update: { value: v } });
      else await prisma.config.deleteMany({ where: { key } });
      continue;
    }

    if (def.type === "string" && def.options) {
      // 枚举型 string：仅允许 options 内的值（大小写不敏感，归一化为 options 原写法）；空 = 清除（回退默认）
      const v = raw.trim().toUpperCase();
      if (v && !def.options.some((o) => o.toUpperCase() === v))
        throw new SettingError(`${def.label} 仅支持：${def.options.join(" / ")}`);
      const norm = def.options.find((o) => o.toUpperCase() === v) ?? "";
      const cur = await getSetting(key);
      if (cur !== norm) changed.push(key);
      if (norm) await prisma.config.upsert({ where: { key }, create: { key, value: norm }, update: { value: norm } });
      else await prisma.config.deleteMany({ where: { key } });
      continue;
    }

    if (def.type === "orglist") {
      // 逗号分隔的组织 id 列表：去空/去重；非空时校验组织存在，剔除无效 id
      const ids = [...new Set(raw.split(",").map((x) => x.trim()).filter(Boolean))];
      let valid = ids;
      if (ids.length) {
        const found = await prisma.org.findMany({ where: { id: { in: ids } }, select: { id: true } });
        const foundSet = new Set(found.map((o) => o.id));
        valid = ids.filter((id) => foundSet.has(id));
      }
      const v = valid.join(",");
      const cur = await getSetting(key);
      if (cur !== v) changed.push(key);
      if (v) await prisma.config.upsert({ where: { key }, create: { key, value: v }, update: { value: v } });
      else await prisma.config.deleteMany({ where: { key } });
      continue;
    }

    // string：空 = 清除回退 env
    const v = raw.trim();
    if (!v) {
      const del = await prisma.config.deleteMany({ where: { key } });
      if (del.count) changed.push(key);
    } else {
      const cur = await getSetting(key);
      if (cur !== v) changed.push(key);
      await prisma.config.upsert({ where: { key }, create: { key, value: v }, update: { value: v } });
    }
  }
  return changed;
}

/** 任务时区：系统设置 task_timezone（校验合法），空/非法返回 null = 跟随服务器系统时区 */
export async function getTaskTimezone(): Promise<string | null> {
  const v = (await getSetting("task_timezone")).trim();
  if (!v || !isValidTimezone(v)) return null;
  return v;
}
