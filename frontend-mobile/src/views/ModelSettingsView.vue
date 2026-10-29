<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { showConfirmDialog, showToast } from "vant";
import { useSafeBack } from "@app/composables/navigation";
import { useAuthStore } from "@/stores/auth";
import { BuiltinAgent, detectBuiltinCapabilities, type BuiltinCapabilities } from "@app/agent/builtin";
import { clearMessages } from "@app/agent/history";
import {
  chatEndpoint,
  clearExternalConfig,
  isExternalConfigured,
  loadModelSettings,
  normalizeBaseUrl,
  saveModelSettings,
  validateExternalConfig,
  type AgentModelMode,
  type AgentModelSettings,
} from "@app/agent/settings";
import { testExternalConnection } from "@app/agent/external";
import { browserSpeechSupported, createSpeechProvider } from "@app/agent/speech";
import { request } from "@/api/http";

const onBack = useSafeBack("/profile");
const auth = useAuthStore();

const form = reactive<AgentModelSettings>(loadModelSettings());
const builtin = ref<BuiltinCapabilities | null>(null);
const checking = ref(true);
const saving = ref(false);
const testing = ref(false);
const testingAsr = ref(false);
const showKey = ref(false);
const downloadPercent = ref<number | null>(null);
const testResult = ref<{ ok: boolean; message: string } | null>(null);
const asrResult = ref<{ ok: boolean; message: string } | null>(null);
const asrProfiles = ref<{ id: string; label: string }[]>([]);
const asrDefaultId = ref("");
const asrProfilesError = ref("");
const showAsrProfiles = ref(false);
const deviceAgent = new BuiltinAgent();
const speechSupported = browserSpeechSupported();
const aliyunSpeechSupported = createSpeechProvider("aliyun").available();

const MODES: { value: AgentModelMode; title: string; desc: string }[] = [
  { value: "auto", title: "自动（推荐）", desc: "优先端侧 AI，没有则用外部接口，最后回落本地规则" },
  { value: "device", title: "仅端侧 AI", desc: "只用 Chrome/Edge 本机模型；不可用时用本地规则" },
  { value: "external", title: "仅外部接口", desc: "使用你配置的 OpenAI 兼容接口；失败回落本地规则" },
  { value: "rules", title: "仅本地规则", desc: "完全不用模型，只做确定性的中文指令解析" },
];

const modeDesc = computed(() => MODES.find((m) => m.value === form.mode)?.desc ?? "");
const externalConfigured = computed(() => isExternalConfigured(form.external));
const endpointPreview = computed(() => chatEndpoint(form.external.baseUrl));

const effectiveHint = computed(() => {
  const deviceReady = builtin.value?.text === "available";
  if (form.mode === "rules") return "本地规则";
  if (form.mode === "device") return deviceReady ? "端侧 AI" : "本地规则（端侧不可用）";
  if (form.mode === "external") return externalConfigured.value ? "外部接口" : "本地规则（外部未配置）";
  return deviceReady ? "端侧 AI" : externalConfigured.value ? "外部接口" : "本地规则";
});

const selectedProfileLabel = computed(() => {
  const id = form.aliyunProfile || asrDefaultId.value;
  return asrProfiles.value.find((p) => p.id === id)?.label || "默认语音项目";
});

const asrProfileActions = computed(() =>
  asrProfiles.value.map((p) => ({ name: p.label, id: p.id }))
);

const deviceStatus = computed(() => {
  const b = builtin.value;
  if (checking.value) return "检测中…";
  if (!b?.promptApi) return "不可用";
  if (b.text === "available") return "可用";
  if (b.text === "downloadable") return "可下载";
  if (b.text === "downloading") return "下载中";
  return "不可用";
});

const deviceDetail = computed(() => {
  const b = builtin.value;
  if (!b) return "正在检测浏览器端侧模型能力…";
  if (!b.promptApi) return b.reason ?? "当前浏览器没有端侧 Prompt API";
  if (b.text === "available") return "Gemini Nano 在本机运行，文字/图片不会离开设备";
  if (b.text === "downloadable") return "浏览器支持端侧 AI，首次启用需要下载模型（仅一次）";
  if (b.text === "downloading") return "模型下载中，请稍候";
  return b.reason ?? "端侧模型不可用，助手会自动使用外部接口或本地规则";
});

