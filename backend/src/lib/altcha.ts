import { createChallenge, verifySolution, sha } from "altcha/lib";
import { getSetting } from "@/lib/settings";

const ALGORITHM = "SHA-256";
/** challenge 有效期（毫秒）：过期后 verifySolution 自动拒绝，限制重放窗口 */
const CHALLENGE_TTL_MS = 10 * 60_000;

/** 已消费的 solution 指纹（防同一 challenge 窗口内重放） */
const usedSolutions = new Set<string>();
let lastSweep = Date.now();
function markUsed(fingerprint: string) {
  const now = Date.now();
  if (now - lastSweep > 60_000) {
    // 周期性重建，防止无限膨胀（TTL 10 分钟内最多积压窗口内提交量，量级可控）
    usedSolutions.clear();
    lastSweep = now;
  }
  usedSolutions.add(fingerprint);
}
function isUsed(fingerprint: string) {
  return usedSolutions.has(fingerprint);
}

/** PoW 难度（keyPrefix 字节数）：1 = 平均 256 次哈希（几乎无门槛），2 = 平均 6.5 万次，3 = 平均 1600 万次（真机数秒，默认） */
async function getDifficulty(): Promise<number> {
  const raw = await getSetting("altcha_difficulty");
  const n = Number(raw);
  return n >= 1 && n <= 3 ? Math.floor(n) : 3;
}

/** 人机验证密钥：优先系统设置（数据库），回退环境变量 */
export async function getAltchaHmacKey(): Promise<string> {
  const fromDb = await getSetting("altcha_hmac_key");
  return fromDb || process.env.ALTCHA_HMAC_KEY || "";
}

/** 创建 challenge（供前端 altcha-widget 通过 challengeurl 获取）：带 10 分钟有效期 + 可配置难度 */
export async function createAltchaChallenge() {
  const hmacKey = await getAltchaHmacKey();
  if (!hmacKey) return null;

  const difficulty = await getDifficulty();
  return createChallenge({
    algorithm: ALGORITHM,
    cost: 1,
    keyPrefix: "0".repeat(difficulty),
    expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS),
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

    // 一次性消费：同一 solution 只能用一次（ challenge 指纹 = 挑战签名 + 解值）
    const fingerprint = `${payload.challenge.signature ?? ""}:${payload.solution.counter}:${payload.solution.derivedKey}`;
    if (isUsed(fingerprint)) return false;

    const result = await verifySolution({
      challenge: payload.challenge as never,
      solution: payload.solution as never,
      hmacSignatureSecret: hmacKey,
      deriveKey: sha.deriveKey,
    });

    if (result.verified !== true) return false;
    markUsed(fingerprint);
    return true;
  } catch (e) {
    console.error("[altcha] 校验失败", e);
    return false;
  }
}
