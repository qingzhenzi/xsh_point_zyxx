import { createChallenge, verifySolution, sha } from "altcha/lib";
import { getSetting } from "@/lib/settings";

const ALGORITHM = "SHA-256";
const COST = 1; // altcha 默认：难度由 keyPrefix("00") 控制，cost 保持 1

/** 人机验证密钥：优先系统设置（数据库），回退环境变量 */
export async function getAltchaHmacKey(): Promise<string> {
  const fromDb = await getSetting("altcha_hmac_key");
  return fromDb || process.env.ALTCHA_HMAC_KEY || "";
}

/** 创建 challenge（供前端 altcha-widget 通过 challengeurl 获取） */
export async function createAltchaChallenge() {
  const hmacKey = await getAltchaHmacKey();
  if (!hmacKey) return null;

  return createChallenge({
    algorithm: ALGORITHM,
    cost: COST,
    deriveKey: sha.deriveKey,
    hmacSignatureSecret: hmacKey,
  });
}

/**
 * 校验前端 altcha-widget 提交的 payload（base64 编码的 { challenge, solution }）。
 * 开发环境未设置 ALTCHA_HMAC_KEY 时跳过校验（仅打印警告）。
 */
export async function verifyAltcha(payloadRaw: string | null | undefined): Promise<boolean> {
  const hmacKey = await getAltchaHmacKey();

  if (!payloadRaw) {
    if (!hmacKey) {
      console.warn("[altcha] 未提交 payload 且未配置 ALTCHA_HMAC_KEY，跳过校验（仅限开发）");
      return true;
    }
    return false;
  }

  if (!hmacKey) {
    console.warn("[altcha] ALTCHA_HMAC_KEY 未配置，跳过校验（仅限开发）");
    return true;
  }

  try {
    const payload = JSON.parse(
      Buffer.from(payloadRaw, "base64").toString("utf8")
    ) as {
      challenge?: { parameters: Record<string, unknown>; signature?: string };
      solution?: { counter: number; derivedKey: string; time?: number };
    };

    if (!payload.challenge || !payload.solution) return false;

    const result = await verifySolution({
      challenge: payload.challenge as never,
      solution: payload.solution as never,
      hmacSignatureSecret: hmacKey,
      deriveKey: sha.deriveKey,
    });

    return result.verified === true;
  } catch (e) {
    console.error("[altcha] 校验失败", e);
    return false;
  }
}