onMounted(async () => {
  void loadAsrProfiles();
  try {
    builtin.value = await detectBuiltinCapabilities();
  } catch {
    builtin.value = null;
  } finally {
    checking.value = false;
  }
});

onBeforeUnmount(() => {
  deviceAgent.destroy();
});

async function loadAsrProfiles() {
  try {
    const d = await request<{
      profiles: { id: string; label: string }[];
      defaultId: string;
      configured: boolean;
    }>({ method: "GET", url: "/asr/profiles" });
    asrProfiles.value = d.profiles ?? [];
    asrDefaultId.value = d.defaultId || asrProfiles.value[0]?.id || "";
    if (!form.aliyunProfile || !asrProfiles.value.some((p) => p.id === form.aliyunProfile)) {
      form.aliyunProfile = asrDefaultId.value;
    }
    asrProfilesError.value = d.configured ? "" : "后端未配置阿里云语音，请先设置 ALIYUN_ASR_*";
  } catch (e) {
    asrProfiles.value = [];
    asrDefaultId.value = "";
    asrProfilesError.value = e instanceof Error ? e.message : "读取语音模型项目失败";
  }
}

function onPickAsrProfile(action: { id?: string }) {
  if (action.id) form.aliyunProfile = action.id;
  showAsrProfiles.value = false;
  asrResult.value = null;
}

async function enableDevice() {
  if (downloadPercent.value != null) return;
  downloadPercent.value = 0;
  try {
    const ok = await deviceAgent.enable((p) => {
      downloadPercent.value = p.percent;
    });
    if (ok) {
      showToast({ type: "success", message: "端侧模型已启用" });
      builtin.value = await detectBuiltinCapabilities();
    } else {
      showToast("端侧模型启用失败，可改用外部接口或本地规则");
    }
  } catch {
    showToast("端侧模型启用失败");
  } finally {
    downloadPercent.value = null;
  }
}

async function testExternal() {
  const errors = validateExternalConfig(form.external);
  if (errors.length) {
    testResult.value = { ok: false, message: errors[0] };
    showToast(errors[0]);
    return;
  }
  testing.value = true;
  testResult.value = null;
  try {
    form.external.baseUrl = normalizeBaseUrl(form.external.baseUrl);
    testResult.value = await testExternalConnection({ ...form.external });
    showToast({ type: testResult.value.ok ? "success" : "fail", message: testResult.value.message });
  } catch (e) {
    testResult.value = { ok: false, message: e instanceof Error ? e.message : "连接失败" };
    showToast(testResult.value.message);
  } finally {
    testing.value = false;
  }
}

async function testAliyun() {
  testingAsr.value = true;
  asrResult.value = null;
  try {
    const d = await request<{
      appKey: string;
      expireTime: number;
      wsUrl: string;
      profileLabel: string;
      profileId: string;
    }>({
      method: "GET",
      url: "/asr/token",
      ...(form.aliyunProfile ? { params: { profile: form.aliyunProfile } } : {}),
    });
    const expire = d.expireTime ? new Date(d.expireTime * 1000).toLocaleString() : "未知";
    asrResult.value = {
      ok: true,
      message: `阿里云配置可用：${d.profileLabel || d.profileId || "默认项目"} · AppKey ${d.appKey.slice(0, 4)}… · Token 有效期至 ${expire}`,
    };
    showToast({ type: "success", message: "阿里云语音配置可用" });
  } catch (e) {
    asrResult.value = { ok: false, message: e instanceof Error ? e.message : "阿里云配置检测失败" };
    showToast(asrResult.value.message);
  } finally {
    testingAsr.value = false;
  }
}

