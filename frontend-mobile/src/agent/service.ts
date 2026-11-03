import type { useAuthStore } from "@/stores/auth";
import type { useOrgCtx } from "@app/stores/orgctx";
import { checkOcrAssets, disposeOcr, recognizeImage, type OcrProgress } from "./ocr";
import { loadAgentContext } from "./context";
import { planFromModel, expandSelfAliases } from "./modelPlan";
import { executePlan } from "./executor";
import { generateExternal, ExternalApiError } from "./external";
import { generateWithTools } from "./toolLoop";
import { isExternalConfigured, isServerMode, loadModelSettings, type AgentModelSettings } from "./settings";
import type {
  AgentCapabilities,
  AgentContext,
  AgentDraft,
  AgentHistoryTurn,
  AgentPlan,
  ExecuteResult,
} from "./types";

type OrgCtx = ReturnType<typeof useOrgCtx>;
type AuthStore = ReturnType<typeof useAuthStore>;

export interface AnalyzeInput {
  text: string;
  images?: File[];
  history?: AgentHistoryTurn[];
  onOcrProgress?: (p: OcrProgress) => void;
  onStage?: (stage: "context" | "thinking" | "ocr" | "tool" | "fallback") => void;
}

const CONTEXT_TTL_MS = 30_000;

/**
 * 助手服务：所有文字/图片理解都交给大模型（OpenAI 兼容接口）。
 *
 * 设计约束：
 * - 不再使用本地正则规则猜测用户意图；模型返回结构化 AgentPlan。
 * - 模型只产出草案；写操作必须由用户确认后才进入 executor。
 * - 模型不可用/未配置时明确报错，不静默降级到规则。
 */
export class LocalAgentService {
  private ctx: OrgCtx;
  private auth: AuthStore;
  private context: AgentContext | null = null;
  private contextAt = 0;
  private contextBuilding: Promise<AgentContext> | null = null;
  private caps: AgentCapabilities | null = null;
  private settings: AgentModelSettings = loadModelSettings();

  constructor(ctx: OrgCtx, auth: AuthStore) {
    this.ctx = ctx;
    this.auth = auth;
  }

  reloadSettings() {
    this.settings = loadModelSettings();
    this.caps = null;
  }

  async capabilities(force = false): Promise<AgentCapabilities> {
    if (this.caps && !force) return this.caps;
    this.settings = loadModelSettings();
    const ocr = await detectOcr();
    const serverMode = isServerMode(this.settings);
    this.caps = {
      promptApi: false,
      text: "unavailable",
      image: "unavailable",
      ocr,
      engine: "external-api",
      reason: serverMode ? "使用服务端大模型" : "使用外部大模型",
      mode: this.settings.mode,
      effective: serverMode ? "server" : "external",
      external: {
        enabled: this.settings.external.enabled,
        configured: isExternalConfigured(this.settings.external),
        model: this.settings.external.model,
        baseUrl: this.settings.external.baseUrl,
        supportsVision: this.settings.external.supportsVision,
      },
    };
    return this.caps;
  }

  async ensureContext(force = false): Promise<AgentContext> {
    if (!force && this.context && this.context.orgId === this.ctx.orgId && Date.now() - this.contextAt < CONTEXT_TTL_MS) {
      return this.context;
    }
    if (this.contextBuilding) return this.contextBuilding;
    this.contextBuilding = (async () => {
      const next = await loadAgentContext(this.ctx, this.auth);
      this.context = next;
      this.contextAt = Date.now();
      return next;
    })();
    try {
      return await this.contextBuilding;
    } finally {
      this.contextBuilding = null;
    }
  }

  async refreshContext(): Promise<AgentContext> {
    this.context = null;
    return this.ensureContext(true);
  }

