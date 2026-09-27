/**
 * 服务器负载监控（loadmon）：
 *
 * - 采集：CPU（os.cpus 快照差值）、内存（Linux 优先 /proc/meminfo MemAvailable）、
 *   磁盘（应用所在文件系统 statfs 使用率）、IO 吞吐（容器取 cgroup io.stat，裸机取 /proc/self/io）。
 * - 容器兼容：容器内部署时同时监控「主机负载」与「容器负载」两条线——
 *   容器 CPU/内存按 cgroup 配额（cpu.max / memory.max）换算使用率，各自独立判定与告警；
 *   裸机运行则只监控主机（容器项自动禁用）。
 * - 判定：使用率连续超过阈值，且持续时长达到配置值（按采样间隔换算为连续次数）才告警；
 *   任一次采样回落即清零重新计数。
 * - 告警：复用看门狗通道（alert 订阅者 → 超管兜底），每类资源 24h 节流；审计留痕。
 * - 平台降级：Windows 下无 /proc 与 cgroup，IO 与容器项自动禁用，不影响其余功能。
 */

import os from "node:os";
import fs from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { getSettingsMap } from "./settings";
import { sendAlertMail } from "./watchdog";
import { recordAudit, SYSTEM_OPERATOR } from "./audit";

/* ============================== 配置 ============================== */

export interface LoadConfig {
  enabled: boolean;
  intervalSec: number;
  cpuThreshold: number;
  cpuDurationSec: number;
  memThreshold: number;
  memDurationSec: number;
  diskThreshold: number;
  diskDurationSec: number;
  ioThresholdMbps: number;
  ioDurationSec: number;
}

async function getLoadConfig(): Promise<LoadConfig> {
  const s = await getSettingsMap();
  const num = (v: string | undefined, dflt: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : dflt;
  };
  return {
    enabled: s.load_monitor_enabled !== "0",
    intervalSec: Math.min(60, Math.max(1, num(s.load_sample_interval_sec, 5))),
    cpuThreshold: Math.min(100, Math.max(1, num(s.load_cpu_threshold, 90))),
    cpuDurationSec: Math.min(3600, Math.max(10, num(s.load_cpu_duration_sec, 60))),
    memThreshold: Math.min(100, Math.max(1, num(s.load_mem_threshold, 90))),
    memDurationSec: Math.min(3600, Math.max(10, num(s.load_mem_duration_sec, 60))),
    diskThreshold: Math.min(100, Math.max(1, num(s.load_disk_threshold, 90))),
    diskDurationSec: Math.min(3600, Math.max(10, num(s.load_disk_duration_sec, 300))),
    ioThresholdMbps: Math.min(2000, Math.max(1, num(s.load_io_threshold_mbps, 50))),
    ioDurationSec: Math.min(3600, Math.max(10, num(s.load_io_duration_sec, 60))),
  };
}

/* ============================== 环境检测（容器识别） ============================== */

export interface LoadEnv {
  /** 是否运行在容器内（/.dockerenv 或 cgroup 特征） */
  inContainer: boolean;
  /** 容器 CPU 配额（核数）；无限制为 null */
  ctCpuCores: number | null;
  /** 容器内存限额（MB）；无限制为 null */
  ctMemLimitMB: number | null;
  /** cgroup 版本（v2 优先；非 Linux 为 null） */
  cgroupV2: boolean;
}

function readText(p: string): string | null {
  try {
    return readFileSync(p, "utf-8").trim();
  } catch {
    return null;
  }
}

const CG2 = "/sys/fs/cgroup";

/** 容器 CPU 配额：v2 cpu.max（"max 100000" / "200000 100000"）；v1 cfs_quota_us / cfs_period_us */
function detectCtCpuCores(): number | null {
  if (existsSync(`${CG2}/cpu.max`)) {
    const [quota, period] = (readText(`${CG2}/cpu.max`) ?? "max 100000").split(/\s+/);
    if (quota !== "max") {
      const q = Number(quota);
      const p = Number(period) || 100000;
      if (q > 0 && p > 0) return q / p;
    }
    return null;
  }
  const quota = readText("/sys/fs/cgroup/cpu/cpu.cfs_quota_us");
  const period = readText("/sys/fs/cgroup/cpu/cpu.cfs_period_us");
  if (quota && period) {
    const q = Number(quota);
    const p = Number(period);
    if (q > 0 && p > 0) return q / p;
  }
  return null;
}