async function save() {
  const usesExternal = form.mode === "external" || (form.mode === "auto" && form.external.enabled);
  if (form.mode === "external" && !form.external.enabled) {
    showToast("「仅外部接口」模式需要先启用外部接口");
    return;
  }
  if (usesExternal) {
    const errors = validateExternalConfig(form.external);
    if (errors.length) {
      showToast(errors[0]);
      return;
    }
  }
  saving.value = true;
  try {
    form.external.baseUrl = normalizeBaseUrl(form.external.baseUrl);
    saveModelSettings({
      mode: form.mode,
      external: { ...form.external },
      speechProvider: form.speechProvider,
      aliyunProfile: form.aliyunProfile,
    });
    showToast({ type: "success", message: "设置已保存，下次对话生效" });
  } catch {
    showToast("保存失败，请检查浏览器存储权限");
  } finally {
    saving.value = false;
  }
}

async function clearExternal() {
  try {
    await showConfirmDialog({
      title: "清除外部接口",
      message: "会删除本机保存的 Base URL、API Key 和模型名，并关闭外部接口。",
      confirmButtonText: "清除",
      confirmButtonColor: "#ee0a24",
    });
  } catch {
    return;
  }
  Object.assign(form, clearExternalConfig(form));
  saveModelSettings({
    mode: form.mode,
    external: { ...form.external },
    speechProvider: form.speechProvider,
    aliyunProfile: form.aliyunProfile,
  });
  testResult.value = null;
  showToast("已清除外部接口配置");
}

async function clearChats() {
  try {
    await showConfirmDialog({
      title: "清空 AI 对话",
      message: "会删除本机保存的 AI 对话、确认卡记录和图片。",
      confirmButtonText: "清空",
      confirmButtonColor: "#ee0a24",
    });
  } catch {
    return;
  }
  await clearMessages(auth.user?.id ?? "anon");
  showToast("已清空本机对话");
}

function onModeChange(mode: AgentModelMode) {
  form.mode = mode;
  // 选“仅外部接口”时自动打开开关，避免保存时才发现没启用
  if (mode === "external") form.external.enabled = true;
}
</script>

