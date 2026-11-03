import { chatEndpoint, type ExternalModelConfig } from "./settings";
import { buildUserPrompt, parseJsonObject, SYSTEM_PROMPT } from "./prompt";
import { ExternalApiError } from "./external";
import { visibleAgentTools, runAgentTool, type ToolDeps } from "./tools";
import type { AgentContext, AgentHistoryTurn, RawModelPlan } from "./types";

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

interface ChatResponse {
  choices?: { message?: ChatMessage }[];
  error?: { message?: string };
}

interface ServerResponse {
  ok?: boolean;
  data?: { message?: ChatMessage; usage?: unknown };
  error?: string;
}

/** 一次模型调用的 token 用量（含 DeepSeek 上下文缓存命中） */
export interface ToolUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  cacheHitTokens?: number;
  cacheMissTokens?: number;
}

export interface ChatResult {
  message: ChatMessage;
  usage?: ToolUsage;
}

function num(v: unknown): number | undefined {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function mapUsage(u: unknown): ToolUsage | undefined {
  if (!u || typeof u !== "object") return undefined;
  const raw = u as Record<string, unknown>;
  const usage: ToolUsage = {
    promptTokens: num(raw.prompt_tokens),
    completionTokens: num(raw.completion_tokens),
    totalTokens: num(raw.total_tokens),
    cacheHitTokens: num(raw.prompt_cache_hit_tokens ?? raw.prompt_cache_hit_tokens),
    cacheMissTokens: num(raw.prompt_cache_miss_tokens),
  };
  return Object.values(usage).some((x) => x != null) ? usage : undefined;
}

const MAX_ROUNDS = 5;
const MAX_TOOL_RESULT = 12_000;

function headers(config?: ExternalModelConfig): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  const key = config?.apiKey.trim();
  if (key) h.Authorization = `Bearer ${key}`;
  return h;
}