/** 容器内存限额：v2 memory.max；v1 memory.limit_in_bytes（超大值视为无限制） */
function detectCtMemLimit(): number | null {
  const v2 = readText(`${CG2}/memory.max`);
  if (v2) {
    const n = Number(v2);
    if (Number.isFinite(n) && n > 0 && n < Number.MAX_SAFE_INTEGER) return n; // 超大值 = cgroup 无限制
    return null;
  }
  const v1 = readText("/sys/fs/cgroup/memory/memory.limit_in_bytes");
  if (v1) {
    const n = Number(v1);
    if (Number.isFinite(n) && n > 0 && n < Number.MAX_SAFE_INTEGER) return n; // 超大值 = cgroup 无限制
  }
  return null;
}

let cachedEnv: LoadEnv | null = null;
export function detectLoadEnv(): LoadEnv {
  if (cachedEnv) return cachedEnv;
  const inContainer =
    existsSync("/.dockerenv") ||
    (() => {
      const cg = readText("/proc/1/cgroup");
      return !!cg && /(docker|containerd|kubepods|lxc|podman)/.test(cg);
    })();
  const cgroupV2 = existsSync(`${CG2}/cpu.max`);
  const ctCpuCores = inContainer ? detectCtCpuCores() : null;
  const ctMemLimitMB = inContainer ? (() => {
    const b = detectCtMemLimit();
    return b == null ? null : Math.round(b / (1024 * 1024));
  })() : null;
  cachedEnv = { inContainer, ctCpuCores, ctMemLimitMB, cgroupV2: inContainer && cgroupV2 };
  return cachedEnv;
}

/* ============================== 采集 ============================== */

interface CpuSnap {
  idle: number;
  total: number;
}
interface IoSnap {
  /** 累计读写字节数 */
  bytes: number;
}

let cpuSnap: CpuSnap | null = null;
let ctCpuSnap: CpuSnap | null = null;
let ioSnap: IoSnap | null = null;
let lastSampleAt = 0;
let firstRound = true; // 首轮无差值基准，只建档不判定

/** 快照（供状态端点展示，验证容器识别与采集正确性） */
export interface LoadSnapshot {
  env: LoadEnv;
  sampledAt: string;
  /** 主机 */
  host: { cpuPct: number | null; memPct: number; totalMemMB: number };
  /** 容器（仅容器内且有限额时有值） */
  container: { cpuPct: number | null; memPct: number | null } | null;
  diskPct: number | null;
  /** 磁盘路径 */
  diskPath: string;
  ioMbps: number | null;
}

let lastSnapshot: LoadSnapshot | null = null;
export function getLoadSnapshot(): LoadSnapshot | null {
  return lastSnapshot;
}

function hostCpuPct(): { pct: number | null; snap: CpuSnap } {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const c of cpus) {
    idle += c.times.idle;
    total += c.times.user + c.times.nice + c.times.sys + c.times.idle + c.times.irq;
  }
  const snap = { idle, total };
  if (!cpuSnap) return { pct: null, snap };
  const dIdle = idle - cpuSnap.idle;
  const dTotal = total - cpuSnap.total;
  return { pct: dTotal > 0 ? Math.min(100, Math.max(0, (1 - dIdle / dTotal) * 100)) : 0, snap };
}

/** 容器 CPU：cgroup 累计使用时间差值 / (dt × 配额核数) */
function ctCpuUsagePct(dtSec: number, cores: number): { pct: number | null; snap: CpuSnap } {
  let useSec: number | null = null;
  if (detectLoadEnv().cgroupV2) {
    const stat = readText(`${CG2}/cpu.stat`);
    const m = stat?.match(/usage_usec\s+(\d+)/);
    if (m) useSec = Number(m[1]) / 1e6;
  } else {
    const u = readText("/sys/fs/cgroup/cpu/cpuacct.usage");
    if (u) useSec = Number(u) / 1e9; // ns → s
  }
  if (useSec == null) return { pct: null, snap: { idle: 0, total: 0 } };
  const snap = { idle: 0, total: useSec };
  if (!ctCpuSnap) return { pct: null, snap };
  const dUse = useSec - ctCpuSnap.total;
  if (dUse < 0 || dtSec <= 0) return { pct: null, snap };
  // 相对配额的使用率：实际用量 / (时间 × 核数)
  return { pct: Math.min(100, Math.max(0, (dUse / (dtSec * cores)) * 100)), snap };
}

