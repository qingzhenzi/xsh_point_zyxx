import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError, zodMessage } from "@/lib/response";

/**
 * 服务端大模型代理（OpenAI 兼容）。
 *
 * 目的：前端不再保存/传输用户的 DeepSeek Key，所有租户共用部署环境变量里的 Key。
 * 安全约束：
 * - 必须登录；
 * - 只允许固定的后端 Base URL（不接受客户端传 URL）；
 * - 限制 system/user 长度、max_tokens、温度；
 * - 每用户每分钟限流（进程内滑窗，单实例部署足够；多实例需换 Redis/DB）。
 *
 * 不记录 system/user 内容（可能含组织成员姓名）。
 */

const timeoutEnv = Number(process.env.AI_TIMEOUT_MS);
const AI_TIMEOUT_MS = Number.isFinite(timeoutEnv) && timeoutEnv >= 5_000 ? timeoutEnv : 90_000;
const AI_MODEL = process.env.AI_MODEL || "deepseek-chat";
const AI_BASE_URL = (process.env.AI_BASE_URL || "https://api.deepseek.com/v1").trim().replace(/\/+$/, "");
const rateEnv = Number(process.env.AI_RATE_LIMIT_PER_MIN);
const rateLimitPerMin = Number.isFinite(rateEnv) && rateEnv >= 1 ? Math.floor(rateEnv) : 20;

const bodySchema = z.object({
  system: z.string().min(1, "缺少 system prompt").max(30_000, "system prompt 过长"),
  user: z.string().min(1, "缺少用户输入").max(40_000, "用户输入过长"),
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
  // 简单清理，避免长期运行 map 无限增长
  if (buckets.size > 2000) {
    for (const [k, v] of buckets) {
      if (!v.some((t) => t > cutoff)) buckets.delete(k);
    }
  }
  return true;
}

function endpoint(): string {
  return /\/chat\/completions$/i.test(AI_BASE_URL) ? AI_BASE_URL : `${AI_BASE_URL}/chat/completions`;
}

interface ChatResponse {
  choices?: { message?: { content?: string | { type?: string; text?: string }[] } }[];
  usage?: unknown;
  error?: { message?: string };
}

function completionText(json: ChatResponse | null): string {
  const content = json?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((p) => (typeof p === "string" ? p : p?.text ?? "")).filter(Boolean).join("\n");
  }
  return "";
}

function upstreamMessage(status: number, json: ChatResponse | null): string {
  switch (status) {
    case 401:
    case 403:
      return "后端 AI Key 鉴权失败，请检查 AI_API_KEY";
    case 404:
      return "AI 接口不存在，请检查 AI_BASE_URL";
    case 429:
      return "AI 服务限流或额度不足，请稍后重试";
    default:
      return `AI 服务返回 HTTP ${status}${json?.error?.message ? `：${json.error.message.slice(0, 160)}` : ""}`;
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
    const { system, user, temperature, maxTokens } = parsed.data;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
    try {
      const payload: Record<string, unknown> = {
        model: AI_MODEL,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        temperature: temperature ?? 0.1,
        max_tokens: maxTokens ?? 1400,
        response_format: { type: "json_object" },
      };
      let res = await fetch(endpoint(), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.AI_API_KEY}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      let text = await res.text();
      let json: ChatResponse | null = null;
      try {
        json = JSON.parse(text) as ChatResponse;
      } catch {
        /* 非 JSON 错误页 */
      }
      // 兼容不支持 response_format 的 OpenAI 兼容服务
      if (res.status === 400 && /response_format|json_object/i.test(text)) {
        delete payload.response_format;
        res = await fetch(endpoint(), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${process.env.AI_API_KEY}`,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        text = await res.text();
        try {
          json = JSON.parse(text) as ChatResponse;
        } catch {
          json = null;
        }
      }
      if (!res.ok) {
        console.warn(`[api:ai-plan] upstream ${res.status}`);
        return fail(upstreamMessage(res.status, json), res.status === 429 ? 429 : 502);
      }
      const content = completionText(json);
      if (!content) return fail("AI 返回了空内容", 502);
      return ok({ content, model: AI_MODEL, usage: json?.usage ?? null });
    } catch (e) {
      if ((e as { name?: string })?.name === "AbortError") {
        return fail("AI 请求超时，请稍后重试", 504);
      }
      console.warn("[api:ai-plan] upstream network error");
      return fail("无法连接 AI 服务，请检查网络或 AI_BASE_URL", 502);
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    return handleError(e, "ai/plan");
  }
}
