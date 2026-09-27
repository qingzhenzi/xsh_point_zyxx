// 与 loadmon.ts 相同的解析逻辑，在真实容器内验证
import { readFileSync, existsSync } from "node:fs";
const read = (p) => { try { return readFileSync(p, "utf-8").trim(); } catch { return null; } };
const CG = "/sys/fs/cgroup";
const v2 = existsSync(`${CG}/cpu.max`);
console.log("cgroup v2:", v2);
console.log("inContainer:", existsSync("/.dockerenv"));

// CPU 配额
let cores = null;
if (v2) {
  const [q, p] = (read(`${CG}/cpu.max`) ?? "max 100000").split(/\s+/);
  if (q !== "max") cores = Number(q) / (Number(p) || 100000);
} else {
  const q = Number(read("/sys/fs/cgroup/cpu/cpu.cfs_quota_us"));
  const p = Number(read("/sys/fs/cgroup/cpu/cpu.cfs_period_us"));
  if (q > 0 && p > 0) cores = q / p;
}
console.log("ctCpuCores:", cores);

// 内存限额
let memMax = null;
if (v2) { const n = Number(read(`${CG}/memory.max`)); if (n > 0 && n < Number.MAX_SAFE_INTEGER) memMax = n; }
else { const n = Number(read("/sys/fs/cgroup/memory/memory.limit_in_bytes")); if (n > 0 && n < Number.MAX_SAFE_INTEGER) memMax = n; }
console.log("ctMemLimitMB:", memMax == null ? null : Math.round(memMax / 1048576));

// 内存使用率（docker stats 同款：usage - inactive_file）
if (v2) {
  const cur = Number(read(`${CG}/memory.current`));
  const stat = read(`${CG}/memory.stat`) ?? "";
  const inactive = Number(stat.match(/inactive_file\s+(\d+)/)?.[1] ?? 0);
  console.log("ctMemPct:", memMax ? (((cur - inactive) / memMax) * 100).toFixed(1) : "?");
} else {
  const cur = Number(read("/sys/fs/cgroup/memory/memory.usage_in_bytes"));
  const stat = read("/sys/fs/cgroup/memory/memory.stat") ?? "";
  const inactive = Number(stat.match(/total_inactive_file\s+(\d+)/)?.[1] ?? 0);
  console.log("ctMemPct:", memMax ? (((cur - inactive) / memMax) * 100).toFixed(1) : "?");
}

// CPU 使用率（相对配额）：usage 差值 / (dt × 核数)
const u1 = v2 ? Number(read(`${CG}/cpu.stat`)?.match(/usage_usec\s+(\d+)/)?.[1]) / 1e6 : Number(read("/sys/fs/cgroup/cpu/cpuacct.usage")) / 1e9;
await new Promise((r) => setTimeout(r, 2000));
const u2 = v2 ? Number(read(`${CG}/cpu.stat`)?.match(/usage_usec\s+(\d+)/)?.[1]) / 1e6 : Number(read("/sys/fs/cgroup/cpu/cpuacct.usage")) / 1e9;
// 烧 CPU 1 核
const end = Date.now() + 1500;
const worker = setInterval(() => { if (Date.now() > end) clearInterval(worker); }, 1);
let spin = 0; const t0 = Date.now();
while (Date.now() - t0 < 1500) { spin++; }
const u3 = v2 ? Number(read(`${CG}/cpu.stat`)?.match(/usage_usec\s+(\d+)/)?.[1]) / 1e6 : Number(read("/sys/fs/cgroup/cpu/cpuacct.usage")) / 1e9;
const dt = (Date.now() - t0) / 1000;
console.log("ctCpuPct(1核占用→约%d%%):", Math.round(100 / (cores ?? 1)), ((u3 - u2) / (dt * (cores ?? 1)) * 100).toFixed(1));

// IO
if (v2) {
  const stat = read(`${CG}/io.stat`);
  let sum = 0;
  for (const m of (stat ?? "").matchAll(/rbytes=(\d+)|wbytes=(\d+)/g)) sum += Number(m[1] ?? m[2] ?? 0);
  console.log("ioBytes:", sum);
}