/** 主机内存：Linux 优先 MemAvailable（含可回收缓存，更接近真实压力） */
function hostMemPct(): number {
  const meminfo = readText("/proc/meminfo");
  if (meminfo) {
    const total = Number(meminfo.match(/MemTotal:\s+(\d+) kB/)?.[1]);
    const avail = Number(meminfo.match(/MemAvailable:\s+(\d+) kB/)?.[1]);
    if (total > 0 && Number.isFinite(avail)) return Math.min(100, Math.max(0, ((total - avail) / total) * 100));
  }
  return Math.min(100, Math.max(0, (1 - os.freemem() / os.totalmem()) * 100));
}

/** 容器内存：docker stats 同款算法（usage - inactive_file）/ limit */
function ctMemUsagePct(): number | null {
  const limit = detectCtMemLimit();
  if (limit == null || limit <= 0) return null;
  if (detectLoadEnv().cgroupV2) {
    const cur = Number(readText(`${CG2}/memory.current`));
    const stat = readText(`${CG2}/memory.stat`) ?? "";
    const inactive = Number(stat.match(/inactive_file\s+(\d+)/)?.[1] ?? 0);
    if (!Number.isFinite(cur)) return null;
    return Math.min(100, Math.max(0, ((cur - inactive) / limit) * 100));
  }
  const cur = Number(readText("/sys/fs/cgroup/memory/memory.usage_in_bytes"));
  const stat = readText("/sys/fs/cgroup/memory/memory.stat") ?? "";
  const inactive = Number(stat.match(/total_inactive_file\s+(\d+)/)?.[1] ?? 0);
  if (!Number.isFinite(cur)) return null;
  return Math.min(100, Math.max(0, ((cur - inactive) / limit) * 100));
}

async function diskUsagePct(): Promise<{ pct: number | null; path: string }> {
  const p = process.cwd();
  try {
    const st = await fs.statfs(p);
    const total = Number(st.blocks) * Number(st.bsize);
    const free = Number(st.bavail) * Number(st.bsize);
    if (total <= 0) return { pct: null, path: p };
    return { pct: Math.min(100, Math.max(0, ((total - free) / total) * 100)), path: p };
  } catch {
    return { pct: null, path: p };
  }
}

/** IO 吞吐：容器取 cgroup io.stat（rbytes+wbytes 求和），裸机 Linux 取 /proc/self/io */
function ioBytes(): number | null {
  const env = detectLoadEnv();
  if (env.cgroupV2) {
    const stat = readText(`${CG2}/io.stat`);
    if (stat) {
      let sum = 0;
      for (const m of stat.matchAll(/rbytes=(\d+)|wbytes=(\d+)/g)) sum += Number(m[1] ?? m[2] ?? 0);
      return sum;
    }
  }
  const v1 = readText("/sys/fs/cgroup/blkio/blkio.throttle.io_service_bytes");
  if (v1) {
    let sum = 0;
    for (const line of v1.split("\n")) {
      const n = Number(line.trim().split(/\s+/).pop());
      if (Number.isFinite(n)) sum += n;
    }
    return sum;
  }
  const self = readText("/proc/self/io");
  if (self) {
    const r = Number(self.match(/rchar:\s+(\d+)/)?.[1] ?? 0);
    const w = Number(self.match(/wchar:\s+(\d+)/)?.[1] ?? 0);
    return r + w;
  }
  return null; // Windows 等：IO 监控禁用
}

/* ============================== 判定与告警 ============================== */

type LoadKind = "host_cpu" | "host_mem" | "ct_cpu" | "ct_mem" | "disk" | "io";
const KIND_LABEL: Record<LoadKind, string> = {
  host_cpu: "主机 CPU",
  host_mem: "主机内存",
  ct_cpu: "容器 CPU",
  ct_mem: "容器内存",
  disk: "磁盘",
  io: "磁盘 IO",
};

