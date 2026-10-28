import type { AgentContext, AgentHistoryTurn, RawModelPlan } from "./types";
import { buildPrompt, parseJsonObject, PLAN_SCHEMA } from "./prompt";

/**
 * Chrome 内置 Prompt API（Gemini Nano）适配层。
 *
 * - 模型在本机运行，输入（文本/图片）不离开设备；
 * - 同时兼容新版 globalThis.LanguageModel 与旧版 window.ai.languageModel；
 * - 只负责“理解 → 原始 JSON”，不做任何写入；产出的 JSON 还会被 planner 二次校验。
 */

type Availability = "available" | "downloadable" | "downloading" | "unavailable";

interface PromptSession {
  prompt: (input: unknown, options?: Record<string, unknown>) => Promise<string>;
  destroy?: () => void;
}

interface PromptApi {
  availability?: (options?: Record<string, unknown>) => Promise<string>;
  capabilities?: () => Promise<{ available?: string }>;
  create: (options?: Record<string, unknown>) => Promise<PromptSession>;
}

interface PromptApiRef {
  api: PromptApi;
  legacy: boolean;
}

interface BuiltinGlobal {
  LanguageModel?: PromptApi;
  ai?: { languageModel?: PromptApi };
}

export interface BuiltinCapabilities {
  promptApi: boolean;
  text: Availability;
  image: Availability;
  reason?: string;
}

export interface DownloadProgress {
  loaded: number;
  total: number;
  percent: number;
}

function getPromptApi(): PromptApiRef | null {
  const g = globalThis as unknown as BuiltinGlobal;
  if (g.LanguageModel?.create) return { api: g.LanguageModel, legacy: false };
  if (g.ai?.languageModel?.create) return { api: g.ai.languageModel, legacy: true };
  return null;
}

function normalizeAvailability(value: string | undefined): Availability {
  switch (value) {
    case "available":
    case "readily":
      return "available";
    case "downloadable":
    case "after-download":
    case "downloadable-and-downloading":
      return "downloadable";
    case "downloading":
      return "downloading";
    default:
      return "unavailable";
  }
}

const TEXT_LANGS = ["zh", "en"];

export async function detectBuiltinCapabilities(): Promise<BuiltinCapabilities> {
  const ref = getPromptApi();
  if (!ref) {
    return {
      promptApi: false,
      text: "unavailable",
      image: "unavailable",
      reason: "当前浏览器没有端侧 Prompt API。请使用较新的 Chrome/Edge（桌面版或 Android），并确保通过 HTTPS 访问。",
    };
  }

  const baseInputs = [{ type: "text", languages: TEXT_LANGS }];
  const outputs = [{ type: "text", languages: TEXT_LANGS }];

  let text: Availability = "unavailable";
  let image: Availability = "unavailable";
  let reason: string | undefined;

  if (ref.api.availability) {
    try {
      text = normalizeAvailability(
        await ref.api.availability({ expectedInputs: baseInputs, expectedOutputs: outputs })
      );
    } catch (e) {
      reason = errorText(e);
    }
    try {
      image = normalizeAvailability(
        await ref.api.availability({
          expectedInputs: [...baseInputs, { type: "image" }],
          expectedOutputs: outputs,
        })
      );
    } catch {
      image = "unavailable";
    }
  } else if (ref.api.capabilities) {
    try {
      const caps = await ref.api.capabilities();
      text = normalizeAvailability(caps.available);
      image = "unavailable"; // 旧版 API 不声明多模态支持
    } catch (e) {
      reason = errorText(e);
    }
  }

  return { promptApi: true, text, image, reason };
}

/** 供 UI 使用：模型是否已经可以直接对话（无需下载） */
export function isReady(caps: BuiltinCapabilities): boolean {
  return caps.text === "available";
}


export class BuiltinAgent {
  private ref: PromptApiRef | null;
  private session: PromptSession | null = null;
  private sessionHasImages = false;
  private busy = false;

  constructor() {
    this.ref = getPromptApi();
  }

  get available(): boolean {
    return !!this.ref;
  }

  /** 用户点击“启用/下载”时调用（需要用户手势，才能触发模型下载） */
  async enable(onProgress?: (p: DownloadProgress) => void): Promise<boolean> {
    if (!this.ref) return false;
    this.destroy();
    try {
      this.session = await this.createSession(false, onProgress);
      return true;
    } catch {
      this.session = null;
      return false;
    }
  }

  private async createSession(hasImages: boolean, onProgress?: (p: DownloadProgress) => void): Promise<PromptSession> {
    if (!this.ref) throw new Error("Prompt API 不可用");
    const monitor = (m: unknown) => {
      if (!onProgress) return;
      const e = m as { loaded?: number; total?: number; downloadprogress?: number };
      const loaded = Number(e.loaded ?? 0);
      const total = Number(e.total ?? 0);
      const percent = total > 0 ? Math.round((loaded / total) * 100) : Math.round((Number(e.downloadprogress ?? 0) || 0) * 100);
      onProgress({ loaded, total, percent });
    };

    if (this.ref.legacy) {
      return this.ref.api.create({
        temperature: 0.2,
        topK: 3,
        monitor,
      });
    }

    const expectedInputs: Record<string, unknown>[] = [{ type: "text", languages: TEXT_LANGS }];
    if (hasImages) expectedInputs.push({ type: "image" });
    return this.ref.api.create({
      expectedInputs,
      expectedOutputs: [{ type: "text", languages: TEXT_LANGS }],
      monitor,
    });
  }

  /** 生成原始 JSON 文本；失败抛错，由上层降级到本地规则 */
  async generate(
    ctx: AgentContext,
    text: string,
    images: Blob[],
    history: AgentHistoryTurn[]
  ): Promise<{ raw: RawModelPlan; text: string }> {
    if (!this.ref) throw new Error("Prompt API 不可用");
    if (this.busy) throw new Error("模型正在处理上一条消息");
    this.busy = true;
    try {
      const hasImages = images.length > 0;
      if (!this.session || (hasImages && !this.sessionHasImages)) {
        this.destroy();
        this.session = await this.createSession(hasImages);
        this.sessionHasImages = hasImages;
      }
      const promptText = buildPrompt(ctx, text, history, hasImages);
      const input = hasImages
        ? [
            {
              role: "user",
              content: [
                { type: "text", value: promptText },
                ...images.map((blob) => ({ type: "image", value: blob })),
              ],
            },
          ]
        : promptText;

      let response: string;
      try {
        response = await this.promptSession(this.session, input);
      } catch (e) {
        // 会话上下文耗尽/失效：重建一次再试
        this.destroy();
        this.session = await this.createSession(hasImages);
        this.sessionHasImages = hasImages;
        response = await this.promptSession(this.session, input);
      }

      const raw = parseJsonObject(response);
      return { raw, text: response };
    } finally {
      this.busy = false;
    }
  }

  private async promptSession(session: PromptSession, input: unknown): Promise<string> {
    if (this.ref?.legacy) return session.prompt(input);
    try {
      return await session.prompt(input, { responseConstraint: PLAN_SCHEMA });
    } catch (e) {
      // 旧版实现可能不识别 responseConstraint：无约束重试一次
      const name = (e as { name?: string })?.name;
      if (name === "NotSupportedError" || name === "TypeError") {
        return session.prompt(input);
      }
      throw e;
    }
  }

  destroy() {
    try {
      this.session?.destroy?.();
    } catch {
      /* 忽略 */
    }
    this.session = null;
    this.sessionHasImages = false;
  }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e ?? "未知错误");
}