async function chatServer(messages: ChatMessage[], tools: unknown[]): Promise<ChatResult> {
  const apiBase = String(import.meta.env.VITE_API_BASE || "/api").replace(/\/+$/, "");
  const res = await fetch(`${apiBase}/ai/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ messages, tools, temperature: 0.1, maxTokens: 1400 }),
  });
  const json = (await res.json().catch(() => null)) as ServerResponse | null;
  if (!res.ok || !json?.ok) {
    throw new ExternalApiError(json?.error || `服务端模型返回 HTTP ${res.status}`, res.status);
  }
  const message = json.data?.message;
  if (!message) throw new ExternalApiError("服务端模型返回空消息");
  return { message, usage: mapUsage(json.data?.usage) };
}

async function chatExternal(
  config: ExternalModelConfig,
  messages: ChatMessage[],
  tools: unknown[]
): Promise<ChatResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 90_000);
  try {
    const endpoint = chatEndpoint(config.baseUrl);
    const body: Record<string, unknown> = {
      model: config.model,
      messages,
      temperature: config.temperature,
      max_tokens: 1400,
    };
    if (tools.length) {
      body.tools = tools;
      body.tool_choice = "auto";
    }
    const res = await fetch(endpoint, {
      method: "POST",
      headers: headers(config),
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let json: ChatResponse | null = null;
    try {
      json = JSON.parse(text) as ChatResponse;
    } catch {
      /* 非 JSON */
    }
    if (!res.ok) {
      const detail = json?.error?.message ? `：${json.error.message.slice(0, 160)}` : "";
      throw new ExternalApiError(`外部接口返回 HTTP ${res.status}${detail}`, res.status);
    }
    const message = json?.choices?.[0]?.message;
    if (!message) throw new ExternalApiError("外部接口返回空消息");
    return { message, usage: mapUsage((json as { usage?: unknown })?.usage) };
  } catch (e) {
    if (e instanceof ExternalApiError) throw e;
    if ((e as { name?: string })?.name === "AbortError") throw new ExternalApiError("外部接口超时");
    throw new ExternalApiError(e instanceof TypeError ? "无法连接外部接口，请检查地址/CORS/网络" : String(e));
  } finally {
    clearTimeout(timer);
  }
}

export interface ToolLoopOptions {
  mode: "server" | "external";
  config?: ExternalModelConfig;
  context: AgentContext;
  text: string;
  history: AgentHistoryTurn[];
  deps: ToolDeps;
  extraText?: string;
  onToolStage?: () => void;
  /**
   * 可注入的聊天/工具实现（默认走生产路径）。
   * 仅供基准测试与单测：用同一段循环逻辑驱动真实模型，
   * 但把工具替换为可记录调用的桩（避免测试真的打业务库）。
   * 不传则等价于线上行为，业务代码无感知。
   */
  chatFn?: (messages: ChatMessage[], tools: unknown[]) => Promise<ChatResult | ChatMessage>;
  toolFn?: (name: string, args: Record<string, unknown>) => Promise<unknown>;
}

/** 导出类型仅供测试断言桩的返回形状 */
export type { ChatMessage };

/**
 * 带只读工具的大模型调用循环。
 * 模型可以先调用 search_members / get_point_logs / list_attendance 等工具拿真实数据，
 * 再输出最终 JSON 方案。工具结果只回传给模型，不直接执行写操作。
 */
export async function generateWithTools(
  opts: ToolLoopOptions
): Promise<{ raw: RawModelPlan; text: string; usage?: ToolUsage & { rounds: number } }> {
  const messages: ChatMessage[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: buildUserPrompt(opts.context, opts.text, opts.history, false, opts.extraText) },
  ];

  // 按当前用户权限裁剪下发的工具子集：省 prompt token，也避免诱导模型去调必然 403 的管理员工具。
  // 这只是省 token，不是安全边界——runAgentTool 每次仍会重新预检权限。
  const tools = visibleAgentTools(opts.context);

  const chat = opts.chatFn ?? ((m: ChatMessage[], t: unknown[]) =>
    opts.mode === "server" ? chatServer(m, t) : chatExternal(opts.config!, m, t));

  // 工具循环会多次调用模型：token 用量按轮累加；缓存命中取各轮之和（DeepSeek 前缀缓存）
  const usage: ToolUsage & { rounds: number } = { rounds: 0 };
  const addUsage = (u?: ToolUsage) => {
    if (!u) return;
    usage.promptTokens = (usage.promptTokens ?? 0) + (u.promptTokens ?? 0);
    usage.completionTokens = (usage.completionTokens ?? 0) + (u.completionTokens ?? 0);
    usage.totalTokens = (usage.totalTokens ?? 0) + (u.totalTokens ?? 0);
    usage.cacheHitTokens = (usage.cacheHitTokens ?? 0) + (u.cacheHitTokens ?? 0);
    usage.cacheMissTokens = (usage.cacheMissTokens ?? 0) + (u.cacheMissTokens ?? 0);
  };
  const runTool = opts.toolFn ?? ((name: string, args: Record<string, unknown>) => runAgentTool(name, args, opts.deps));

  for (let round = 0; round < MAX_ROUNDS; round++) {
    const result = await chat(messages, tools);
    const message: ChatMessage = "message" in result ? result.message : result;
    addUsage("message" in result ? result.usage : undefined);
    usage.rounds += 1;

    if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
      opts.onToolStage?.();
      messages.push({
        role: "assistant",
        content: message.content ?? "",
        tool_calls: message.tool_calls,
      });
      for (const call of message.tool_calls) {
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
        } catch {
          /* 参数不是合法 JSON，交给工具返回错误 */
        }
        // 仅开发态打印工具调用，排查「模型参数传错/工具返回空」时用；生产构建会被 tree-shake 掉
        if (import.meta.env?.DEV) console.debug("[agent-tool]", call.function.name, call.function.arguments);
        const result = await runTool(call.function.name, args);
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: JSON.stringify(result).slice(0, MAX_TOOL_RESULT),
        });
      }
      continue;
    }

    const content = typeof message.content === "string" ? message.content : "";
    if (!content) throw new ExternalApiError("大模型没有返回内容");
    return { raw: parseJsonObject(content), text: content, usage };
  }

  throw new ExternalApiError("大模型连续调用工具次数过多，请把需求拆小一点再试");
}
