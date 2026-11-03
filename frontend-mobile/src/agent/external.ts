import { chatEndpoint, type ExternalModelConfig } from "./settings";
import { buildUserPrompt, parseJsonObject, SYSTEM_PROMPT } from "./prompt";
import type { AgentContext, AgentHistoryTurn, RawModelPlan } from "./types";

/**
 * OpenAI 兼容接口（/chat/completions）适配。
 *
 * 这不是“默认能力”：只有用户在「AI 模型设置」里显式启用外部接口时才会调用。
 * 文字/图片会发送到用户配置的 Base URL；API Key 只放在 Authorization 头里，
 * 不写日志、不进对话历史。产出的 JSON 仍要经过 planner 校验 + 用户确认。
 */

export class ExternalApiError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "ExternalApiError";
    this.status = status;
  }
}

interface ChatMessage {
  role: "system" | "user";
  content:
    | string
    | (
        | { type: "text"; text: string }
        | { type: "image_url"; image_url: { url: string } }
      )[];
}

interface ChatCompletionResponse {
  choices?: { message?: { content?: string | { type?: string; text?: string }[] } }[];
  message?: { content?: string };
  response?: string;
  error?: { message?: string };
}

function authHeaders(config: ExternalModelConfig): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const key = config.apiKey.trim();
  if (key) headers.Authorization = `Bearer ${key}`;
  return headers;
}

async function postCompletion(
  config: ExternalModelConfig,
  body: Record<string, unknown>,
  timeoutMs: number
): Promise<{ status: number; text: string; json: ChatCompletionResponse | null }> {
  const endpoint = chatEndpoint(config.baseUrl);
  if (!endpoint) throw new ExternalApiError("未配置 Base URL");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: authHeaders(config),
      body: JSON.stringify({ model: config.model, ...body }),
      signal: controller.signal,
    });
    const text = await res.text();
    let json: ChatCompletionResponse | null = null;
    try {
      json = JSON.parse(text) as ChatCompletionResponse;
    } catch {
      /* 非 JSON 错误页 */
    }
    return { status: res.status, text, json };
  } catch (e) {
    if ((e as { name?: string })?.name === "AbortError") {
      throw new ExternalApiError("外部接口超时，请检查网络或稍后重试");
    }
    const hint =
      e instanceof TypeError
        ? "无法连接外部接口：请检查地址/网络，或接口未允许跨域（CORS）。浏览器直连需要接口返回 Access-Control-Allow-Origin；Ollama 需设置 OLLAMA_ORIGINS。"
        : `无法连接外部接口：${safeError(e)}`;
    throw new ExternalApiError(hint);
  } finally {
    clearTimeout(timer);
  }
}

function completionText(json: ChatCompletionResponse | null): string {
  const content = json?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : part?.text ?? ""))
      .filter(Boolean)
      .join("\n");
  }
  if (typeof json?.message?.content === "string") return json.message.content;
  if (typeof json?.response === "string") return json.response;
  return "";
}

function apiErrorMessage(status: number, text: string, json: ChatCompletionResponse | null): string {
  const detail = json?.error?.message || text.slice(0, 180);
  switch (status) {
    case 401:
    case 403:
      return "鉴权失败：请检查 API Key 是否有权限";
    case 404:
      return "接口不存在：请检查 Base URL 是否包含正确的 /v1 路径";
    case 429:
      return "请求过于频繁或额度不足，请稍后重试";
    default:
      return `外部接口返回 HTTP ${status}${detail ? `：${detail}` : ""}`;
  }
}

function safeError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e ?? "未知错误");
  // 避免把可能带 key 的完整 URL/请求头回显
  return msg.replace(/Bearer\s+[A-Za-z0-9._\-]+/g, "Bearer ***").slice(0, 200);
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("图片读取失败"));
    reader.readAsDataURL(blob);
  });
}

