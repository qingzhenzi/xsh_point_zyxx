import { createChallenge, verifySolution, sha } from "altcha/lib";
import { prisma } from "@/lib/prisma";
import { getSetting } from "@/lib/settings";

/** 可选摘要算法与各默认值（widget worker 注册表仅支持标准名：SHA-256/SHA-384/SHA-512） */
type AltchaAlgorithm = "SHA-256" | "SHA-384" | "SHA-512";
const DEFAULTS = { algorithm: "SHA-256" as AltchaAlgorithm, cost: 100, difficulty: 3, ttlMin: 10 };

/**
 * 强度模型：实际强度 = 难度（试探次数，×16/级） × 成本（每次试探的级联摘要轮数）。
 * 默认 难度3×成本5 ≈ 2 万次摘要（旧默认成本 1 仅 ≈ 4 千次），桌面浏览器约 1-3s（手机 5-10s）。
 * 强度来源：组织覆盖（公示页，仅难度）> 系统设置 > 默认值。
 */
function normalizeDifficulty(n: number): number | null {
  return Number.isFinite(n) && n >= 1 && n <= 5 ? Math.floor(n) : null;
}

/** 算法规范化：兼容 "pbkdf2/sha-512" 写法（仅取摘要部分）；非法值返回 null（回退默认） */
function normalizeAlgorithm(raw: string | null | undefined): AltchaAlgorithm | null {
  if (!raw) return null;
  const s = String(raw).trim().toUpperCase().replace(/^PBKDF2\//, "");
  return s === "SHA-384" || s === "SHA-512" || s === "SHA-256" ? (s as AltchaAlgorithm) : null;
}

function normalizeCost(n: number): number | null {
  return Number.isFinite(n) && n >= 1 && n <= 1000 ? Math.floor(n) : null;
}

function normalizeTtlMin(n: number): number | null {
  return Number.isFinite(n) && n >= 1 && n <= 60 ? Math.floor(n) : null;
}

/** 读取全部挑战参数（系统设置 KV，未配置回退默认；组织覆盖仅作用于难度） */
async function getChallengeParams(orgOverride?: number | null) {
  const [rawAlg, rawCost, rawDifficulty, rawTtl] = await Promise.all([
    getSetting("altcha_algorithm"),
    getSetting("altcha_cost"),
    getSetting("altcha_difficulty"),
    getSetting("altcha_ttl_min"),
  ]);
  const org = normalizeDifficulty(Number(orgOverride));
  return {
    algorithm: normalizeAlgorithm(rawAlg) ?? DEFAULTS.algorithm,
    cost: normalizeCost(Number(rawCost)) ?? DEFAULTS.cost,
    difficulty: org !== null ? org : normalizeDifficulty(Number(rawDifficulty)) ?? DEFAULTS.difficulty,
    ttlMs: (normalizeTtlMin(Number(rawTtl)) ?? DEFAULTS.ttlMin) * 60_000,
  };
}

/** 人机验证密钥：优先系统设置（数据库），回退环境变量 */
export async function getAltchaHmacKey(): Promise<string> {
  const fromDb = await getSetting("altcha_hmac_key");
  return fromDb || process.env.ALTCHA_HMAC_KEY || "";
}

/**
 * 创建 challenge（供前端 altcha-widget 通过 challengeurl 获取）：算法/成本/难度/有效期全部由系统设置动态决定。
 * challenge 参数自描述（随挑战下发），浏览器端自动适配；验证端不依赖本地配置，动态调整向后兼容。
 * @param orgStrengthOverride 组织级难度覆盖（公示页场景传入 org.altchaStrength；null/undefined = 跟随系统设置）
 */
export async function createAltchaChallenge(orgStrengthOverride?: number | null) {
  const hmacKey = await getAltchaHmacKey();
  if (!hmacKey) return null;

  const { algorithm, cost, difficulty, ttlMs } = await getChallengeParams(orgStrengthOverride);
  return createChallenge({
    algorithm,
    cost,
    keyPrefix: "0".repeat(difficulty),
    expiresAt: new Date(Date.now() + ttlMs),
    deriveKey: sha.deriveKey,
    hmacSignatureSecret: hmacKey,
  });
}

/**
 * 校验前端 altcha-widget 提交的 payload（base64 编码的 { challenge, solution }）。
 * challenge 参数自描述（算法/成本/前缀随挑战下发），验证端无需同步任何本地配置。
 * 开发环境未设置 ALTCHA_HMAC_KEY 时跳过校验（仅打印警告）。
 */
export async function verifyAltcha(payloadRaw: string | null | undefined): Promise<boolean> {
  const hmacKey = await getAltchaHmacKey();

  if (!hmacKey) {
    // fail-closed：生产环境缺密钥时拒绝放行（默认值在公开仓库里不是秘密）
    if (process.env.NODE_ENV === "production") {
      console.error("[altcha] 生产环境未配置 ALTCHA_HMAC_KEY，拒绝通过人机校验");
      return false;
    }
    console.warn("[altcha] ALTCHA_HMAC_KEY 未配置，开发环境跳过校验");
    return true;
  }

  if (!payloadRaw) return false;

  try {
    const payload = JSON.parse(
      Buffer.from(payloadRaw, "base64").toString("utf8")
    ) as {
      challenge?: { parameters: Record<string, unknown>; signature?: string };
      solution?: { counter: number; derivedKey: string; time?: number };
    };

    if (!payload.challenge || !payload.solution) return false;

    const fingerprint = `${payload.challenge.signature ?? ""}:${payload.solution.counter}:${payload.solution.derivedKey}`;

    const result = await verifySolution({
      challenge: payload.challenge as never,
      solution: payload.solution as never,
      hmacSignatureSecret: hmacKey,
      deriveKey: sha.deriveKey,
    });

    if (result.verified !== true) return false;

    // 一次性消费（验证通过后）：DB 原子计数，多实例/并发下同一 solution 只有一个通过（防重放）
    if (!(await consumeSolution(fingerprint))) return false;
    return true;
  } catch (e) {
    console.error("[altcha] 校验失败", e);
    return false;
  }
}

/**
 * 原子消费 solution 指纹（防重放，多实例安全）：返回 true 表示首次使用。
 * 利用 RateCounter 表单条 INSERT ON CONFLICT 计数；DB 故障时放行（fail-open，
 * 重放防线是补充性的，主防线是 HMAC 签名 + TTL + PoW 成本）。
 */
async function consumeSolution(fingerprint: string): Promise<boolean> {
  try {
    const rows = await prisma.$queryRaw<{ count: number }[]>`
      INSERT INTO "rate_counter" ("key", "window", "count", "updated_at")
      VALUES (${"ac:" + fingerprint}, 1, 1, now())
      ON CONFLICT ("key") DO UPDATE SET "count" = "rate_counter"."count" + 1, "updated_at" = now()
      RETURNING "count"`;
    return Number(rows[0]?.count ?? 1) === 1;
  } catch (e) {
    console.error("[altcha] 重放检查失败，放行（fail-open）", e);
    return true;
  }
}
