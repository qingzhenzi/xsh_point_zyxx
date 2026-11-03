<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showImagePreview, showToast } from "vant";
import { useAuthStore } from "@/stores/auth";
import { useOrgCtx } from "@app/stores/orgctx";
import { usePopupBack, useSafeBack } from "@app/composables/navigation";
import AgentPlanCard from "@app/components/agent/AgentPlanCard.vue";
import AgentPlanEditor from "@app/components/agent/AgentPlanEditor.vue";
import { LocalAgentService } from "@app/agent/service";
import { clearMessages, loadMessages, revokeImageUrls, saveMessage } from "@app/agent/history";
import type {
  AgentCapabilities,
  AgentDraft,
  AgentMember,
  AgentTemplate,
  AgentSlot,
  AgentHistoryTurn,
  AgentImage,
  AgentMessage,
  AgentPlan,
} from "@app/agent/types";
import { formatSignedPoint, shortId } from "@app/agent/normalize";
import { composeSpeechText, createSpeechProvider, type SpeechProvider, type SpeechProviderId } from "@app/agent/speech";
import { loadModelSettings } from "@app/agent/settings";

const onBack = useSafeBack("/home");

const router = useRouter();
const auth = useAuthStore();
const ctx = useOrgCtx();
const service = new LocalAgentService(ctx, auth);

const messages = ref<AgentMessage[]>([]);
const historyLoading = ref(true);
const input = ref("");
const files = ref<AgentImage[]>([]);
const sending = ref(false);
const stage = ref("");
const ocrPercent = ref(0);
const capabilities = ref<AgentCapabilities | null>(null);
const capsLoading = ref(true);
const listEl = ref<HTMLElement | null>(null);
const textareaEl = ref<HTMLTextAreaElement | null>(null);
const cameraInput = ref<HTMLInputElement | null>(null);
const galleryInput = ref<HTMLInputElement | null>(null);
const speechSupported = ref(false);
const speechRecording = ref(false);
const speechError = ref(false);
const speechHint = ref("");
const speechProviderId = ref<SpeechProviderId>("browser");
const speechProfile = ref("");
let speech: SpeechProvider | null = null;
let speechBase = "";

let disposed = false;

/* ---------- 方案二次编辑 ---------- */
const editing = ref(false);
const editMsg = ref<AgentMessage | null>(null);
const editOptions = ref<{ members: AgentMember[]; templates: AgentTemplate[]; slots: AgentSlot[] }>({
  members: [],
  templates: [],
  slots: [],
});

/** 打开编辑器前先取真实上下文（成员/模板/时段），选择器都用真实数据，不猜 */
async function openEditor(msg: AgentMessage) {
  if (!msg.plan || msg.planStatus === "running" || msg.planStatus === "done") return;
  try {
    const c = await service.ensureContext();
    editOptions.value = {
      members: [...c.members].sort((a, b) => (b.balance ?? 0) - (a.balance ?? 0)),
      templates: c.templates,
      slots: c.slots,
    };
  } catch (e) {
    showToast(e instanceof Error ? e.message : "读取上下文失败");
    return;
  }
  editMsg.value = msg;
  editing.value = true;
}

/** 保存编辑：只更新草案（保持待确认），仍然要用户点确认才会写库 */
function saveEdited(plan: AgentPlan) {
  const msg = editMsg.value;
  if (!msg) return;
  msg.plan = plan;
  msg.planStatus = msg.planStatus === "running" ? msg.planStatus : "pending";
  persist(msg);
  editing.value = false;
  editMsg.value = null;
  showToast({ type: "success", message: "方案已更新，确认后才会执行" });
  void scrollBottom();
}

function persist(msg: AgentMessage) {
  void saveMessage(msg, auth.user?.id ?? "anon");
}

const empty = computed(() => !historyLoading.value && messages.value.length === 0);
const canSend = computed(() => !sending.value && !speechRecording.value && (!!input.value.trim() || files.value.length > 0));
const modelLabel = computed(() => {
  if (capsLoading.value) return "检测模型能力…";
  const c = capabilities.value;
  if (!c) return "未配置大模型";
  if (c.effective === "server") return "服务端大模型";
  if (c.external.configured) return `自定义 · ${c.external.model || "已配置"}`;
  return "未配置大模型";
});
const modelDetail = computed(() => {
  const c = capabilities.value;
  if (!c) return "";
  const parts: string[] = [];
  if (c.effective === "server") {
    parts.push("由后端 AI_API_KEY 提供");
    parts.push("前端不保存 Key");
  } else if (c.external.configured) {
    parts.push(`模型：${c.external.model || "已配置"}`);
    parts.push(c.external.supportsVision ? "支持图片" : "图片走本机 OCR");
    parts.push("文字将发送到该接口");
  } else {
    parts.push("请到设置里选择服务端大模型或填写 API Key");
  }
  parts.push(c.ocr ? "图片可走本机 OCR" : "图片 OCR 未部署");
  return parts.join(" · ");
});
const suggestions = computed(() => {
  const list = ["给张三加 5 分", "我还有多少分", "今天有什么待办"];
  if (ctx.perm("org.schedule.submit") || ctx.perm("org.schedule.manage")) list.push("把「打扫卫生」提交完成");
  if (ctx.perm("org.point.exec")) list.push("打开快速发分");
  return list;
});