<template>
  <div>
    <van-nav-bar title="AI 模型设置" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack" />

    <div class="page settings-page">
      <div class="m-card intro">
        <div class="intro-title">AI 理解在哪运行？</div>
        <p>
          默认优先使用浏览器端侧模型（Gemini Nano），没有则用你配置的外部接口，最后回落本地规则。
          所有写操作仍会先显示确认卡，只有你点「确认执行」才会写入。
        </p>
      </div>

      <!-- 运行模式 -->
      <div class="sec-title">运行模式</div>
      <van-radio-group v-model="form.mode">
        <van-cell-group inset>
          <van-cell
            v-for="m in MODES"
            :key="m.value"
            clickable
            :title="m.title"
            :label="m.desc"
            @click="onModeChange(m.value)"
          >
            <template #right-icon>
              <van-radio :name="m.value" checked-color="#1989fa" />
            </template>
          </van-cell>
        </van-cell-group>
      </van-radio-group>
      <p class="hint">当前生效：<b>{{ effectiveHint }}</b> · {{ modeDesc }}</p>

      <!-- 语音输入 -->
      <div class="sec-title">语音输入</div>
      <van-radio-group v-model="form.speechProvider">
        <van-cell-group inset>
          <van-cell
            title="浏览器原生"
            :label="speechSupported ? '零配置；Chrome/Edge 可能由浏览器厂商云端识别' : '当前浏览器不支持'"
            clickable
            @click="form.speechProvider = 'browser'"
          >
            <template #right-icon><van-radio name="browser" checked-color="#1989fa" /></template>
          </van-cell>
          <van-cell
            title="阿里云 ASR"
            :label="aliyunSpeechSupported ? '实时中文识别；音频会上传阿里云，需要后端配置 ALIYUN_ASR_*' : '当前浏览器不支持麦克风/AudioWorklet'"
            clickable
            @click="form.speechProvider = 'aliyun'"
          >
            <template #right-icon><van-radio name="aliyun" checked-color="#1989fa" /></template>
          </van-cell>
        </van-cell-group>
      </van-radio-group>
      <div v-if="form.speechProvider === 'aliyun'" class="asr-box">
        <van-cell
          title="模型项目"
          :value="selectedProfileLabel"
          is-link
          :border="false"
          class="asr-profile-cell"
          @click="showAsrProfiles = true"
        />
        <p v-if="asrProfilesError" class="asr-error">{{ asrProfilesError }}</p>
        <p v-else class="asr-note">
          模型由阿里云智能语音项目决定。常见项目：Paraformer 实时、Fun-ASR 实时、SenseVoice
          等。后端用 <span class="mono">ALIYUN_ASR_PROFILES</span> 配置多个项目后，这里即可切换。
        </p>
        <p class="warn-text asr-warn">
          <van-icon name="warning-o" />
          使用阿里云时，麦克风音频会实时上传阿里云进行识别；识别文字只填入输入框，不自动发送。AccessKey 只在后端使用。
        </p>
        <div v-if="asrResult" class="test-result" :class="{ bad: !asrResult.ok }">
          <van-icon :name="asrResult.ok ? 'passed' : 'warning-o'" />
          {{ asrResult.message }}
        </div>
        <van-button block round size="small" :loading="testingAsr" @click="testAliyun">测试阿里云配置</van-button>
      </div>
      <p class="hint">
        语音转换结果会先进入输入框，你核对/编辑后自行发送；写操作仍要经过确认卡。
      </p>

      <!-- 端侧模型 -->
      <div class="sec-title">端侧模型（本机）</div>
      <van-cell-group inset>
        <van-cell title="Prompt API" :value="deviceStatus" />
        <van-cell title="图片输入" :value="builtin?.image === 'available' ? '支持' : '不支持 / 走 OCR'" />
        <van-cell title="说明" :label="deviceDetail" />
      </van-cell-group>
      <div v-if="downloadPercent != null" class="download-box">
        <div class="download-bar"><span :style="{ width: `${downloadPercent}%` }" /></div>
        <span>正在下载端侧模型 {{ downloadPercent }}%（仅一次）</span>
      </div>
      <van-button
        v-if="builtin?.promptApi && builtin?.text !== 'available'"
        block
        round
        type="primary"
        plain
        class="action-btn"
        :loading="downloadPercent != null"
        @click="enableDevice"
      >
        启用 / 下载端侧模型
      </van-button>

      <!-- 外部接口 -->
      <div class="sec-title">外部接口（OpenAI 兼容）</div>
      <van-cell-group inset>
        <van-cell title="启用外部接口" label="关闭时只使用端侧/本地规则">
          <template #right-icon>
            <van-switch v-model="form.external.enabled" size="22px" />
          </template>
        </van-cell>
        <van-field
          v-model="form.external.baseUrl"
          label="Base URL"
          placeholder="https://api.deepseek.com/v1"
          clearable
          autocomplete="off"
        />
        <van-field
          v-model="form.external.apiKey"
          label="API Key"
          placeholder="可空（本机 Ollama 等）"
          :type="showKey ? 'text' : 'password'"
          autocomplete="off"
        >
          <template #right-icon>
            <van-icon :name="showKey ? 'eye-o' : 'closed-eye'" class="eye" @click="showKey = !showKey" />
          </template>
        </van-field>
        <van-field
          v-model="form.external.model"
          label="模型名"
          placeholder="deepseek-chat / qwen2.5:7b"
          clearable
          autocomplete="off"
        />
        <van-field
          v-model.number="form.external.temperature"
          label="温度"
          type="number"
          placeholder="0 ~ 1.5"
        >
          <template #button><span class="unit">默认 0.2</span></template>
        </van-field>
        <van-cell title="接口支持图片输入" label="不支持时：图片先走本机 OCR，再把文字交给外部模型">
          <template #right-icon>
            <van-switch v-model="form.external.supportsVision" size="22px" />
          </template>
        </van-cell>
      </van-cell-group>
      <p class="hint">
        实际请求：<span class="mono">{{ endpointPreview || "未填写" }}</span><br />
        浏览器直连要求接口允许 CORS；Ollama 需设置 <span class="mono">OLLAMA_ORIGINS</span>，或通过你自己的反向代理暴露。
      </p>
      <div v-if="testResult" class="test-result" :class="{ bad: !testResult.ok }">
        <van-icon :name="testResult.ok ? 'passed' : 'warning-o'" />
        {{ testResult.message }}
      </div>
      <van-button block round class="action-btn" :loading="testing" @click="testExternal">
        测试连接
      </van-button>
      <p class="warn-text">
        <van-icon name="warning-o" />
        启用外部接口后，你的文字/图片会发送到上面配置的地址，不再是纯本机处理。API Key
        仅保存在本机浏览器，不会写入对话记录。
      </p>

      <!-- 本机数据 -->
      <div class="sec-title">本机数据</div>
      <van-cell-group inset>
        <van-cell title="清空 AI 对话与图片" is-link @click="clearChats" />
        <van-cell title="清除外部接口配置" is-link @click="clearExternal" />
      </van-cell-group>
    </div>

    <van-action-sheet
      v-model:show="showAsrProfiles"
      :actions="asrProfileActions"
      cancel-text="取消"
      round
      close-on-click-action
      @select="onPickAsrProfile"
    />

    <div class="save-bar">
      <van-button block round type="primary" :loading="saving" @click="save">保存设置</van-button>
    </div>
  </div>
