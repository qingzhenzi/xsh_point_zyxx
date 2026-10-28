import type { useAuthStore } from "@/stores/auth";
import type { useOrgCtx } from "@app/stores/orgctx";
import { BuiltinAgent, detectBuiltinCapabilities, type BuiltinCapabilities, type DownloadProgress } from "./builtin";
import { checkOcrAssets, disposeOcr, recognizeImage, type OcrProgress } from "./ocr";
import { loadAgentContext, searchMissingMembers } from "./context";
import { parseHeuristic } from "./heuristic";
import { planFromModel, expandSelfAliases } from "./modelPlan";
import { executePlan } from "./executor";
import { generateExternal, ExternalApiError } from "./external";
import { isExternalConfigured, loadModelSettings, type AgentModelSettings } from "./settings";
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
  onStage?: (stage: "context" | "thinking" | "ocr" | "fallback") => void;
}

const CONTEXT_TTL_MS = 30_000;

/**
 * 助手服务：编排「端侧模型 / 外部 OpenAI 兼容接口 / 本地规则 / 本机 OCR」。
 *
 * 信任边界保持不变：任何引擎都只产出 AgentDraft/AgentPlan，
 * 写操作必须由 UI 展示确认卡、用户点「确认执行」后才进入 executor。
 */
export class LocalAgentService {
  private ctx: OrgCtx;
  private auth: AuthStore;
  private builtin = new BuiltinAgent();
  private context: AgentContext | null = null;
  private contextAt = 0;
  private contextBuilding: Promise<AgentContext> | null = null;
  private caps: AgentCapabilities | null = null;
  private settings: AgentModelSettings = loadModelSettings();

  constructor(ctx: OrgCtx, auth: AuthStore) {
    this.ctx = ctx;
    this.auth = auth;
  }

  /** 设置页保存后调用：清掉能力缓存，下一次对话使用新配置 */
  reloadSettings() {
    this.settings = loadModelSettings();
    this.caps = null;
  }

  async capabilities(force = false): Promise<AgentCapabilities> {
    if (this.caps && !force) return this.caps;
    this.settings = loadModelSettings();
    const [builtin, ocr] = await Promise.all([detectBuiltinCapabilities(), detectOcr()]);
    this.caps = toCapabilities(builtin, ocr, this.settings);
    return this.caps;
  }

