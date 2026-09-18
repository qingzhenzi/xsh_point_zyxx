import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";

const SESSION_COOKIE = "session";
const SESSION_MAX_AGE = 60 * 60 * 24 * 7; // 7 天

const secret = new TextEncoder().encode(
  process.env.SESSION_SECRET || "dev-only-insecure-secret"
);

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
    .sign(secret);
}

export async function verifySessionToken(token: string): Promise<SessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, secret);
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
