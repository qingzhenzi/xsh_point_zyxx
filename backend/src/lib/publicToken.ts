import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { fail } from "@/lib/response";
import { prisma } from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";
import { hit } from "@/lib/ratelimit";
import { getSetting } from "@/lib/settings";

/**
 * 公示页访问令牌：访客完成一次 altcha 人机验证后签发短时 HMAC 令牌，
 * 后续公示接口凭令牌访问（避免每个请求都做一次 PoW）。
 * 无状态设计：签名 + 过期时间自校验，服务端不存会话；多实例部署同样适用。
 */

/** 令牌有效期回退默认（分钟）：组织/系统设置均未配置时使用 */
const TOKEN_TTL_MIN_DEFAULT = 30;

/** 同一 token 每分钟请求上限的兜底值（系统设置 public_token_rate_limit 可覆盖） */
const TOKEN_RATE_LIMIT_DEFAULT = 120;
const TOKEN_RATE_WINDOW_MS = 60_000;
/** 绑定值格式：新 nonce（hex/uuid）和旧 x-client-id（uuid）都满足 */
const BINDING_RE = /^[A-Za-z0-9_-]{8,128}$/;

/** 浏览器绑定值：优先新 nonce，旧页面回退 x-client-id */
export function normalizePublicBinding(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  return BINDING_RE.test(v) ? v : null;
}

export function publicBindingFromRequest(req: Request, bodyNonce?: string | null): string | null {
  return (
    normalizePublicBinding(req.headers.get("x-public-nonce")) ??
    normalizePublicBinding(bodyNonce) ??
    normalizePublicBinding(req.headers.get("x-client-id"))
  );
}

/** 绑定值只存 SHA-256 摘要，token 里不出现原始 nonce/client-id */
function bindingHash(orgId: string, binding: string): string {
  return createHash("sha256").update(`public-binding:${orgId}:${binding}`).digest("base64url");
}

/** token 的限流键：不把原始 token 写进 rate_counter */
function tokenRateKey(token: string): string {
  return `pubt:${createHash("sha256").update(token).digest("hex").slice(0, 32)}`;
}

let cachedRateLimit = 0;
let cachedRateLimitAt = 0;
async function tokenRateLimit(): Promise<number> {
  const now = Date.now();
  if (cachedRateLimit && now - cachedRateLimitAt < 30_000) return cachedRateLimit;
  try {
    const n = Number(await getSetting("public_token_rate_limit"));
    cachedRateLimit = Number.isFinite(n) && n >= 10 && n <= 600 ? Math.floor(n) : TOKEN_RATE_LIMIT_DEFAULT;
  } catch {
    // 设置表读取失败不拦截公示：退回默认值，保持可用性
    cachedRateLimit = TOKEN_RATE_LIMIT_DEFAULT;
  }
  cachedRateLimitAt = now;
  return cachedRateLimit;
}

/**
 * 签名密钥：与登录会话同源（SESSION_SECRET）。
 * 生产环境未配置时直接抛错（fail-closed），避免用公开的默认值签发可伪造的公示令牌。
 */
function signingKey(): string {
  const raw = process.env.SESSION_SECRET;
  if (!raw) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("SESSION_SECRET 未配置：生产环境拒绝使用默认密钥，请设置后重启");
    }
    return "dev-only-insecure-secret";
  }
  return raw;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function hmac(payload: string): string {
  return createHmac("sha256", signingKey()).update(payload).digest("base64url");
}

export interface PublicToken {
  token: string;
  /** 过期时间（ISO 字符串，前端可用于判断是否即将过期） */
  expiresAt: string;
}

/**
 * 为组织签发公示访问令牌（ttlMin：组织覆盖 > 系统设置 > 默认 30）。
 * binding 是浏览器 nonce（新页面）或 x-client-id（旧页面回退）；token 内只放摘要。
 */
export function issuePublicToken(orgId: string, ttlMin: number | null | undefined, binding: string): PublicToken {
  const b = normalizePublicBinding(binding);
  if (!b) throw new Error("缺少公示访问的浏览器绑定值");
  const min = Number.isFinite(ttlMin) && (ttlMin as number) > 0 ? Math.floor(ttlMin as number) : TOKEN_TTL_MIN_DEFAULT;
  const exp = Date.now() + min * 60_000;
  const payload = b64url(JSON.stringify({ orgId, exp, n: bindingHash(orgId, b) }));
  return { token: `${payload}.${hmac(payload)}`, expiresAt: new Date(exp).toISOString() };
}

/** 校验令牌：签名、有效期、组织、浏览器绑定均需通过 */
export function verifyPublicToken(orgId: string, token: string | null | undefined, binding: string | null | undefined): boolean {
  if (!token) return false;
  const b = normalizePublicBinding(binding);
  if (!b) return false;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const sig = Buffer.from(token.slice(dot + 1));
  const expect = Buffer.from(hmac(payload));
  if (sig.length !== expect.length || !timingSafeEqual(sig, expect)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { orgId?: string; exp?: number; n?: string };
    if (data.orgId !== orgId || typeof data.exp !== "number" || data.exp <= Date.now()) return false;
    if (!data.n) return false;
    const want = Buffer.from(bindingHash(orgId, b));
    const got = Buffer.from(data.n);
    return got.length === want.length && timingSafeEqual(got, want);
  } catch {
    return false;
  }
}

/**
 * 登录成员放行判定：当前请求携带有效会话且用户属于该组织（成员绑定或组织用户）。
 * 用于「登录后即使组织未开放公示也可查看」：跳过 altcha 令牌门与 publicStats 开关。
 */
export async function isOrgAuthenticatedUser(orgId: string): Promise<boolean> {
  const user = await getSessionUser();
  if (!user) return false;
  const [member, orgUser] = await Promise.all([
    prisma.orgMember.findFirst({ where: { orgId, userId: user.id, active: true }, select: { id: true } }),
    prisma.orgUser.findFirst({ where: { orgId, userId: user.id }, select: { id: true } }),
  ]);
  return !!(member || orgUser);
}

/**
 * 公示接口防刷门卫：令牌有效返回 null（放行），否则返回 401 响应。
 * 前端收到 401 后展示 altcha 验证，凭 payload 换取令牌后重试。
 */
export async function publicAccessGuard(req: Request, orgId: string): Promise<Response | null> {
  const token = req.headers.get("x-public-token") || "";
  const binding = publicBindingFromRequest(req);
  if (!verifyPublicToken(orgId, token, binding)) {
    // 401 + 提示语：前端拦截器据此弹出人机验证
    return fail("请先完成人机验证", 401);
  }
  // 除 per-IP 限流外，再按 token 独立限流：防一个 token 被多人共享/脚本狂刷
  const limit = await tokenRateLimit();
  if (!(await hit(tokenRateKey(token), limit, TOKEN_RATE_WINDOW_MS))) {
    return fail("请求过于频繁，请稍后再试", 429);
  }
  return null;
}