</template>

<style scoped>
.settings-page {
  padding-bottom: calc(96px + max(var(--app-kb), var(--safe-bottom)));
}
.intro {
  background: #f2f7ff;
  border: 1px solid #dceaff;
}
.intro-title {
  font-size: 14px;
  font-weight: 700;
  color: #1c1c1e;
}
.intro p {
  margin: 6px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: #646566;
}
.sec-title {
  padding: 14px 4px 8px;
  font-size: 13px;
  font-weight: 600;
  color: #646566;
}
.hint {
  margin: 8px 4px 0;
  font-size: 11px;
  line-height: 1.55;
  color: #969799;
  word-break: break-all;
}
.hint b {
  color: #1989fa;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.action-btn {
  margin-top: 10px;
}
.download-box {
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: 10px;
  background: #f2f7ff;
  font-size: 11px;
  color: #1989fa;
}
.download-bar {
  height: 5px;
  margin-bottom: 6px;
  border-radius: 999px;
  background: #dceaff;
  overflow: hidden;
}
.download-bar span {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #1989fa, #7c5cff);
  transition: width 0.25s ease;
}
.eye {
  color: #969799;
  padding: 4px;
}
.unit {
  font-size: 11px;
  color: #c8c9cc;
}
.test-result {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 9px;
  background: #f0fff5;
  color: #07c160;
  font-size: 12px;
  line-height: 1.5;
}
.test-result.bad {
  background: #fff2f0;
  color: #ee0a24;
}
.warn-text {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  margin: 10px 4px 0;
  padding: 8px 10px;
  border-radius: 9px;
  background: #fff8ec;
  color: #e37318;
  font-size: 11px;
  line-height: 1.55;
}
.asr-box {
  margin-top: 10px;
  padding: 10px 12px;
  border-radius: 12px;
  background: #fff;
  border: 1px solid #f0e2cf;
}
.asr-warn {
  margin: 0 0 8px;
}
.asr-profile-cell {
  margin: 0 -12px;
  border-bottom: 1px solid #f2f3f5;
}
.asr-note,
.asr-error {
  margin: 8px 0;
  font-size: 11px;
  line-height: 1.55;
  color: #969799;
}
.asr-error {
  color: #ee0a24;
}
.asr-box :deep(.van-button) {
  margin-top: 8px;
}
.save-bar {
  position: fixed;
  left: 12px;
  right: 12px;
  bottom: calc(12px + max(var(--app-kb), var(--safe-bottom)));
  z-index: 5;
  padding: 8px;
  border-radius: 18px;
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(8px);
  box-shadow: 0 4px 18px rgba(0, 0, 0, 0.1);
}
</style>