  async analyze(input: AnalyzeInput): Promise<AgentDraft> {
    if (!this.ctx.orgId) throw new Error("请先在「我的」中选择一个组织");
    input.onStage?.("context");
    const context = await this.ensureContext();
    await this.capabilities();
    this.settings = loadModelSettings();
    const settings = this.settings;

    const text = String(input.text ?? "").trim();
    const images = input.images ?? [];
    const history = input.history ?? [];
    const serverMode = isServerMode(settings);

    if (!serverMode && !isExternalConfigured(settings.external)) {
      return {
        reply: "还没有配置大模型。请打开右上角设置，选择「服务端大模型」，或填写自定义接口的 Base URL、API Key 和模型名。",
        engine: "external-api",
        confidence: 0.2,
        warning: "未配置大模型；助手不会用本地规则猜测你的意图。",
      };
    }

    if (images.length) return this.analyzeImages(input, context, settings, text, images, history);
    if (!text) {
      return {
        reply: "请告诉我你要做什么，例如「给张三加 5 分，然后打开积分流水」。",
        engine: "external-api",
        confidence: 0.2,
      };
    }

    input.onStage?.("thinking");
    try {
      const { raw, usage } = await generateWithTools({
        mode: serverMode ? "server" : "external",
        ...(serverMode ? {} : { config: settings.external }),
        context,
        text,
        history,
        deps: { orgId: context.orgId, ctx: context },
        onToolStage: () => input.onStage?.("tool"),
      });
      const draft = planFromModel(expandSelfAliases(raw, context), context, text, "external-api");
      if (usage) draft.usage = usage;
      return draft;
    } catch (e) {
      return this.modelError(e);
    }
  }

  private async analyzeImages(
    input: AnalyzeInput,
    context: AgentContext,
    settings: AgentModelSettings,
    text: string,
    images: File[],
    history: AgentHistoryTurn[]
  ): Promise<AgentDraft> {
    const warnings: string[] = [];
    const serverMode = isServerMode(settings);

    // 服务端代理当前是纯文本模型；自定义接口若支持视觉可直接读图
    if (!serverMode && settings.external.supportsVision) {
      input.onStage?.("thinking");
      try {
        const { raw } = await generateExternal(settings.external, context, text, images, history);
        const draft = planFromModel(expandSelfAliases(raw, context), context, text, "external-api");
        draft.visionSource = "external-api";
        return draft;
      } catch (e) {
        warnings.push(`视觉模型调用失败：${externalErrorText(e)}`);
      }
    }

    // 不支持视觉：本机 OCR → 大模型理解文字
    input.onStage?.("ocr");
    const ocrText = await this.runOcr(images, input.onOcrProgress);
    if (!ocrText) {
      return {
        reply: "图片里没有识别出文字。请补充一句文字说明，或换一张更清晰的图片。",
        engine: "external-api",
        confidence: 0.2,
        visionSource: "local-ocr",
        warning: warnings.join(" ") || undefined,
      };
    }
    input.onStage?.("thinking");
    try {
      const promptText = text || "请分析这张图片识别出的文字，并给出可执行草案。";
      const { raw, usage } = await generateWithTools({
        mode: serverMode ? "server" : "external",
        ...(serverMode ? {} : { config: settings.external }),
        context,
        text: promptText,
        history,
        deps: { orgId: context.orgId, ctx: context },
        extraText: ocrText,
        onToolStage: () => input.onStage?.("tool"),
      });
      const draft = planFromModel(expandSelfAliases(raw, context), context, text, "external-api");
      if (usage) draft.usage = usage;
      draft.visionSource = "local-ocr";
      draft.warning = ["图片走本机 OCR，请核对识别结果。", ...warnings, draft.warning].filter(Boolean).join(" ");
      return draft;
    } catch (e) {
      return this.modelError(e);
    }
  }

  private modelError(e: unknown): AgentDraft {
    return {
      reply: `大模型调用失败：${externalErrorText(e)}。请检查 API Key、网络和模型名后重试。`,
      engine: "external-api",
      confidence: 0.1,
      warning: "未使用本地规则兜底；请修复模型配置。",
    };
  }

  async execute(plan: AgentPlan): Promise<ExecuteResult> {
    const context = this.context ?? (await this.ensureContext());
    const result = await executePlan(plan, context);
    if (result.ok) {
      this.context = null;
      this.contextAt = 0;
    }
    return result;
  }

  private async runOcr(images: File[], onProgress?: (p: OcrProgress) => void): Promise<string> {
    const parts: string[] = [];
    for (const img of images.slice(0, 3)) {
      const r = await recognizeImage(img, onProgress).catch(() => null);
      if (r?.text) parts.push(r.text);
    }
    return parts.join("\n");
  }

  dispose() {
    disposeOcr();
  }
}

async function detectOcr(): Promise<boolean> {
  if (typeof globalThis !== "undefined" && "TextDetector" in globalThis) return true;
  return checkOcrAssets();
}

function externalErrorText(e: unknown): string {
  if (e instanceof ExternalApiError) return e.message;
  return e instanceof Error ? e.message : String(e ?? "未知错误");
}