const pendingCount = computed(
  () =>
    messages.value.filter(
      (m) =>
        m.plan &&
        m.planStatus === "pending" &&
        (m.plan.kind === "point.adjust" || m.plan.kind === "schedule.submit" || m.plan.kind === "schedule.batchSubmit")
    ).length
);
const stageText = computed(() => {
  switch (stage.value) {
    case "context":
      return "正在读取本机数据…";
    case "thinking":
      return "大模型思考中…";
    case "ocr":
      return ocrPercent.value > 0 ? `正在本机识别图片 ${ocrPercent.value}%` : "正在本机识别图片…";
    case "tool":
      return "正在调用数据接口…";
    case "fallback":
      return "正在重试…";
    default:
      return "正在处理…";
  }
});

/* ---------- 历史 ---------- */
onMounted(async () => {
  const speechSettings = loadModelSettings();
  speechProviderId.value = speechSettings.speechProvider;
  speechProfile.value = speechSettings.aliyunProfile;
  speech = createSpeechProvider(speechProviderId.value, { profile: speechProfile.value });
  speechSupported.value = speech.available();
  document.body.classList.add("agent-open");
  window.visualViewport?.addEventListener("resize", onViewportChange);
  window.addEventListener("resize", onViewportChange);
  await loadCaps();
  await loadHistory();
  await scrollBottom();
  // 不自动聚焦：移动端一进页面就弹键盘会遮挡内容
});

onBeforeUnmount(() => {
  disposed = true;
  window.visualViewport?.removeEventListener("resize", onViewportChange);
  window.removeEventListener("resize", onViewportChange);
  speech?.abort();
  document.body.classList.remove("agent-open");
  for (const m of messages.value) revokeImageUrls(m.images);
  service.dispose();
});

function onViewportChange() {
  if (document.documentElement.classList.contains("keyboard-open")) void scrollBottom();
}

async function loadHistory() {
  try {
    const rows = await loadMessages(auth.user?.id ?? "anon");
    if (disposed) return;
    messages.value = rows.map((m) => ({
      ...m,
      planStatus: m.planStatus === "running" ? "pending" : m.planStatus,
    }));
  } finally {
    historyLoading.value = false;
  }
}

async function loadCaps() {
  capsLoading.value = true;
  try {
    capabilities.value = await service.capabilities();
  } catch {
    capabilities.value = null;
  } finally {
    capsLoading.value = false;
  }
}

/* ---------- 滚动 ---------- */
async function scrollBottom() {
  await nextTick();
  const el = listEl.value;
  if (!el) return;
  el.scrollTop = el.scrollHeight;
}

watch(
  () => messages.value.length,
  () => {
    void scrollBottom();
  }
);

/* ---------- 语音输入 ---------- */
function toggleSpeech() {
  if (!speechSupported.value) {
    showToast("当前设备不支持所选语音识别，请检查麦克风权限或改用浏览器语音");
    return;
  }
  if (speechRecording.value) {
    speech?.stop();
    speechHint.value = "正在结束识别…";
    return;
  }

  const provider = speech ?? createSpeechProvider(speechProviderId.value, { profile: speechProfile.value });
  speech = provider;
  speechBase = input.value;
  speechHint.value = speechProviderId.value === "aliyun" ? "正在连接阿里云语音…" : "";
  speechError.value = false;
  try {
    provider.start({
      onStart: () => {
        speechRecording.value = true;
        speechHint.value =
          speechProviderId.value === "aliyun"
            ? "阿里云识别中… 说完再点一次麦克风；音频会上传阿里云"
            : "正在听… 说完再点一次麦克风；浏览器语音可能联网";
      },
      onUpdate: ({ finalText, interimText }) => {
        input.value = composeSpeechText(speechBase, finalText, interimText);
        resizeTextarea();
        void scrollBottom();
      },
      onError: (message) => {
        speechRecording.value = false;
        speechError.value = true;
        speechHint.value = message;
        if (message) showToast(message);
      },
      onEnd: () => {
        speechRecording.value = false;
        if (input.value.trim() && input.value !== speechBase) {
          speechHint.value = "已填入文字，请核对后手动发送";
        } else if (!speechHint.value) {
          speechHint.value = "";
        }
        resizeTextarea();
      },
    });
  } catch (e) {
    speechRecording.value = false;
    speechError.value = true;
    const msg = e instanceof Error ? e.message : "语音识别启动失败";
    speechHint.value = msg;
    showToast(msg);
  }
}

