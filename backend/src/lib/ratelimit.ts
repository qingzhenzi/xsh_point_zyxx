/**
 * 多实例安全的固定窗口限流（DB 原子计数，水平扩展无需 Redis）。
 * 为什么固定窗口：单条 INSERT ON CONFLICT 原子计数，多实例并发正确；
 * 边界处瞬时吞吐最多 2×limit，对防刷场景可接受。
 * 失败策略 fail-open：DB 故障时放行——库不可用时全站本就不可用，保住可用性语义。
 * hit(key, limit, windowMs)：窗口内第 limit+1 次起返回 false。
 * bump(key, windowMs)：计数 +1 并返回窗口内次数（失败导向限流：调用方自行判断阈值）。
 * hitUndo：成功后退还一次额度；resetBucket：清空；count：只读当前窗口计数。
 */
import { isIP } from "node:net";
import { prisma } from "@/lib/prisma";

/** 过期行周期清理：最大窗口 10 分钟 + ALTCHA 重放窗口 10 分钟，统一留 31 分钟 */
const RETAIN_MS = 31 * 60_000;
let lastSweep = Date.now();

/** 进程内 60s 节流的后台清理（不阻塞请求，失败忽略） */
function maybeSweep(now: number) {
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  prisma.rateCounter
    .deleteMany({ where: { updatedAt: { lt: new Date(now - RETAIN_MS) } } })
    .catch(() => {});
}

/** 窗口号（BigInt：now/windowMs 超出 int4 范围） */
function windowOf(now: number, windowMs: number) {
  return BigInt(Math.floor(now / windowMs));
}

/**
 * 原子自增并返回窗口内计数（多实例并发下 count 精确，无丢失更新）。
 * 窗口翻新（同键跨窗口首次访问）时重置为 1。
 */
async function bumpWindow(key: string, windowMs: number): Promise<number> {
  const now = Date.now();
  maybeSweep(now);
  const window = windowOf(now, windowMs);
  const rows = await prisma.$queryRaw<{ count: number }[]>`
    INSERT INTO "rate_counter" ("key", "window", "count", "updated_at")
    VALUES (${key}, ${window}, 1, now())
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE WHEN "rate_counter"."window" = ${window} THEN "rate_counter"."count" + 1 ELSE 1 END,
      "window" = ${window},
      "updated_at" = now()
    RETURNING "count"`;
  return Number(rows[0]?.count ?? 1);
}

export async function hit(key: string, limit: number, windowMs: number): Promise<boolean> {
  try {
    return (await bumpWindow(key, windowMs)) <= limit;
  } catch (e) {
    console.error("[ratelimit] 计数失败，放行（fail-open）", e);
    return true;
  }
}

/** 失败导向限流：计数 +1 返回窗口内次数（调用方自行与阈值比较），失败不阻断主流程 */
export async function bump(key: string, windowMs: number): Promise<number> {
  try {
    return await bumpWindow(key, windowMs);
  } catch (e) {
    console.error("[ratelimit] 计数失败（fail-open）", e);
    return 0;
  }
}

/** 窗口内已计数次数（只读） */
export async function count(key: string, windowMs: number): Promise<number> {
  try {
    const window = windowOf(Date.now(), windowMs);
    const row = await prisma.rateCounter.findUnique({ where: { key }, select: { count: true, window: true } });
    return row && row.window === window ? row.count : 0;
  } catch {
    return 0;
  }
}

/** 退还最近一次计数（登录成功后调用，避免正常多人共用出口 IP 被误伤） */
export async function hitUndo(key: string): Promise<void> {
  try {
    await prisma.rateCounter.updateMany({
      where: { key, count: { gt: 0 } },
      data: { count: { decrement: 1 } },
    });
  } catch (e) {
    console.error("[ratelimit] 退还失败（忽略）", e);
  }
}

/** 清空某个桶（如登录成功后重置失败计数） */
export async function resetBucket(key: string): Promise<void> {
  try {
    await prisma.rateCounter.deleteMany({ where: { key } });
  } catch (e) {
    console.error("[ratelimit] 清空失败（忽略）", e);
  }
}

/**
 * 从请求头提取客户端 IP。
 * 优先 x-real-ip：反代（nginx）会用 $remote_addr 覆盖它，客户端无法伪造；
 * x-forwarded-for 首段可被客户端伪造（反代追加模式），仅作回退。
 */
function validIp(raw: string | null): string | null {
  if (!raw) return null;
  const value = raw.trim();
  return isIP(value) ? value : null;
}

/**
 * 从请求头提取客户端 IP。
 * 注意：这两个头只有在请求确实来自可信反代时才可信（部署上后端端口应只监听回环/内网）；
 * 这里额外校验格式，避免伪造任意字符串灌进 rate_counter。
 */
export function clientIp(req: Request): string {
  const real = validIp(req.headers.get("x-real-ip"));
  if (real) return real;
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    for (const part of xff.split(",")) {
      const ip = validIp(part);
      if (ip) return ip;
    }
  }
  return "unknown";
}

/**
 * 公开接口守卫（免登录接口防刷）：同 IP 每分钟 300 次（正常一群人共用出口 IP 浏览公示页也够），
 * 超出返回 429 响应，否则返回 null 放行。
 * 用法：const blocked = await guardPublic(req); if (blocked) return blocked;
 */
export async function guardPublic(req: Request): Promise<Response | null> {
  if (await hit(`pub:${clientIp(req)}`, 300, 60_000)) return null;
  return Response.json({ ok: false, error: "请求过于频繁，请稍后再试" }, { status: 429 });
}
