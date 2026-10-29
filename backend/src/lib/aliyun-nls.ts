import { createHmac, randomUUID } from "node:crypto";

/**
 * 阿里云智能语音交互（NLS）临时 Token + 模型项目（Profile）。
 *
 * 重要：NLS WebSocket 协议不能按请求切换模型；模型是在阿里云智能语音项目里配置的，
 * 一个 AppKey 对应一个项目/模型。因此这里用「Profile」表示一个已配置的模型项目：
 * - 只配 ALIYUN_ASR_APP_KEY 时：只有一个 default Profile，label 由 ALIYUN_ASR_MODEL_LABEL 决定；
 * - 需要多模型时：配置 ALIYUN_ASR_PROFILES JSON，把多个项目映射成可选项。
 *
 * 浏览器只拿短期 Token + AppKey，AccessKey Secret 永远留在后端。
 * 文档：https://help.aliyun.com/zh/isi/getting-started/use-http-or-https-to-obtain-an-access-token
 *
 * 环境变量：
 * - ALIYUN_ASR_ACCESS_KEY_ID / ALIYUN_ASR_ACCESS_KEY_SECRET
 * - ALIYUN_ASR_APP_KEY（默认项目 AppKey）
 * - ALIYUN_ASR_MODEL_LABEL（默认项目展示名，如 “Paraformer 实时”）
 * - ALIYUN_ASR_PROFILES（可选 JSON：[{id,label,appKey}]，支持多模型项目）
 * - ALIYUN_ASR_REGION（默认 cn-shanghai）
 * - ALIYUN_ASR_WS_URL（可选，默认 wss://nls-gateway-<region>.aliyuncs.com/ws/v1）
 */

export interface NlsProfile {
  id: string;
  label: string;
  appKey: string;
}

export interface PublicNlsProfile {
  id: string;
  label: string;
}

export interface NlsToken {
  token: string;
  /** Unix 秒 */
  expireTime: number;
  appKey: string;
  region: string;
  wsUrl: string;
  profileId: string;
  profileLabel: string;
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
const cache = new Map<string, CachedToken>();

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

function sanitizeProfile(raw: unknown, index: number): NlsProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  const appKey = String(p.appKey ?? "").trim();
  if (!appKey) return null;
  const id = String(p.id ?? `profile-${index + 1}`).trim() || `profile-${index + 1}`;
  const label = String(p.label ?? p.name ?? id).trim() || id;
  return { id, label, appKey };
}

/**
 * 读取后端配置的模型项目。
 * ALIYUN_ASR_PROFILES 格式：
 * [{"id":"paraformer","label":"Paraformer 实时","appKey":"..."},
 *  {"id":"funasr","label":"Fun-ASR 实时","appKey":"..."}]
 */
export function getNlsProfiles(): NlsProfile[] {
  const raw = process.env.ALIYUN_ASR_PROFILES?.trim();
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const list = parsed
          .map((item, i) => sanitizeProfile(item, i))
          .filter((p): p is NlsProfile => !!p);
        if (list.length) return list;
      }
    } catch {
      /* 配置错误时回退到默认 APP_KEY，避免整个语音不可用 */
    }
  }

  const appKey = process.env.ALIYUN_ASR_APP_KEY?.trim();
  if (!appKey) return [];
  return [
    {
      id: "default",
      label: process.env.ALIYUN_ASR_MODEL_LABEL?.trim() || "默认语音项目",
      appKey,
    },
  ];
}

export function getPublicNlsProfiles(): { profiles: PublicNlsProfile[]; defaultId: string } {
  const profiles = getNlsProfiles().map(({ id, label }) => ({ id, label }));
  return { profiles, defaultId: profiles[0]?.id ?? "default" };
}

function config(profileId?: string) {
  const profiles = getNlsProfiles();
  const selected = profileId ? profiles.find((p) => p.id === profileId) : profiles[0];
  if (!selected) {
    throw new Error(
      profileId ? `语音识别项目不存在：${profileId}` : "语音识别未配置：请设置 ALIYUN_ASR_APP_KEY 或 ALIYUN_ASR_PROFILES"
    );
  }
  const region = process.env.ALIYUN_ASR_REGION?.trim() || DEFAULT_REGION;
  return {
    accessKeyId: requiredEnv("ALIYUN_ASR_ACCESS_KEY_ID"),
    accessKeySecret: requiredEnv("ALIYUN_ASR_ACCESS_KEY_SECRET"),
    profile: selected,
    region,
    wsUrl:
      process.env.ALIYUN_ASR_WS_URL?.trim() || `wss://nls-gateway-${region}.aliyuncs.com/ws/v1`,
  };
}

/** 获取（并缓存）NLS 临时 Token；有效期约 24h，缓存到过期前 5 分钟 */
export async function getNlsToken(profileId?: string, force = false): Promise<NlsToken> {
  const cfg = config(profileId);
  const now = Math.floor(Date.now() / 1000);
  const cached = cache.get(cfg.profile.id);
  if (!force && cached && cached.value.expireTime > now + 300) return cached.value;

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
    appKey: cfg.profile.appKey,
    region: cfg.region,
    wsUrl: cfg.wsUrl,
    profileId: cfg.profile.id,
    profileLabel: cfg.profile.label,
  };
  cache.set(cfg.profile.id, { value });
  return value;
}

/** 供测试/排查用：不返回真实 Key */
export function aliyunAsrConfigured(): boolean {
  return !!(
    process.env.ALIYUN_ASR_ACCESS_KEY_ID?.trim() &&
    process.env.ALIYUN_ASR_ACCESS_KEY_SECRET?.trim() &&
    getNlsProfiles().length > 0
  );
}

export function clearNlsTokenCache() {
  cache.clear();
}
