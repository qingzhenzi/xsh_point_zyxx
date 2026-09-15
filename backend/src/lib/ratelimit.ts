/**
 * 简易内存滑动窗口限流（单实例部署足够；多实例请换 Redis）。
 * hit(key, limit, windowMs)：窗口内第 limit+1 次起返回 false。
 */
const buckets = new Map<string, number[]>();

/** 周期清理，防 Map 无限膨胀 */
let lastSweep = Date.now();
function sweep(now: number) {
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  for (const [k, arr] of buckets) {
    const alive = arr.filter((t) => now - t < 600_000);
    if (alive.length === 0) buckets.delete(k);
    else buckets.set(k, alive);
  }
}

export function hit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  sweep(now);
  const arr = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= limit) {
    buckets.set(key, arr);
    return false;
  }
  arr.push(now);
  buckets.set(key, arr);
  return true;
}

/** 从请求头提取客户端 IP（反代场景取 x-forwarded-for 首段） */
export function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return req.headers.get("x-real-ip") ?? "unknown";
}