/* ---------- 图片选择 ---------- */
const attachSheet = ref(false);
usePopupBack(attachSheet);
const attachActions = [{ name: "拍照" }, { name: "从相册选择" }];

function openAttach() {
  if (sending.value) return;
  attachSheet.value = true;
}

function onAttachSelect(action: { name?: string }) {
  attachSheet.value = false;
  if (action.name === "拍照") cameraInput.value?.click();
  else if (action.name === "从相册选择") galleryInput.value?.click();
}

async function onFilesPicked(e: Event) {
  const el = e.target as HTMLInputElement;
  const picked = Array.from(el.files ?? []);
  el.value = "";
  if (!picked.length) return;
  if (files.value.length + picked.length > 3) {
    showToast("最多添加 3 张图片");
  }
  for (const f of picked.slice(0, Math.max(0, 3 - files.value.length))) {
    if (!f.type.startsWith("image/")) continue;
    if (f.size > 12 * 1024 * 1024) {
      showToast(`「${f.name}」超过 12MB，已跳过`);
      continue;
    }
    try {
      const blob = await compressImage(f);
      files.value.push({
        id: shortId("img"),
        name: f.name || "图片",
        type: blob.type || f.type,
        size: blob.size,
        blob,
        url: URL.createObjectURL(blob),
      });
    } catch {
      showToast("图片读取失败");
    }
  }
  await scrollBottom();
}

/** 压缩到最长边 1600px：OCR 足够、内存占用可控；小图保留原图 */
async function compressImage(file: File): Promise<Blob> {
  if (file.size <= 900 * 1024) return file;
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const max = 1600;
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const c = canvas.getContext("2d");
    if (!c) return file;
    c.drawImage(img, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
    return blob ?? file;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("image load failed"));
    img.src = src;
  });
}

function removeFile(id: string) {
  const item = files.value.find((f) => f.id === id);
  if (item) URL.revokeObjectURL(item.url);
  files.value = files.value.filter((f) => f.id !== id);
}

/* ---------- 发送 ---------- */
async function send(raw?: string) {
  const text = (raw ?? input.value).trim();
  if (sending.value) return;
  if (!text && !files.value.length) return;
  if (!ctx.orgId) {
    showToast("请先在「我的」中选择组织");
    return;
  }

  speech?.abort();
  speechRecording.value = false;
  speechError.value = false;
  speechHint.value = "";
  const images = files.value;
  const userMsg: AgentMessage = {
    id: shortId("msg"),
    role: "user",
    text: text || "（图片）",
    at: Date.now(),
    images: images.length ? images : undefined,
  };
  messages.value.push(userMsg);
  persist(userMsg);
  input.value = "";
  files.value = [];
  resetTextarea();
  sending.value = true;
  stage.value = "context";
  ocrPercent.value = 0;

  const history = buildHistory();
  try {
    const draft = await service.analyze({
      text,
      images: images.map((img) => new File([img.blob], img.name, { type: img.type })),
      history,
      onStage: (s) => (stage.value = s),
      onOcrProgress: (p) => {
        stage.value = "ocr";
        ocrPercent.value = Math.round((p.progress ?? 0) * 100);
      },
    });
    pushAssistant(draft);
    vibrate(10);
  } catch (e) {
    const errMsg: AgentMessage = {
      id: shortId("msg"),
      role: "assistant",
      text: `处理失败：${e instanceof Error ? e.message : "未知错误"}`,
      at: Date.now(),
      error: true,
      engine: "local-rules",
    };
    messages.value.push(errMsg);
    persist(errMsg);
  } finally {
    sending.value = false;
    stage.value = "";
    ocrPercent.value = 0;
    await scrollBottom();
  }
}

function pushAssistant(draft: AgentDraft) {
  // 一条消息里识别出多个动作时，分开成多张卡片；每张单独确认，互不覆盖
  const queue: AgentDraft[] = [draft, ...(draft.followups ?? [])];
  for (const item of queue) {
    const msg: AgentMessage = {
      id: shortId("msg"),
      role: "assistant",
      text: item.reply,
      at: Date.now(),
      engine: item.engine,
      visionSource: item.visionSource,
      plan: item.plan,
      planStatus: item.plan ? "pending" : undefined,
      warning: item.warning,
      error: false,
      ...(item.usage && { usage: item.usage }),
    };
    messages.value.push(msg);
    persist(msg);
  }
}

function buildHistory(): AgentHistoryTurn[] {
  return messages.value
    .slice(-10)
    .filter((m) => !!m.text)
    .map((m) => ({
      role: m.role,
      text: m.text.slice(0, 300),
      ...(m.plan && { plan: m.plan }),
    }));
}

