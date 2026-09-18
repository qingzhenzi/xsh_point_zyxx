/**
 * 简易内存滑动窗口限流（单实例部署足够；多实例请换 Redis）。
 * hit(key, limit, windowMs)：窗口内第 limit+1 次起返回 false。
 * bump/count：只计数不拒绝（用于失败导向限流）；hitUndo：成功后退还一次额度；resetBucket：清空。
 */
const buckets = new Map<string, number[]>();

/** 周期清理，防 Map 无限膨胀（保留窗口取最大限流窗口 30 分钟） */
let lastSweep = Date.now();
function sweep(now: number) {
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  for (const [k, arr] of buckets) {
    const alive = arr.filter((t) => now - t < 1_800_000);
    if (alive.length === 0) buckets.delete(k);
    else buckets.set(k, alive);
  }
}

function push(key: string, now: number) {
  const arr = buckets.get(key) ?? [];
  arr.push(now);
  buckets.set(key, arr);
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

/** 只计数不拒绝（失败导向限流用） */
export function bump(key: string): void {
  const now = Date.now();
  sweep(now);
  push(key, now);
}

/** 窗口内已计数次数 */
export function count(key: string, windowMs: number): number {
  const now = Date.now();
  return (buckets.get(key) ?? []).filter((t) => now - t < windowMs).length;
}

/** 退还最近一次计数（登录成功后调用，避免正常多人共用出口 IP 被误伤） */
export function hitUndo(key: string): void {
  const arr = buckets.get(key);
  if (arr?.length) {
    arr.pop();
    if (!arr.length) buckets.delete(key);
  }
}

/** 清空某个桶（如登录成功后重置失败计数） */
export function resetBucket(key: string): void {
  buckets.delete(key);
}

/**
 * 从请求头提取客户端 IP。
 * 优先 x-real-ip：反代（nginx）会用 $remote_addr 覆盖它，客户端无法伪造；
 * x-forwarded-for 首段可被客户端伪造（反代追加模式），仅作回退。
 */
export function clientIp(req: Request): string {
  const real = req.headers.get("x-real-ip");
  if (real) return real.trim();
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim();
  return "unknown";
}

/**
 * 公开接口守卫（免登录接口防刷）：同 IP 每分钟 300 次（正常一群人共用出口 IP 浏览公示页也够），
 * 超出返回 429 响应，否则返回 null 放行。
 * 用法：const blocked = guardPublic(req); if (blocked) return blocked;
 */
export function guardPublic(req: Request): Response | null {
  if (hit(`pub:${clientIp(req)}`, 300, 60_000)) return null;
  return Response.json({ ok: false, error: "请求过于频繁，请稍后再试" }, { status: 429 });
}