/** 连续超标计数（按采样次数） */
const breach: Record<LoadKind, number> = { host_cpu: 0, host_mem: 0, ct_cpu: 0, ct_mem: 0, disk: 0, io: 0 };
const ALERT_THROTTLE_MS = 24 * 3600 * 1000;

async function getConfigValue(key: string): Promise<string | null> {
  const row = await prismaConfig(key);
  return row;
}
async function prismaConfig(key: string): Promise<string | null> {
  const { prisma } = await import("./prisma");
  const row = await prisma.config.findUnique({ where: { key }, select: { value: true } });
  return row?.value ?? null;
}
async function setConfigValue(key: string, value: string): Promise<void> {
  const { prisma } = await import("./prisma");
  await prisma.config.upsert({ where: { key }, create: { key, value }, update: { value } });
}

async function check(
  kind: LoadKind,
  breached: boolean,
  durationSec: number,
  intervalSec: number,
  thresholdText: string,
  curText: string,
  auditExtra: Record<string, unknown>
): Promise<void> {
  if (!breached) {
    breach[kind] = 0;
    return;
  }
  breach[kind]++;
  const need = Math.max(1, Math.round(durationSec / intervalSec));
  if (breach[kind] < need) return;

  const throttleKey = `alert_load_${kind}`;
  const last = await getConfigValue(throttleKey);
  if (last && Date.now() - new Date(last).getTime() < ALERT_THROTTLE_MS) return;
  await setConfigValue(throttleKey, new Date().toISOString());

  const label = KIND_LABEL[kind];
  const subject = `【负载告警】${label}持续超标：${curText}`;
  const text =
    `${label}使用率持续超过阈值：\n\n` +
    `当前：${curText}\n阈值：${thresholdText}\n持续：已连续 ${breach[kind]} 次采样超标（约 ${Math.round(breach[kind] * intervalSec)} 秒）\n\n` +
    `请登录系统检查资源占用（容器部署时注意区分主机与容器负载）。\n本告警对同一资源 24 小时内只发送一次；回落后自动重新计数。\n` +
    `此邮件由系统看门狗自动发送。`;
  console.error(`[loadmon] ${label} 告警：${curText}`);
  await recordAudit({
    ...SYSTEM_OPERATOR,
    scope: "task",
    action: "alert",
    targetType: "服务器负载",
    targetId: kind,
    detail: { kind, label, ...auditExtra },
  }).catch(() => {});
  await sendAlertMail(subject, text, null, { kind, ...auditExtra });
}

/* ============================== 采样循环 ============================== */

/**
 * 单轮采样 + 判定（startLoadMonitor 每 5s 基础节拍调用一次，按配置间隔跳拍）。
 * 导出供测试直调。
 */