/* ---------- 方案操作 ---------- */
async function confirmPlan(msg: AgentMessage) {
  if (!msg.plan || msg.planStatus === "running") return;

  // 批量操作：卡片已经列出明细，再弹一次“具体确认”，明确数量/合计/不可撤销
  const batchPoint = msg.plan.kind === "point.adjust" && msg.plan.entries.length > 1;
  const batchSchedule = msg.plan.kind === "schedule.batchSubmit" && msg.plan.items.length > 1;
  if (batchPoint || batchSchedule) {
    try {
      await showConfirmDialog({
        title: "确认批量操作",
        message: batchPoint
          ? batchConfirmText(msg.plan as Extract<AgentPlan, { kind: "point.adjust" }>)
          : batchScheduleConfirmText(msg.plan as Extract<AgentPlan, { kind: "schedule.batchSubmit" }>),
        confirmButtonText: "确认执行",
        cancelButtonText: "再检查一下",
        messageAlign: "left",
      });
    } catch {
      return;
    }
  }

  msg.planStatus = "running";
  persist(msg);
  await scrollBottom();
  try {
    const result = await service.execute(msg.plan);
    msg.planStatus = result.ok ? "done" : "failed";
    msg.resultText = result.text;
      if (result.ok) {
      vibrate(25);
      showToast({ type: "success", message: "已执行" });
    } else {
      vibrate([20, 40, 20]);
      showToast("执行失败");
    }
  } catch (e) {
    msg.planStatus = "failed";
    msg.resultText = e instanceof Error ? e.message : "执行失败";
      showToast("执行失败");
  } finally {
    persist(msg);
    await scrollBottom();
  }
}

function batchConfirmText(plan: Extract<AgentPlan, { kind: "point.adjust" }>): string {
  const lines = plan.entries.slice(0, 8).map((e) => `${e.memberName}  ${formatSignedPoint(e.point)} 分`);
  if (plan.entries.length > 8) lines.push(`……等 ${plan.entries.length} 人`);
  const total = plan.entries.reduce((sum, e) => sum + e.point, 0);
  const extra = [
    plan.template ? `模板：${plan.template.name}` : "",
    plan.slot ? `时段：${plan.slot.name}` : "",
    plan.note ? `备注：${plan.note}` : "",
  ].filter(Boolean);
  return [
    `将为 ${plan.entries.length} 位成员执行 ${plan.entries.length} 条积分调整：`,
    ...lines,
    `合计：${formatSignedPoint(total)} 分`,
    ...extra,
    "",
    "确认后立即写入，无法在本机撤销。",
  ].join("\n");
}

function batchScheduleConfirmText(plan: Extract<AgentPlan, { kind: "schedule.batchSubmit" }>): string {
  const lines = plan.items.slice(0, 8).map(
    (x) => `「${x.scheduleTitle}」${x.targetType === "done" ? "完成" : "失败"}${x.slot ? `（${x.slot.name}）` : ""}`
  );
  if (plan.items.length > 8) lines.push(`……等 ${plan.items.length} 个日程`);
  return [
    `将提交 ${plan.items.length} 个日程：`,
    ...lines,
    "",
    "确认后立即提交，等待审核。",
  ].join("\n");
}

function cancelPlan(msg: AgentMessage) {
  msg.planStatus = "cancelled";
  persist(msg);
}

function openPlan(msg: AgentMessage) {
  if (msg.plan?.kind !== "navigate") return;
  msg.planStatus = "done";
  persist(msg);
  router.push(msg.plan.path);
}

function pickOption(msg: AgentMessage, value: string) {
  msg.planStatus = "cancelled";
  persist(msg);
  void send(value);
}

/* ---------- 输入框 ---------- */
function onInput() {
  resizeTextarea();
}

function resizeTextarea() {
  const el = textareaEl.value;
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
}

function resetTextarea() {
  const el = textareaEl.value;
  if (el) el.style.height = "38px";
}

function onKeydown(e: KeyboardEvent) {
  // 手机回车换行；桌面 Ctrl/Cmd + Enter 发送
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    void send();
  }
}

/* ---------- 模型 ---------- */
/* ---------- 设置 ---------- */
function goSettings() {
  router.push("/model-settings");
}

/* ---------- 清空 ---------- */
async function clearAll() {
  try {
    await showConfirmDialog({
      title: "清空对话",
      message: "会删除本机保存的对话和图片，且不可恢复。",
      confirmButtonText: "清空",
      confirmButtonColor: "#ee0a24",
    });
  } catch {
    return;
  }
  for (const m of messages.value) revokeImageUrls(m.images);
  messages.value = [];
  await clearMessages(auth.user?.id ?? "anon");
  showToast("已清空");
}

/* ---------- 预览 ---------- */
function previewImages(msg: AgentMessage) {
  const urls = (msg.images ?? []).map((x) => x.url);
  if (urls.length) showImagePreview({ images: urls, startPosition: 0 });
}

function previewSelected(img: AgentImage) {
  showImagePreview({ images: files.value.map((x) => x.url), startPosition: files.value.findIndex((x) => x.id === img.id) });
}

function vibrate(pattern: number | number[]) {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* 忽略 */
  }
}

