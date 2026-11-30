import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";

const SESSION_COOKIE = "session";
const SESSION_MAX_AGE = 60 * 60 * 24 * 7; // 7 天

/**
 * 会话签名密钥。生产环境未配置 SESSION_SECRET 时**直接抛错**（fail-closed）：
 * 公开仓库里默认值不是秘密，继续用默认值等于允许任何人伪造会话。
 */
function sessionSecret(): Uint8Array {
  const raw = process.env.SESSION_SECRET;
  if (!raw) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("SESSION_SECRET 未配置：生产环境拒绝使用默认密钥，请设置后重启");
    }
    return new TextEncoder().encode("dev-only-insecure-secret");
  }
  return new TextEncoder().encode(raw);
}

export type SessionPayload = {
  userId: string;
  prems: string;
  /** 会话版本：与 user.tokenVersion 比对，改密/重置后旧 token 失效（缺失时按 0，兼容旧 token） */
  tokenVersion?: number;
};

export async function createSessionToken(payload: SessionPayload): Promise<string> {
  return new SignJWT({ ...payload })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_MAX_AGE}s`)
    .sign(sessionSecret());
}

export async function verifySessionToken(token: string): Promise<SessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, sessionSecret());
    if (typeof payload.userId !== "string") return null;
    return {
      userId: payload.userId,
      prems: typeof payload.prems === "string" ? payload.prems : "user",
      tokenVersion: typeof payload.tokenVersion === "number" ? payload.tokenVersion : undefined,
    };
  } catch {
    return null;
  }
}

export async function setSessionCookie(token: string) {
  const store = await cookies();
  store.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE,
  });
}

export async function clearSessionCookie() {
  const store = await cookies();
  store.delete(SESSION_COOKIE);
}

export { SESSION_COOKIE, SESSION_MAX_AGE };
