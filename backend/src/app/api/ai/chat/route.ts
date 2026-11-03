import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError, zodMessage } from "@/lib/response";

/**
 * 带工具的聊天代理（OpenAI 兼容）。
 *
 * 客户端把 messages + tools 发来；后端带 AI_API_KEY 调模型，把 assistant 的
 * content/tool_calls 原样返回。工具本身由客户端执行（复用登录态与业务 API 权限），
 * 后端不执行任何业务写操作。
 *
 * 安全约束：登录、固定 Base URL、长度/工具数量限制、每用户限流、不记录消息内容。
 */

const timeoutEnv = Number(process.env.AI_TIMEOUT_MS);
const AI_TIMEOUT_MS = Number.isFinite(timeoutEnv) && timeoutEnv >= 5_000 ? timeoutEnv : 90_000;
const AI_MODEL = process.env.AI_MODEL || "deepseek-chat";
const AI_BASE_URL = (process.env.AI_BASE_URL || "https://api.deepseek.com/v1").trim().replace(/\/+$/, "");
const rateEnv = Number(process.env.AI_RATE_LIMIT_PER_MIN);
const rateLimitPerMin = Number.isFinite(rateEnv) && rateEnv >= 1 ? Math.floor(rateEnv) : 60;

const toolCallSchema = z.object({
  id: z.string().min(1).max(200),
  type: z.literal("function"),
  function: z.object({
    name: z.string().min(1).max(100),
    arguments: z.string().max(10_000),
  }),
});

const messageSchema = z.object({
  role: z.enum(["system", "user", "assistant", "tool"]),
  content: z.string().max(40_000).nullish(),
  tool_calls: z.array(toolCallSchema).max(8).optional(),
  tool_call_id: z.string().max(200).optional(),
});

/**
 * 上限必须能容纳「一次工具循环」：
 * - 工具：前端 registries 已扩到 30 个左右（全权限用户可见全部只读工具），
 *   上限比实际数量留出余量，否则会 400 拒绝整轮对话；
 * - 消息：最多 5 轮工具循环，每轮 = assistant(tool_calls) + 每条工具结果，
 *   最坏情况 2 + 5×(1+8) 条，14 条远远不够。
 */
const MAX_TOOL_DEFS = 40;
const MAX_MESSAGES = 60;
const MAX_TOOLS_JSON = 80_000;

const bodySchema = z.object({
  messages: z.array(messageSchema).min(1).max(MAX_MESSAGES),
  tools: z.array(z.any()).max(MAX_TOOL_DEFS).optional(),
  temperature: z.number().min(0).max(1.5).optional(),
  maxTokens: z.number().int().min(100).max(2000).optional(),
});

const buckets = new Map<string, number[]>();

function allowRequest(userId: string): boolean {
  const now = Date.now();
  const cutoff = now - 60_000;
  const list = (buckets.get(userId) ?? []).filter((t) => t > cutoff);
  if (list.length >= rateLimitPerMin) {
    buckets.set(userId, list);
    return false;
  }
  list.push(now);
  buckets.set(userId, list);
  if (buckets.size > 2000) {
    for (const [k, v] of buckets) if (!v.some((t) => t > cutoff)) buckets.delete(k);
  }
  return true;
}

function endpoint(): string {
  return /\/chat\/completions$/i.test(AI_BASE_URL) ? AI_BASE_URL : `${AI_BASE_URL}/chat/completions`;
}

function upstreamMessage(status: number, detail?: string): string {
  switch (status) {
    case 401:
    case 403:
      return "后端 AI Key 鉴权失败，请检查 AI_API_KEY";
    case 404:
      return "AI 接口不存在，请检查 AI_BASE_URL";
    case 429:
      return "AI 服务限流或额度不足，请稍后重试";
    default:
      return `AI 服务返回 HTTP ${status}${detail ? `：${detail.slice(0, 160)}` : ""}`;
  }
}

export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    if (!process.env.AI_API_KEY) {
      return fail("后端未配置 AI_API_KEY，无法使用服务端大模型", 503);
    }
    if (!allowRequest(auth.user.id)) {
      return fail(`请求过于频繁（每分钟最多 ${rateLimitPerMin} 次），请稍后重试`, 429);
    }

    const body = await req.json().catch(() => null);
    const parsed = bodySchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { messages, tools, temperature, maxTokens } = parsed.data;

    const totalChars = messages.reduce((n, m) => n + (m.content?.length ?? 0), 0);
    if (totalChars > 120_000) return fail("上下文过长，请把需求拆小一点", 400);
    if (tools && JSON.stringify(tools).length > MAX_TOOLS_JSON) return fail("工具定义过大", 400);

    const payload: Record<string, unknown> = {
      model: AI_MODEL,
      messages,
      temperature: temperature ?? 0.1,
      max_tokens: maxTokens ?? 1400,
    };
    if (tools?.length) {
      payload.tools = tools;
      payload.tool_choice = "auto";
    } else {
      payload.response_format = { type: "json_object" };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
    try {
      const res = await fetch(endpoint(), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.AI_API_KEY}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      const text = await res.text();
      let json: any = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* 非 JSON 错误页 */
      }
      if (!res.ok) {
        console.warn(`[api:ai-chat] upstream ${res.status}`);
        return fail(upstreamMessage(res.status, json?.error?.message), res.status === 429 ? 429 : 502);
      }
      const message = json?.choices?.[0]?.message;
      if (!message) return fail("AI 返回空消息", 502);
      return ok({ message, usage: json?.usage ?? null, model: AI_MODEL });
    } catch (e) {
      if ((e as { name?: string })?.name === "AbortError") {
        return fail("AI 请求超时，请稍后重试", 504);
      }
      console.warn("[api:ai-chat] upstream network error");
      return fail("无法连接 AI 服务，请检查网络或 AI_BASE_URL", 502);
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    return handleError(e, "ai/chat");
  }
}