/** 用量文案：输入/输出 + 缓存命中（DeepSeek 上下文缓存，多轮对话会重复命中前缀） */
function usageText(u?: AgentMessage["usage"]): string {
  if (!u || (u.promptTokens == null && u.completionTokens == null)) return "";
  const parts: string[] = [];
  if (u.promptTokens != null) parts.push(`输入 ${u.promptTokens}`);
  if (u.completionTokens != null) parts.push(`输出 ${u.completionTokens}`);
  if (u.cacheHitTokens) parts.push(`缓存命中 ${u.cacheHitTokens}`);
  if (u.rounds && u.rounds > 1) parts.push(`${u.rounds} 轮工具`);
  return parts.length ? `用量：${parts.join(" / ")} tokens` : "";
}

function fmtTime(at: number) {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function engineLabel(m: AgentMessage) {
  if (m.visionSource === "builtin-ai") return "端侧 AI 图片";
  if (m.visionSource === "external-api") return "外部 AI 图片";
  if (m.visionSource === "local-ocr") return "本机 OCR";
  if (m.engine === "external-api") return "大模型";
  return "大模型";
}
</script>

<template>
  <div class="agent-page">
    <!-- 顶栏：贴屏幕顶并处理 safe-area -->
    <header class="agent-header">
      <button type="button" class="icon-btn" aria-label="返回" @click="onBack">
        <van-icon name="arrow-left" size="20" />
      </button>
      <div class="head-main">
        <div class="head-title">本机助手</div>
        <div class="head-status">
          <span class="dot-live" :class="{ off: capabilities?.effective !== 'server' && capabilities?.effective !== 'external' }" />
          {{ modelLabel }}
          <span v-if="capabilities?.effective === 'server'" class="privacy-tag">Key 在后端</span>
          <span v-else-if="capabilities?.effective === 'external'" class="privacy-tag ext">自定义接口</span>
          <span v-else class="privacy-tag">未配置</span>
        </div>
      </div>
      <button type="button" class="icon-btn" aria-label="AI 模型设置" @click="goSettings">
        <van-icon name="setting-o" size="19" />
      </button>
      <button type="button" class="icon-btn" aria-label="清空对话" @click="clearAll">
        <van-icon name="delete-o" size="19" />
      </button>
    </header>

    <!-- 消息区 -->
    <main ref="listEl" class="agent-list" aria-live="polite">
      <div v-if="historyLoading" class="load-hint">正在读取本机对话…</div>

      <div v-else-if="empty" class="empty-wrap">
        <div class="empty-icon"><van-icon name="chat-o" size="30" /></div>
        <h1>今天想快速做什么？</h1>
        <p class="empty-sub">文字或图片告诉我，我先生成草案，<b>你确认后才会执行</b>。</p>

        <!-- 本机能力卡 -->
        <section class="cap-card">
          <div class="cap-head">
            <span><van-icon name="shield-o" /> 大模型理解 · 写操作需确认</span>
            <span class="cap-actions">
              <button type="button" class="cap-btn ghost" @click="goSettings">设置</button>
            </span>
          </div>
          <p class="cap-detail">{{ modelDetail || "正在检测大模型配置…" }}</p>
        </section>

        <div class="suggestions">
          <button v-for="s in suggestions" :key="s" type="button" class="sug" @click="send(s)">{{ s }}</button>
        </div>

        <div class="privacy-note">
          <van-icon name="info-o" />
          所有文字理解都交给大模型；图片在模型不支持视觉时走本机 OCR。文字会发送到模型服务（服务端代理或你配置的地址），所有写操作都会先弹出确认卡片。
        </div>
      </div>

      <template v-else>
        <div v-if="pendingCount" class="pending-banner" role="status">
          <van-icon name="warning-o" />
          有 {{ pendingCount }} 个操作待你确认，确认后才会写入
        </div>
        <div v-for="m in messages" :key="m.id" class="msg" :class="m.role">
          <div class="avatar" :class="m.role">{{ m.role === "assistant" ? "AI" : "我" }}</div>
          <div class="bubble-wrap">
            <div class="bubble" :class="{ error: m.error, 'has-plan': !!m.plan }">
              <div v-if="m.images?.length" class="msg-images">
                <button
                  v-for="img in m.images"
                  :key="img.id"
                  type="button"
                  class="msg-img"
                  :aria-label="`预览 ${img.name}`"
                  @click="previewImages(m)"
                >
                  <img :src="img.url" :alt="img.name" loading="lazy" />
                </button>
              </div>
              <p v-if="m.text" class="msg-text">{{ m.text }}</p>
              <p v-if="m.warning && !m.plan" class="msg-warning"><van-icon name="warning-o" /> {{ m.warning }}</p>
              <p v-if="m.engine === 'external-api'" class="msg-external">
                由大模型生成 · 内容已发送到模型服务
              </p>

              <AgentPlanCard
                v-if="m.plan"
                :plan="m.plan"
                :status="m.planStatus"
                :result-text="m.resultText"
                :warning="m.warning"
                @confirm="confirmPlan(m)"
                @edit="openEditor(m)"
                @cancel="cancelPlan(m)"
                @open="openPlan(m)"
                @option="(v) => pickOption(m, v)"
              />

              <div class="msg-meta">
                <span>{{ engineLabel(m) }}</span>
                <span v-if="usageText(m.usage)" class="meta-usage">{{ usageText(m.usage) }}</span>
                <span v-if="m.warning && !m.plan" class="meta-warn">已降级</span>
                <span>{{ fmtTime(m.at) }}</span>
              </div>
            </div>
          </div>
        </div>
      </template>

      <div v-if="sending" class="msg assistant">
        <div class="avatar assistant">AI</div>
        <div class="bubble typing">
          <span class="typing-dots"><i /><i /><i /></span>
          <span class="typing-text">{{ stageText }}</span>
        </div>
      </div>
    </main>

    <!-- 输入区：用 --app-vvh + safe-area，键盘弹出时随 visualViewport 收缩 -->
    <footer class="agent-composer" :class="{ 'has-files': files.length }">
      <div v-if="files.length" class="file-strip">
        <div v-for="f in files" :key="f.id" class="file-thumb">
          <button type="button" class="thumb-img" :aria-label="`预览 ${f.name}`" @click="previewSelected(f)">
            <img :src="f.url" :alt="f.name" />
          </button>
          <button type="button" class="thumb-del" aria-label="移除图片" @click="removeFile(f.id)">×</button>
        </div>
        <span class="file-count">{{ files.length }}/3</span>
      </div>

      <div v-if="speechRecording || speechHint" class="speech-status" :class="{ live: speechRecording, bad: speechError }" role="status">
        <span v-if="speechRecording" class="speech-dot" />
        {{ speechHint }}
      </div>

      <div class="composer-row">
        <button type="button" class="attach-btn" aria-label="添加图片" :disabled="sending" @click="openAttach">
          <van-icon name="photograph" size="21" />
        </button>
        <button
          v-if="speechSupported"
          type="button"
          class="mic-btn"
          :class="{ recording: speechRecording }"
          :aria-label="speechRecording ? '结束语音输入' : '语音输入'"
          :disabled="sending"
          @click="toggleSpeech"
        >
          <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
            <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M9 21h6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
          </svg>
        </button>
        <textarea
          ref="textareaEl"
          v-model="input"
          class="composer-input"
          rows="1"
          enterkeyhint="send"
          placeholder="说一句话，或发一张签到表…"
          aria-label="输入指令"
          :disabled="sending"
          @input="onInput"
          @keydown="onKeydown"
        />
        <button type="button" class="send-btn" :disabled="!canSend" aria-label="发送" @click="send()">
          <van-icon name="guide-o" size="20" />
        </button>
      </div>
      <div class="composer-foot">
        <span>{{
          speechProviderId === "aliyun"
            ? "语音由阿里云识别"
            : speechSupported
              ? "语音仅填入输入框"
              : "仅本机处理"
        }}</span>
        <span>AI 生成草案 · 你确认后执行</span>
      </div>
      <input ref="cameraInput" type="file" accept="image/*" capture="environment" hidden @change="onFilesPicked" />
      <input ref="galleryInput" type="file" accept="image/*" multiple hidden @change="onFilesPicked" />
    </footer>

    <van-action-sheet
      v-model:show="attachSheet"
      :actions="attachActions"
      cancel-text="取消"
      round
      close-on-click-action
      @select="onAttachSelect"
    />

    <!-- 方案二次编辑（改完仍是待确认，确认后才写库） -->
    <AgentPlanEditor
      v-if="editMsg?.plan"
      v-model:show="editing"
      :plan="editMsg.plan"
      :members="editOptions.members"
      :templates="editOptions.templates"
      :slots="editOptions.slots"
      @save="saveEdited"
    />
  </div>
</template>

<style scoped>
.agent-page {
  position: fixed;
  top: var(--app-vv-top, 0px);
  left: 0;
  right: 0;
  height: var(--app-vvh, 100dvh);
  min-height: 320px;
  display: flex;
  flex-direction: column;
  background: #f5f7fb;
  z-index: 1500;
  overflow: hidden;
}

/* ---------- 顶栏 ---------- */
.agent-header {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: calc(8px + env(safe-area-inset-top)) 10px 8px;
  background: rgba(255, 255, 255, 0.96);
  border-bottom: 1px solid #eef0f4;
  backdrop-filter: blur(10px);
}
.icon-btn {
  width: 40px;
  height: 40px;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 12px;
  background: transparent;
  color: #323233;
  touch-action: manipulation;
}
.icon-btn:active {
  background: #f2f3f5;
}
.head-main {
  flex: 1;
  min-width: 0;
  text-align: center;
}
.head-title {
  font-size: 16px;
  font-weight: 700;
  color: #1c1c1e;
  line-height: 1.25;
}
.head-status {
  margin-top: 3px;
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 4px;
  font-size: 10px;
  color: #969799;
  white-space: nowrap;
}
.dot-live {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #07c160;
  box-shadow: 0 0 0 2px rgba(7, 193, 96, 0.14);
}
.dot-live.off {
  background: #ff976a;
  box-shadow: 0 0 0 2px rgba(255, 151, 106, 0.14);
}
.privacy-tag {
  padding: 0 5px;
  border: 1px solid #d9e9ff;
  border-radius: 999px;
  color: #1989fa;
  background: #f1f7ff;
  line-height: 15px;
}

/* ---------- 消息列表 ---------- */
.agent-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding: 14px 12px calc(12px + env(safe-area-inset-bottom));
  overscroll-behavior: contain;
}
.load-hint {
  margin-top: 30vh;
  text-align: center;
  font-size: 13px;
  color: #969799;
}
.empty-wrap {
  max-width: 520px;
  margin: 0 auto;
  padding: 18px 4px 8px;
  text-align: center;
}
.empty-icon {
  width: 64px;
  height: 64px;
  margin: 0 auto 12px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  border-radius: 20px;
  background: linear-gradient(135deg, #1989fa, #7c5cff);
  box-shadow: 0 10px 26px rgba(80, 90, 220, 0.28);
}
.empty-wrap h1 {
  margin: 0;
  font-size: 20px;
  color: #1c1c1e;
}
.empty-sub {
  margin: 8px 12px 0;
  font-size: 13px;
  line-height: 1.6;
  color: #646566;
}
.cap-card {
  margin-top: 16px;
  padding: 12px;
  text-align: left;
  border-radius: 14px;
  background: #fff;
  border: 1px solid #e6eefc;
  box-shadow: 0 6px 20px rgba(30, 70, 160, 0.06);
}
.cap-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: #323233;
  font-weight: 600;
}
.cap-head :deep(.van-icon) {
  color: #1989fa;
}
.cap-btn {
  flex: none;
  min-height: 32px;
  padding: 0 10px;
  border: 0;
  border-radius: 999px;
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  background: #1989fa;
  touch-action: manipulation;
}
.cap-detail {
  margin: 7px 0 0;
  font-size: 11px;
  line-height: 1.55;
  color: #969799;
}
.cap-progress {
  margin-top: 9px;
  font-size: 11px;
  color: #1989fa;
}
.cap-bar {
  height: 5px;
  margin-bottom: 5px;
  border-radius: 999px;
  background: #e8f3ff;
  overflow: hidden;
}
.cap-bar span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #1989fa, #7c5cff);
  transition: width 0.25s ease;
}
.suggestions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 16px;
}
.sug {
  min-height: 36px;
  padding: 0 13px;
  border: 1px solid #dbe8fb;
  border-radius: 999px;
  background: #fff;
  color: #1989fa;
  font-size: 12px;
  touch-action: manipulation;
}
.sug:active {
  background: #f1f7ff;
}
.privacy-note {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  margin-top: 18px;
  font-size: 10px;
  color: #b0b3b8;
  line-height: 1.5;
}

