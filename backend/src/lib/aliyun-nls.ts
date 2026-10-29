import { createHmac, randomUUID } from "node:crypto";

/**
 * 阿里云智能语音交互（NLS）临时 Token。
 *
 * 浏览器只拿短期 Token + AppKey，AccessKey Secret 永远留在后端。
 * 文档：https://help.aliyun.com/zh/isi/getting-started/use-http-or-https-to-obtain-an-access-token
 *
 * 环境变量：
 * - ALIYUN_ASR_ACCESS_KEY_ID / ALIYUN_ASR_ACCESS_KEY_SECRET
 * - ALIYUN_ASR_APP_KEY（智能语音项目 AppKey）
 * - ALIYUN_ASR_REGION（默认 cn-shanghai）
 * - ALIYUN_ASR_WS_URL（可选，默认 wss://nls-gateway-<region>.aliyuncs.com/ws/v1）
 */

export interface NlsToken {
  token: string;
  /** Unix 秒 */
  expireTime: number;
  appKey: string;
  region: string;
  wsUrl: string;
}

interface CachedToken {
  value: NlsToken;
}

interface NlsMetaResponse {
  Token?: { Id?: string; ExpireTime?: number };
  Code?: string;
  Message?: string;
}

const DEFAULT_REGION = "cn-shanghai";
const TOKEN_ENDPOINT = "https://nls-meta.cn-shanghai.aliyuncs.com/";
let cache: CachedToken | null = null;

/** 阿里云 POP 要求的 percentEncode：只保留 A-Za-z0-9-_.~ */
export function percentEncode(value: string): string {
  return encodeURIComponent(String(value))
    .replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%7E/g, "~");
}

/** 按参数名排序并拼成规范化查询串（不含 Signature） */
export function canonicalizeParams(params: Record<string, string>): string {
  return Object.keys(params)
    .sort()
    .map((key) => `${percentEncode(key)}=${percentEncode(params[key])}`)
    .join("&");
}

/** 计算 POP RPC 签名；独立导出便于用阿里云文档示例做离线单测 */
export function signRpcRequest(
  params: Record<string, string>,
  accessKeySecret: string,
  method = "GET",
  path = "/"
): string {
  const canonical = canonicalizeParams(params);
  const stringToSign = `${method.toUpperCase()}&${percentEncode(path)}&${percentEncode(canonical)}`;
  return createHmac("sha1", `${accessKeySecret}&`).update(stringToSign, "utf8").digest("base64");
}

function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`语音识别未配置：缺少 ${name}`);
  return value;
}

function config() {
  return {
    accessKeyId: requiredEnv("ALIYUN_ASR_ACCESS_KEY_ID"),
    accessKeySecret: requiredEnv("ALIYUN_ASR_ACCESS_KEY_SECRET"),
    appKey: requiredEnv("ALIYUN_ASR_APP_KEY"),
    region: process.env.ALIYUN_ASR_REGION?.trim() || DEFAULT_REGION,
    wsUrl:
      process.env.ALIYUN_ASR_WS_URL?.trim() ||
      `wss://nls-gateway-${process.env.ALIYUN_ASR_REGION?.trim() || DEFAULT_REGION}.aliyuncs.com/ws/v1`,
  };
}

/** 获取（并缓存）NLS 临时 Token；有效期约 24h，缓存到过期前 5 分钟 */
export async function getNlsToken(force = false): Promise<NlsToken> {
  const cfg = config();
  const now = Math.floor(Date.now() / 1000);
  if (!force && cache && cache.value.expireTime > now + 300) return cache.value;

  const params: Record<string, string> = {
    AccessKeyId: cfg.accessKeyId,
    Action: "CreateToken",
    Version: "2019-02-28",
    RegionId: cfg.region,
    Format: "JSON",
    SignatureMethod: "HMAC-SHA1",
    SignatureVersion: "1.0",
    SignatureNonce: randomUUID(),
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
  };
  const canonical = canonicalizeParams(params);
  const signature = signRpcRequest(params, cfg.accessKeySecret);
  const url = `${TOKEN_ENDPOINT}?${canonical}&Signature=${percentEncode(signature)}`;

  const res = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  const text = await res.text();
  let json: NlsMetaResponse | null = null;
  try {
    json = JSON.parse(text) as NlsMetaResponse;
  } catch {
    /* 非 JSON */
  }
  if (!res.ok) {
    const detail = json?.Message || json?.Code || text.slice(0, 160);
    throw new Error(`阿里云 Token 获取失败（HTTP ${res.status}）${detail ? `：${detail}` : ""}`);
  }
  const token = json?.Token?.Id;
  const expireTime = Number(json?.Token?.ExpireTime ?? 0);
  if (!token || !expireTime) throw new Error("阿里云 Token 响应缺少 Token.Id / ExpireTime");

  const value: NlsToken = {
    token,
    expireTime,
    appKey: cfg.appKey,
    region: cfg.region,
    wsUrl: cfg.wsUrl,
  };
  cache = { value };
  return value;
}

/** 供测试/排查用：不返回真实 Key */
export function aliyunAsrConfigured(): boolean {
  return !!(
    process.env.ALIYUN_ASR_ACCESS_KEY_ID?.trim() &&
    process.env.ALIYUN_ASR_ACCESS_KEY_SECRET?.trim() &&
    process.env.ALIYUN_ASR_APP_KEY?.trim()
  );
}

export function clearNlsTokenCache() {
  cache = null;
}
