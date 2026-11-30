import { createHmac, timingSafeEqual } from "node:crypto";
import { fail } from "@/lib/response";
import { prisma } from "@/lib/prisma";
import { getSessionUser } from "@/lib/auth";

/**
 * 公示页访问令牌：访客完成一次 altcha 人机验证后签发短时 HMAC 令牌，
 * 后续公示接口凭令牌访问（避免每个请求都做一次 PoW）。
 * 无状态设计：签名 + 过期时间自校验，服务端不存会话；多实例部署同样适用。
 */

/** 令牌有效期回退默认（分钟）：组织/系统设置均未配置时使用 */
const TOKEN_TTL_MIN_DEFAULT = 30;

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

/** 为组织签发公示访问令牌（ttlMin：组织覆盖 > 系统设置 > 默认 30） */
export function issuePublicToken(orgId: string, ttlMin?: number | null): PublicToken {
  const min = Number.isFinite(ttlMin) && (ttlMin as number) > 0 ? Math.floor(ttlMin as number) : TOKEN_TTL_MIN_DEFAULT;
  const exp = Date.now() + min * 60_000;
  const payload = b64url(JSON.stringify({ orgId, exp }));
  return { token: `${payload}.${hmac(payload)}`, expiresAt: new Date(exp).toISOString() };
}

/** 校验令牌：签名、有效期、组织匹配均需通过 */
export function verifyPublicToken(orgId: string, token: string | null | undefined): boolean {
  if (!token) return false;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const sig = Buffer.from(token.slice(dot + 1));
  const expect = Buffer.from(hmac(payload));
  if (sig.length !== expect.length || !timingSafeEqual(sig, expect)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { orgId?: string; exp?: number };
    return data.orgId === orgId && typeof data.exp === "number" && data.exp > Date.now();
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
export function publicAccessGuard(req: Request, orgId: string): Response | null {
  const token = req.headers.get("x-public-token") || "";
  if (verifyPublicToken(orgId, token)) return null;
  // 401 + 提示语：前端拦截器据此弹出人机验证
  return fail("请先完成人机验证", 401);
}