export async function sampleLoad(now = Date.now()): Promise<void> {
  const cfg = await getLoadConfig();
  if (!cfg.enabled) {
    for (const k of Object.keys(breach) as LoadKind[]) breach[k] = 0;
    return;
  }
  const env = detectLoadEnv();
  const dtSec = lastSampleAt ? (now - lastSampleAt) / 1000 : 0;
  if (dtSec > 0 && dtSec < cfg.intervalSec * 0.5) return; // 未到配置间隔，跳拍
  lastSampleAt = now;

  // ---- 主机 CPU ----
  const cpu = hostCpuPct();
  cpuSnap = cpu.snap;
  // ---- 容器 CPU ----
  let ctCpuPct: number | null = null;
  if (env.inContainer && env.ctCpuCores && env.ctCpuCores > 0 && dtSec > 0) {
    const ct = ctCpuUsagePct(dtSec, env.ctCpuCores);
    ctCpuSnap = ct.snap;
    ctCpuPct = ct.pct;
  }
  // ---- 内存 ----
  const memPct = hostMemPct();
  const ctMem = env.inContainer ? ctMemUsagePct() : null;
  // ---- 磁盘 / IO ----
  const disk = await diskUsagePct();
  const bytes = ioBytes();
  const ioMbps = bytes != null && ioSnap != null && dtSec > 0 ? Math.max(0, (bytes - ioSnap.bytes) / dtSec / (1024 * 1024)) : null;
  if (bytes != null) ioSnap = { bytes };

  lastSnapshot = {
    env,
    sampledAt: new Date(now).toISOString(),
    host: { cpuPct: firstRound ? null : cpu.pct, memPct: Math.round(memPct * 10) / 10, totalMemMB: Math.round(os.totalmem() / (1024 * 1024)) },
    container: env.inContainer ? { cpuPct: firstRound ? null : ctCpuPct, memPct: ctMem == null ? null : Math.round(ctMem * 10) / 10 } : null,
    diskPct: disk.pct == null ? null : Math.round(disk.pct * 10) / 10,
    diskPath: disk.path,
    ioMbps: ioMbps == null ? null : Math.round(ioMbps * 10) / 10,
  };

  // ---- 判定（首轮只建档，不判定） ----
  if (!firstRound && dtSec > 0) {
    const totalCores = os.cpus().length;
    await check("host_cpu", cpu.pct != null && cpu.pct >= cfg.cpuThreshold, cfg.cpuDurationSec, cfg.intervalSec,
      `≥ ${cfg.cpuThreshold}%`, `主机 CPU ${cpu.pct?.toFixed(1)}%（${totalCores} 核）`, { cpuPct: cpu.pct, cores: totalCores });
    await check("host_mem", memPct >= cfg.memThreshold, cfg.memDurationSec, cfg.intervalSec,
      `≥ ${cfg.memThreshold}%`, `主机内存 ${memPct.toFixed(1)}%（共 ${Math.round(os.totalmem() / (1024 * 1024))} MB）`, { memPct });
    if (env.inContainer && env.ctCpuCores) {
      await check("ct_cpu", ctCpuPct != null && ctCpuPct >= cfg.cpuThreshold, cfg.cpuDurationSec, cfg.intervalSec,
        `≥ ${cfg.cpuThreshold}%（配额 ${env.ctCpuCores} 核）`, `容器 CPU ${ctCpuPct?.toFixed(1)}%（配额 ${env.ctCpuCores} 核）`, { cpuPct: ctCpuPct, cores: env.ctCpuCores });
    }
    if (env.inContainer && env.ctMemLimitMB) {
      await check("ct_mem", ctMem != null && ctMem >= cfg.memThreshold, cfg.memDurationSec, cfg.intervalSec,
        `≥ ${cfg.memThreshold}%（限额 ${env.ctMemLimitMB} MB）`, `容器内存 ${ctMem?.toFixed(1)}%（限额 ${env.ctMemLimitMB} MB）`, { memPct: ctMem, limitMB: env.ctMemLimitMB });
    }
    await check("disk", disk.pct != null && disk.pct >= cfg.diskThreshold, cfg.diskDurationSec, cfg.intervalSec,
      `≥ ${cfg.diskThreshold}%`, `磁盘 ${disk.pct?.toFixed(1)}%（${disk.path}）`, { diskPct: disk.pct, path: disk.path });
    await check("io", ioMbps != null && ioMbps >= cfg.ioThresholdMbps, cfg.ioDurationSec, cfg.intervalSec,
      `≥ ${cfg.ioThresholdMbps} MB/s`, `IO 吞吐 ${ioMbps?.toFixed(1)} MB/s`, { ioMbps });
  }
  firstRound = false;
}

let started = false;
/** 启动负载采集循环（startScheduler 调用；5s 基础节拍，按配置间隔跳拍，改配置 5s 内生效） */
export function startLoadMonitor(): void {
  if (started) return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  started = true;
  const timer = setInterval(() => {
    sampleLoad().catch((e) => console.error("[loadmon] 采样失败:", e));
  }, 5_000);
  if (typeof timer.unref === "function") timer.unref();
  const env = detectLoadEnv();
  console.log(
    `[loadmon] 负载监控已启动：${env.inContainer ? `容器环境（CPU 配额 ${env.ctCpuCores ?? "无限制"} 核，内存限额 ${env.ctMemLimitMB ?? "无限制"} MB，同时监控主机）` : "主机环境"}`
  );
}