/* ---------- 气泡 ---------- */
.msg {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 14px;
}
.msg.user {
  flex-direction: row-reverse;
}
.avatar {
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  color: #fff;
  background: linear-gradient(135deg, #1989fa, #7c5cff);
  box-shadow: 0 3px 8px rgba(50, 70, 160, 0.18);
}
.avatar.user {
  background: #323233;
  box-shadow: none;
}
.bubble-wrap {
  max-width: 82%;
  min-width: 0;
}
.msg.user .bubble-wrap {
  max-width: 78%;
}
.bubble {
  padding: 9px 12px;
  border-radius: 14px;
  background: #fff;
  border-top-left-radius: 4px;
  box-shadow: 0 2px 8px rgba(20, 40, 80, 0.05);
}
.msg.user .bubble {
  background: #1989fa;
  color: #fff;
  border-top-left-radius: 14px;
  border-top-right-radius: 4px;
}
.bubble.error {
  background: #fff2f0;
}
.msg-text {
  margin: 0;
  font-size: 14px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
}
.msg.user .msg-text {
  color: #fff;
}
.meta-usage {
  color: #b0b3b8;
}
.msg-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 6px;
  font-size: 10px;
  color: #b0b3b8;
}
.msg-external {
  margin: 7px 0 0;
  font-size: 10px;
  color: #e37318;
}
.msg-warning {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  margin: 7px 0 0;
  padding: 6px 8px;
  border-radius: 8px;
  background: #fff8ec;
  color: #e37318;
  font-size: 11px;
  line-height: 1.5;
}
.msg.user .msg-meta {
  color: rgba(255, 255, 255, 0.7);
}
.meta-warn {
  color: #e37318;
}
.msg-images {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 6px;
}
.msg-img {
  width: 76px;
  height: 76px;
  padding: 0;
  border: 0;
  border-radius: 10px;
  overflow: hidden;
  background: #eef0f4;
  touch-action: manipulation;
}
.msg-img img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.typing {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 38px;
}
.typing-dots {
  display: inline-flex;
  gap: 3px;
}
.typing-dots i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #1989fa;
  animation: typing-bounce 1.1s infinite ease-in-out;
}
.typing-dots i:nth-child(2) {
  animation-delay: 0.15s;
}
.typing-dots i:nth-child(3) {
  animation-delay: 0.3s;
}
.typing-text {
  font-size: 11px;
  color: #969799;
}
@keyframes typing-bounce {
  0%,
  80%,
  100% {
    transform: translateY(0);
    opacity: 0.45;
  }
  40% {
    transform: translateY(-3px);
    opacity: 1;
  }
}