  /** 用户点“启用本机 AI”时调用（触发模型下载） */
  async enableBuiltin(onProgress?: (p: DownloadProgress) => void): Promise<boolean> {
    const ok = await this.builtin.enable(onProgress);
    if (ok) this.caps = await this.capabilities(true);
    return ok;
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

  /** 执行前刷新一次日程/余额，避免模型基于旧数据生成方案（失败沿用旧上下文） */
  async refreshContext(): Promise<AgentContext> {
    this.context = null;
    return this.ensureContext(true);
  }

  async analyze(input: AnalyzeInput): Promise<AgentDraft> {
    if (!this.ctx.orgId) throw new Error("请先在「我的」中选择一个组织");
    input.onStage?.("context");
    const context = await this.ensureContext();
    const caps = await this.capabilities();
    this.settings = loadModelSettings();
    const settings = this.settings;
    const text = String(input.text ?? "").trim();
    const images = input.images ?? [];
    const history = input.history ?? [];

    const allowDevice = settings.mode === "auto" || settings.mode === "device";
    const externalReady = isExternalConfigured(settings.external);
    const allowExternal = externalReady && (settings.mode === "auto" || settings.mode === "external");
    const warnings: string[] = [];

    // 1) 图片：端侧视觉 → 外部视觉 → 本机 OCR
    if (images.length) {
      if (allowDevice && caps.image === "available") {
        input.onStage?.("thinking");
        try {
          const { raw } = await this.builtin.generate(context, text, images, history);
          const draft = planFromModel(expandSelfAliases(raw, context), context, text, "builtin-ai");
          draft.visionSource = "builtin-ai";
          if (draft.plan || draft.confidence >= 0.6) return draft;
        } catch {
          warnings.push("端侧视觉模型本次不可用。");
        }
      }

      if (allowExternal && settings.external.supportsVision) {
        input.onStage?.("thinking");
        try {
          const { raw } = await generateExternal(settings.external, context, text, images, history);
          const draft = planFromModel(expandSelfAliases(raw, context), context, text, "external-api");
          draft.visionSource = "external-api";
          if (draft.plan || draft.confidence >= 0.6) return draft;
        } catch (e) {
          warnings.push(`外部视觉模型调用失败：${externalErrorText(e)}`);
        }
      }

      input.onStage?.("ocr");
      const ocrText = await this.runOcr(images, input.onOcrProgress);
      if (ocrText) {
        // 外部接口不支持图片时，可以把本机 OCR 文字交给外部文本模型
        if (allowExternal) {
          input.onStage?.("thinking");
          try {
            const { raw } = await generateExternal(
              settings.external,
              context,
              text || "请分析这张图片识别出的文字，并给出可执行草案。",
              [],
              history,
              ocrText
            );
            const draft = planFromModel(expandSelfAliases(raw, context), context, text, "external-api");
            draft.visionSource = "local-ocr";
            draft.warning = [
              "图片走本机 OCR；文字已交给外部接口解析，请核对识别结果。",
              ...warnings,
              draft.warning,
            ]
              .filter(Boolean)
              .join(" ");
            if (draft.plan || draft.confidence >= 0.6) return draft;
          } catch (e) {
            warnings.push(`外部接口调用失败：${externalErrorText(e)}`);
          }
        }

        const draft = parseHeuristic({ text, ocrText, hasImages: true }, context);
        draft.visionSource = "local-ocr";
        if (warnings.length || allowExternal) {
          draft.warning = ["图片识别可能存在误差，请核对姓名和分值。", ...warnings, draft.warning]
            .filter(Boolean)
            .join(" ");
        }
        if (!draft.plan && draft.confidence < 0.4) {
          draft.reply = `${draft.reply}\n\n图片中识别到的文字：\n${ocrText.slice(0, 600)}`;
        }
        return draft;
      }

      if (allowExternal) warnings.push("本机 OCR 没有识别出文字，外部接口无法理解这张图片。");
      return {
        reply: allowExternal
          ? "本机 OCR 没从图片里识别出文字；外部接口也未开启视觉能力。请补充一句文字说明，或换一张更清晰的图片。"
          : "本机暂时无法理解图片：这台设备不支持端侧视觉模型，也没有部署本机 OCR 资源。你仍然可以用文字告诉我怎么做。",
        engine: "local-rules",
        confidence: 0.2,
        visionSource: "local-ocr",
        warning: warnings.join(" ") || undefined,
      };
    }

    // 2) 纯文本：端侧（本机优先）→ 外部 → 本地规则
    let fallbackReason = "";
    if (allowDevice && caps.text === "available" && text) {
      input.onStage?.("thinking");
      try {
        const { raw } = await this.builtin.generate(context, text, [], history);
        const draft = planFromModel(expandSelfAliases(raw, context), context, text, "builtin-ai");
        if (draft.plan || draft.confidence >= 0.6) return draft;
        fallbackReason = "端侧模型没有理解这句话。";
        input.onStage?.("fallback");
      } catch {
        fallbackReason = "端侧模型本次不可用。";
        input.onStage?.("fallback");
      }
    }

    if (allowExternal) {
      input.onStage?.("thinking");
      try {
        const { raw } = await generateExternal(settings.external, context, text, [], history);
        const draft = planFromModel(expandSelfAliases(raw, context), context, text, "external-api");
        if (draft.plan || draft.confidence >= 0.6) return draft;
        fallbackReason = [fallbackReason, "外部模型没有理解这句话。"].filter(Boolean).join(" ");
        input.onStage?.("fallback");
      } catch (e) {
        fallbackReason = [fallbackReason, `外部接口调用失败：${externalErrorText(e)}`].filter(Boolean).join(" ");
        input.onStage?.("fallback");
      }
    } else if (settings.mode === "external" && !externalReady) {
      fallbackReason = "外部接口未配置完整，已使用本地规则。";
    }

    const heuristic = parseHeuristic({ text, hasImages: false }, context);
    heuristic.engine = "local-rules";
    if (fallbackReason) heuristic.warning = [fallbackReason, heuristic.warning].filter(Boolean).join(" ");

    // 成员目录不完整时，对“查某人积分/给某人发分”再做一次远程补查
    if (!context.membersComplete && (heuristic.plan?.kind === "point.adjust" || heuristic.plan?.kind === "clarify")) {
      const name = extractLikelyName(text, context);
      if (name) {
        const found = await searchMissingMembers(this.ctx, context, name);
        if (found.length) return parseHeuristic({ text, hasImages: false }, context);
      }
    }
    return heuristic;
  }

  async execute(plan: AgentPlan): Promise<ExecuteResult> {
    const context = this.context ?? (await this.ensureContext());
    const result = await executePlan(plan, context);
    if (result.ok) {
      // 余额/流水已变化：下次分析重新拉取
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
    this.builtin.destroy();
    disposeOcr();
  }
}

async function detectOcr(): Promise<boolean> {
  if (typeof globalThis !== "undefined" && "TextDetector" in globalThis) return true;
  return checkOcrAssets();
}

function toCapabilities(builtin: BuiltinCapabilities, ocr: boolean, settings: AgentModelSettings): AgentCapabilities {
  const externalReady = isExternalConfigured(settings.external);
  const allowDevice = settings.mode === "auto" || settings.mode === "device";
  const allowExternal = externalReady && (settings.mode === "auto" || settings.mode === "external");
  const effective: AgentCapabilities["effective"] =
    settings.mode === "rules"
      ? "rules"
      : allowDevice && builtin.text === "available"
        ? "device"
        : allowExternal
          ? "external"
          : "rules";
  const engine = effective === "device" ? "builtin-ai" : effective === "external" ? "external-api" : "local-rules";
  return {
    promptApi: builtin.promptApi,
    text: builtin.text,
    image: builtin.image,
    ocr,
    engine,
    reason: builtin.reason,
    mode: settings.mode,
    effective,
    external: {
      enabled: settings.external.enabled,
      configured: externalReady,
      model: settings.external.model,
      baseUrl: settings.external.baseUrl,
      supportsVision: settings.external.supportsVision,
    },
  };
}

function externalErrorText(e: unknown): string {
  if (e instanceof ExternalApiError) return e.message;
  return e instanceof Error ? e.message : String(e ?? "未知错误");
}

/** 从文本中猜一个待查询的姓名（只用于补查成员目录，不用于执行） */
function extractLikelyName(text: string, ctx: AgentContext): string | null {
  const cleaned = text
    .replace(/给|为|帮|请|查询|查一下|查查|看看|我的|积分|余额|多少分|加分|扣分|减分|发放|扣除|分|一下|请问|告诉我/g, " ")
    .replace(/[^\u4e00-\u9fa5A-Za-z·\s]/g, " ")
    .trim();
  const token = cleaned.split(/\s+/).find((x) => x.length >= 2 && x.length <= 8);
  if (!token) return null;
  if (ctx.members.some((m) => m.name.includes(token) || token.includes(m.name))) return token;
  return token;
}
