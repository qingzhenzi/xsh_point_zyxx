<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { showConfirmDialog, showToast } from "vant";
import { useSafeBack } from "@app/composables/navigation";
import { useAuthStore } from "@/stores/auth";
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
const saving = ref(false);
const testing = ref(false);
const testingAsr = ref(false);
const showKey = ref(false);
const testResult = ref<{ ok: boolean; message: string } | null>(null);
const asrResult = ref<{ ok: boolean; message: string } | null>(null);
const asrProfiles = ref<{ id: string; label: string }[]>([]);
const asrDefaultId = ref("");
const asrProfilesError = ref("");
const showAsrProfiles = ref(false);
const speechSupported = browserSpeechSupported();
const aliyunSpeechSupported = createSpeechProvider("aliyun").available();

const MODES: { value: AgentModelMode; title: string; desc: string }[] = [
  { value: "server", title: "服务端大模型（推荐）", desc: "由后端 AI_API_KEY 提供，前端不保存 Key；所有用户共用部署配置" },
  { value: "external", title: "自定义 OpenAI 兼容接口", desc: "浏览器直连你配置的地址；Key 只存本机 localStorage" },
];

const modeDesc = computed(() => MODES.find((m) => m.value === form.mode)?.desc ?? "");
const externalConfigured = computed(() => isExternalConfigured(form.external));
const endpointPreview = computed(() => chatEndpoint(form.external.baseUrl));

const effectiveHint = computed(() => {
  if (form.mode === "server") return "服务端大模型";
  return externalConfigured.value ? "自定义接口" : "未配置（请填写 API Key）";
});

const selectedProfileLabel = computed(() => {
  const id = form.aliyunProfile || asrDefaultId.value;
  return asrProfiles.value.find((p) => p.id === id)?.label || "默认语音项目";
});

const asrProfileActions = computed(() =>
  asrProfiles.value.map((p) => ({ name: p.label, id: p.id }))
);

onMounted(async () => {
  void loadAsrProfiles();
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
  if (form.mode === "external") {
    const errors = validateExternalConfig(form.external);
    if (errors.length) {
      showToast(errors[0]);
      return;
    }
  } else {
    form.mode = "server";
  }
  saving.value = true;
  try {
    form.external.enabled = true;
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
      title: "清除模型配置",
      message: "会删除本机保存的 API Key，并恢复默认 DeepSeek 地址/模型名。",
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
  showToast("已清除模型配置");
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
  form.mode = mode === "external" ? "external" : "server";
  form.external.enabled = true;
}
</script>

<template>
  <div>
    <van-nav-bar title="AI 模型设置" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack" />

    <div class="page settings-page">
      <div class="m-card intro">
        <div class="intro-title">大模型是唯一的理解引擎</div>
        <p>
          所有文字和图片理解都交给大模型：默认走服务端代理（后端 AI_API_KEY），也可切换为自定义接口。
          不再使用本地正则规则猜测；所有写操作仍会先显示确认卡，只有你点「确认执行」才会写入。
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

      <!-- 服务端大模型 -->
      <template v-if="form.mode === 'server'">
        <div class="sec-title">服务端大模型</div>
        <van-cell-group inset>
          <van-cell title="代理接口" value="/api/ai/plan" />
          <van-cell title="模型" value="由后端 AI_MODEL 决定" />
          <van-cell title="Key 位置" label="后端 AI_API_KEY 环境变量；不会下发到浏览器" value="服务端" />
          <van-cell title="限流" label="每个登录用户每分钟最多 20 次（可由 AI_RATE_LIMIT_PER_MIN 调整）" />
        </van-cell-group>
        <p class="hint">
          文字经本机后端转发到服务端配置的模型；图片在模型不支持视觉时先走本机 OCR。写操作仍需确认。
        </p>
      </template>

      <!-- 自定义接口 -->
      <template v-else>
      <div class="sec-title">自定义接口（OpenAI 兼容）</div>
      <van-cell-group inset>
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
          placeholder="sk-...（本机 Ollama 可空）"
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
        文字会发送到该接口（图片仅在勾选“支持图片输入”时发送）。浏览器直连要求接口允许 CORS；Ollama 需设置
        <span class="mono">OLLAMA_ORIGINS</span>，或通过你自己的反向代理暴露。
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
        所有文字理解都会发送到上面配置的地址；图片仅在勾选“支持图片输入”时发送。API Key
        仅保存在本机浏览器，不会写入对话记录。
      </p>
      </template>

      <!-- 本机数据 -->
      <div class="sec-title">本机数据</div>
      <van-cell-group inset>
        <van-cell title="清空 AI 对话与图片" is-link @click="clearChats" />
        <van-cell v-if="form.mode === 'external'" title="清除 API Key / 恢复默认模型" is-link @click="clearExternal" />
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