/* ---------- 输入区 ---------- */
.agent-composer {
  flex: none;
  padding: 8px 10px calc(8px + env(safe-area-inset-bottom));
  background: rgba(255, 255, 255, 0.98);
  border-top: 1px solid #eef0f4;
}
.file-strip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 2px 8px;
  overflow-x: auto;
}
.file-thumb {
  position: relative;
  flex: none;
  width: 52px;
  height: 52px;
}
.thumb-img {
  width: 52px;
  height: 52px;
  padding: 0;
  border: 0;
  border-radius: 10px;
  overflow: hidden;
  background: #eef0f4;
}
.thumb-img img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.thumb-del {
  position: absolute;
  top: -6px;
  right: -6px;
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.62);
  color: #fff;
  font-size: 13px;
  line-height: 1;
}
.file-count {
  flex: none;
  font-size: 11px;
  color: #969799;
}
.composer-row {
  display: flex;
  align-items: flex-end;
  gap: 7px;
}
.attach-btn,
.send-btn {
  flex: none;
  width: 40px;
  height: 40px;
  border: 0;
  border-radius: 13px;
  display: flex;
  align-items: center;
  justify-content: center;
  touch-action: manipulation;
}
.attach-btn {
  background: #f2f4f7;
  color: #646566;
}
.send-btn {
  background: #1989fa;
  color: #fff;
  transition: opacity 0.15s ease, transform 0.15s ease;
}
.send-btn:disabled {
  opacity: 0.4;
}
.send-btn:not(:disabled):active {
  transform: scale(0.94);
}
.composer-input {
  flex: 1;
  min-width: 0;
  height: 38px;
  max-height: 120px;
  padding: 9px 12px;
  border: 1px solid #e5e8ee;
  border-radius: 13px;
  background: #f7f8fa;
  color: #1c1c1e;
  font-size: 16px; /* 16px 防止 iOS 聚焦时自动放大 */
  line-height: 20px;
  resize: none;
  outline: none;
  font-family: inherit;
  -webkit-appearance: none;
}
.composer-input:focus {
  border-color: #b9d7fb;
  background: #fff;
}
.composer-foot {
  display: flex;
  justify-content: space-between;
  padding: 5px 3px 0;
  font-size: 9px;
  color: #c8c9cc;
}