/** 生成原始 JSON 草案；失败抛 ExternalApiError，由 service 降级到本地规则 */
export async function generateExternal(
  config: ExternalModelConfig,
  ctx: AgentContext,
  text: string,
  images: Blob[],
  history: AgentHistoryTurn[],
  extraText?: string
): Promise<{ raw: RawModelPlan; text: string }> {
  const hasImages = images.length > 0 && config.supportsVision;
  const promptText = buildUserPrompt(ctx, text, history, hasImages, extraText);
  let userContent: ChatMessage["content"] = promptText;

  if (hasImages) {
    const parts: ({ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } })[] = [
      { type: "text", text: promptText },
    ];
    for (const img of images.slice(0, 3)) {
      if (img.size > 8 * 1024 * 1024) continue;
      try {
        const url = await blobToDataUrl(img);
        parts.push({ type: "image_url", image_url: { url } });
      } catch {
        /* 单张图片失败不阻塞 */
      }
    }
    if (parts.length > 1) userContent = parts;
  }

  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: userContent },
  ];

  const baseBody: Record<string, unknown> = {
    messages,
    temperature: config.temperature,
    max_tokens: 900,
  };

  let res = await postCompletion(config, { ...baseBody, response_format: { type: "json_object" } }, 90_000);
  // 一些自建/旧版本 OpenAI 兼容服务不支持 response_format，去掉后重试一次
  if ((res.status === 400 || res.status === 422) && /response_format|json_object/i.test(res.text)) {
    res = await postCompletion(config, baseBody, 90_000);
  }
  if (res.status < 200 || res.status >= 300) {
    throw new ExternalApiError(apiErrorMessage(res.status, res.text, res.json), res.status);
  }
  const output = completionText(res.json);
  if (!output) throw new ExternalApiError("外部接口返回了空内容");
  return { raw: parseJsonObject(output), text: output };
}


/**
 * 服务端大模型代理（/api/ai/plan）。
 * Key 只存在后端环境变量；前端不接触 Key，也不允许客户端指定 Base URL。
 */
export async function generateServer(
  ctx: AgentContext,
  text: string,
  history: AgentHistoryTurn[],
  extraText?: string
): Promise<{ raw: RawModelPlan; text: string }> {
  const userPrompt = buildUserPrompt(ctx, text, history, false, extraText);
  const apiBase = String(import.meta.env.VITE_API_BASE || "/api").replace(/\/+$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 120_000);
  try {
    const res = await fetch(`${apiBase}/ai/plan`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        system: SYSTEM_PROMPT,
        user: userPrompt,
        temperature: 0.1,
        maxTokens: 1400,
      }),
      signal: controller.signal,
    });
    const json = (await res.json().catch(() => null)) as
      | { ok?: boolean; data?: { content?: string }; error?: string }
      | null;
    if (!res.ok || !json?.ok) {
      throw new ExternalApiError(json?.error || `服务端模型返回 HTTP ${res.status}`, res.status);
    }
    const output = String(json.data?.content ?? "");
    if (!output) throw new ExternalApiError("服务端模型返回了空内容");
    return { raw: parseJsonObject(output), text: output };
  } catch (e) {
    if (e instanceof ExternalApiError) throw e;
    if ((e as { name?: string })?.name === "AbortError") {
      throw new ExternalApiError("服务端模型超时，请稍后重试");
    }
    throw new ExternalApiError(
      e instanceof TypeError ? "无法连接后端 AI 代理，请检查登录状态/网络" : `服务端模型调用失败：${safeError(e)}`
    );
  } finally {
    clearTimeout(timer);
  }
}

/** 设置页「测试连接」：用最小请求验证 Base URL / Key / 模型名 */
export async function testExternalConnection(config: ExternalModelConfig): Promise<{ ok: boolean; message: string }> {
  const res = await postCompletion(
    config,
    {
      messages: [
        { role: "system", content: "只回复 OK，不要输出其他内容。" },
        { role: "user", content: "ping" },
      ],
      temperature: 0,
      max_tokens: 8,
    },
    30_000
  );
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, message: apiErrorMessage(res.status, res.text, res.json) };
  }
  const content = completionText(res.json);
  return content
    ? { ok: true, message: `连接成功，模型返回：${content.slice(0, 40)}` }
    : { ok: false, message: "接口可访问，但没有返回内容" };
}
