/**
 * AI 模型设置（本机 localStorage）。
 *
 * 默认纯本机：Chrome/Edge 端侧模型 → 本地规则 → 本机 OCR。
 * 可选外部 OpenAI 兼容接口（DeepSeek / Ollama / vLLM 等），
 * 但外部模式会把用户文字/图片发送到配置的地址，设置页会明确提示。
 *
 * 安全约定：
 * - 只允许 https，或 http://localhost / 127.0.0.1（本机 Ollama）；
 * - 拒绝 URL 内嵌账号密码；
 * - API Key 只存本机 localStorage，不写日志、不进对话历史；
 * - 所有请求只发往用户显式配置的 Base URL。
 */

import type { SpeechProviderId } from "./speech/types";

export type AgentModelMode = "auto" | "device" | "external" | "rules";

export interface ExternalModelConfig {
  enabled: boolean;
  /** 例如 https://api.deepseek.com/v1 或 http://localhost:11434/v1 */
  baseUrl: string;
  /** 可空（Ollama 等本机服务） */
  apiKey: string;
  /** 例如 deepseek-chat / gpt-4o-mini / qwen2.5:7b */
  model: string;
  /** 接口是否支持图片输入；不支持时图片走本机 OCR，再把文字交给外部模型 */
  supportsVision: boolean;
  temperature: number;
}

export interface AgentModelSettings {
  mode: AgentModelMode;
  external: ExternalModelConfig;
  /** 语音识别 Provider：浏览器原生或阿里云（后端需配置） */
  speechProvider: SpeechProviderId;
  /** 阿里云模型项目 id（对应后端 ALIYUN_ASR_PROFILES 的 id；空 = 默认项目） */
  aliyunProfile: string;
}

const STORAGE_KEY = "m:agent:model";
const DEFAULT_SETTINGS: AgentModelSettings = {
  mode: "auto",
  external: {
    enabled: false,
    baseUrl: "",
    apiKey: "",
    model: "",
    supportsVision: false,
    temperature: 0.2,
  },
  speechProvider: "browser",
  aliyunProfile: "",
};

export function defaultModelSettings(): AgentModelSettings {
  return JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as AgentModelSettings;
}

/** 读取设置；损坏/旧版本字段自动回退，绝不因为坏 JSON 让助手打不开 */
export function loadModelSettings(): AgentModelSettings {
  if (typeof localStorage === "undefined") return defaultModelSettings();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultModelSettings();
    const parsed = JSON.parse(raw) as Partial<AgentModelSettings>;
    const mode = ["auto", "device", "external", "rules"].includes(String(parsed.mode))
      ? (parsed.mode as AgentModelMode)
      : "auto";
    const ext = (parsed.external ?? {}) as Partial<ExternalModelConfig>;
    return {
      mode,
      speechProvider: parsed.speechProvider === "aliyun" ? "aliyun" : "browser",
      aliyunProfile: String(parsed.aliyunProfile ?? ""),
      external: {
        enabled: !!ext.enabled,
        baseUrl: String(ext.baseUrl ?? "").trim(),
        apiKey: String(ext.apiKey ?? ""),
        model: String(ext.model ?? "").trim(),
        supportsVision: !!ext.supportsVision,
        temperature: clampTemperature(Number(ext.temperature ?? 0.2)),
      },
    };
  } catch {
    return defaultModelSettings();
  }
}

export function saveModelSettings(settings: AgentModelSettings): void {
  if (typeof localStorage === "undefined") return;
  const normalized: AgentModelSettings = {
    mode: settings.mode,
    speechProvider: settings.speechProvider === "aliyun" ? "aliyun" : "browser",
    aliyunProfile: String(settings.aliyunProfile ?? "").trim(),
    external: {
      ...settings.external,
      baseUrl: normalizeBaseUrl(settings.external.baseUrl),
      apiKey: settings.external.apiKey.trim(),
      model: settings.external.model.trim(),
      temperature: clampTemperature(Number(settings.external.temperature)),
    },
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
}

export function clearExternalConfig(settings: AgentModelSettings): AgentModelSettings {
  return {
    ...settings,
    external: {
      ...defaultModelSettings().external,
      enabled: false,
    },
  };
}

function clampTemperature(n: number): number {
  if (!Number.isFinite(n)) return 0.2;
  return Math.max(0, Math.min(1.5, n));
}

/** 去掉末尾斜杠；保留路径（如 /v1） */
export function normalizeBaseUrl(input: string): string {
  return String(input ?? "").trim().replace(/\/+$/, "");
}

/** 兼容用户填 https://host/v1 或直接填 .../chat/completions */
export function chatEndpoint(baseUrl: string): string {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) return "";
  if (/\/chat\/completions$/i.test(base)) return base;
  return `${base}/chat/completions`;
}

export function isExternalConfigured(config: ExternalModelConfig): boolean {
  return !!config.enabled && !!normalizeBaseUrl(config.baseUrl) && !!config.model.trim();
}

export function validateExternalConfig(config: ExternalModelConfig): string[] {
  const errors: string[] = [];
  const base = normalizeBaseUrl(config.baseUrl);
  if (!base) errors.push("请填写 Base URL");
  else if (!isAllowedUrl(base)) errors.push("Base URL 必须是 https://，或本机 http://localhost / 127.0.0.1");
  if (!config.model.trim()) errors.push("请填写模型名");
  if (!Number.isFinite(Number(config.temperature)) || Number(config.temperature) < 0 || Number(config.temperature) > 1.5) {
    errors.push("温度需在 0 ~ 1.5 之间");
  }
  return errors;
}

function isAllowedUrl(input: string): boolean {
  try {
    const u = new URL(input);
    if (u.username || u.password) return false;
    if (u.protocol === "https:") return true;
    if (u.protocol !== "http:") return false;
    return ["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"].includes(u.hostname);
  } catch {
    return false;
  }
}

/** 只用于 UI 展示，不参与请求 */
export function maskedKey(key: string): string {
  const k = key.trim();
  if (!k) return "未填写";
  if (k.length <= 8) return "••••";
  return `${k.slice(0, 4)}••••${k.slice(-4)}`;
}