@media (prefers-reduced-motion: reduce) {
  .typing-dots i {
    animation: none;
  }
}

.pending-banner {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  margin: 0 0 10px;
  padding: 7px 10px;
  border-radius: 10px;
  background: #fff8ec;
  color: #e37318;
  font-size: 12px;
  line-height: 1.4;
}

.mic-btn {
  flex: none;
  width: 40px;
  height: 40px;
  border: 0;
  border-radius: 13px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #f2f4f7;
  color: #646566;
  touch-action: manipulation;
}
.mic-btn.recording {
  background: #fff1f0;
  color: #ee0a24;
  animation: mic-pulse 1.2s ease-in-out infinite;
}
.mic-btn:disabled {
  opacity: 0.4;
}
@keyframes mic-pulse {
  0%,
  100% {
    box-shadow: 0 0 0 0 rgba(238, 10, 36, 0.25);
  }
  50% {
    box-shadow: 0 0 0 6px rgba(238, 10, 36, 0);
  }
}
.speech-status {
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 0 2px 7px;
  padding: 6px 9px;
  border-radius: 9px;
  background: #f2f7ff;
  color: #1989fa;
  font-size: 11px;
  line-height: 1.45;
}
.speech-status.bad {
  background: #fff2f0;
  color: #ee0a24;
}
.speech-dot {
  width: 7px;
  height: 7px;
  flex: none;
  border-radius: 50%;
  background: #ee0a24;
  animation: speech-blink 1s ease-in-out infinite;
}
@keyframes speech-blink {
  50% {
    opacity: 0.25;
  }
}

.cap-actions {
  display: flex;
  gap: 6px;
  flex: none;
}
.cap-btn.ghost {
  color: #1989fa;
  background: #f2f6ff;
}
.privacy-tag.ext {
  border-color: #ffe0c2;
  color: #e37318;
  background: #fff7ed;
}
</style>
