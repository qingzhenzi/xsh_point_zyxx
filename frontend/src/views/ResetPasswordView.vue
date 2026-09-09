<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref } from "vue";
import { useRouter } from "vue-router";
import { ElMessage, type FormInstance, type FormRules } from "element-plus";
import { Message, Lock, Key } from "@element-plus/icons-vue";
import AltchaWidget from "@/components/AltchaWidget.vue";
import { authApi, ApiError } from "@/api";

const router = useRouter();

const step = ref<1 | 2>(1);
const step1Ref = ref<FormInstance>();
const step2Ref = ref<FormInstance>();

const form = reactive({
  email: "",
  code: "",
  newPassword: "",
  confirmPassword: "",
});
const altchaPayload = ref("");
const loading = ref(false);
const altchaRef = ref<InstanceType<typeof AltchaWidget>>();

/* 重发倒计时 */
const countdown = ref(0);
let timer: ReturnType<typeof setInterval> | undefined;
const canResend = computed(() => countdown.value <= 0);

function startCountdown(seconds = 60) {
  countdown.value = seconds;
  timer = setInterval(() => {
    countdown.value -= 1;
    if (countdown.value <= 0) clearInterval(timer);
  }, 1000);
}
onBeforeUnmount(() => clearInterval(timer));

const step1Rules: FormRules = {
  email: [
    { required: true, message: "请输入邮箱", trigger: "blur" },
    { type: "email", message: "邮箱格式不正确", trigger: "blur" },
  ],
};

const step2Rules: FormRules = {
  code: [
    { required: true, message: "请输入验证码", trigger: "blur" },
    { len: 6, message: "验证码为 6 位数字", trigger: "blur" },
  ],
  newPassword: [
    { required: true, message: "请输入新密码", trigger: "blur" },
    { min: 6, message: "新密码至少 6 位", trigger: "blur" },
  ],
  confirmPassword: [
    { required: true, message: "请再次输入新密码", trigger: "blur" },
    {
      validator: (_rule, value: string, callback) => {
        if (value !== form.newPassword) callback(new Error("两次输入的密码不一致"));
        else callback();
      },
      trigger: "blur",
    },
  ],
};

function onAltchaVerified(payload: string) {
  altchaPayload.value = payload;
}

async function sendCode() {
  const valid = await step1Ref.value?.validate().catch(() => false);
  if (!valid) return;
  if (!altchaPayload.value) {
    ElMessage.warning("请先完成人机验证");
    return;
  }
  loading.value = true;
  try {
    await authApi.sendResetCode(form.email.trim(), altchaPayload.value);
    ElMessage.success("验证码已发送，请查收邮件（5 分钟内有效）");
    step.value = 2;
    startCountdown();
  } catch (e) {
    ElMessage.error(e instanceof ApiError ? e.message : "发送失败");
    altchaRef.value?.reset();
    altchaPayload.value = "";
  } finally {
    loading.value = false;
  }
}

/** 返回第一步重发验证码 */
async function resend() {
  step.value = 1;
  altchaRef.value?.reset();
  altchaPayload.value = "";
}

async function confirmReset() {
  const valid = await step2Ref.value?.validate().catch(() => false);
  if (!valid) return;
  loading.value = true;
  try {
    await authApi.confirmReset(form.email.trim(), form.code, form.newPassword);
    ElMessage.success("密码已重置，请使用新密码登录");
    router.push("/login");
  } catch (e) {
    ElMessage.error(e instanceof ApiError ? e.message : "重置失败");
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="auth-page">
    <div class="brand-panel">
      <div class="brand-content">
        <div class="brand-logo">积</div>
        <h1 class="brand-title">重置密码</h1>
        <p class="brand-desc">通过注册邮箱验证码设置新密码</p>
        <ul class="brand-features">
          <li>第一步：输入邮箱并完成人机验证</li>
          <li>第二步：输入邮件中的 6 位验证码</li>
          <li>设置新密码后即可重新登录</li>
        </ul>
      </div>
    </div>

    <div class="form-panel">
      <el-card class="form-card">
        <!-- 步骤条 -->
        <el-steps :active="step - 1" align-center finish-status="success" class="steps">
          <el-step title="验证邮箱" />
          <el-step title="设置新密码" />
        </el-steps>

        <!-- 第一步：发送验证码 -->
        <el-form
          v-if="step === 1"
          ref="step1Ref"
          :model="form"
          :rules="step1Rules"
          label-position="top"
          size="large"
          @submit.prevent="sendCode"
        >
          <el-form-item label="注册邮箱" prop="email">
            <el-input v-model="form.email" placeholder="请输入注册邮箱" :prefix-icon="Message" @keyup.enter="sendCode" />
          </el-form-item>
          <el-form-item>
            <AltchaWidget ref="altchaRef" @verified="onAltchaVerified" />
          </el-form-item>
          <el-button type="primary" size="large" class="submit-btn" :loading="loading" @click="sendCode">
            发送验证码
          </el-button>
        </el-form>

        <!-- 第二步：确认重置 -->
        <el-form
          v-else
          ref="step2Ref"
          :model="form"
          :rules="step2Rules"
          label-position="top"
          size="large"
          @submit.prevent="confirmReset"
        >
          <el-form-item label="邮箱">
            <el-input :model-value="form.email" :prefix-icon="Message" disabled />
          </el-form-item>
          <el-form-item label="验证码" prop="code">
            <el-input v-model="form.code" placeholder="6 位验证码" maxlength="6" :prefix-icon="Key">
              <template #append>
                <el-button :disabled="!canResend" @click="resend">
                  {{ canResend ? "重新发送" : `${countdown}s 后可重发` }}
                </el-button>
              </template>
            </el-input>
          </el-form-item>
          <el-form-item label="新密码" prop="newPassword">
            <el-input v-model="form.newPassword" type="password" show-password placeholder="至少 6 位" :prefix-icon="Lock" />
          </el-form-item>
          <el-form-item label="确认新密码" prop="confirmPassword">
            <el-input
              v-model="form.confirmPassword"
              type="password"
              show-password
              placeholder="再次输入新密码"
              :prefix-icon="Lock"
              @keyup.enter="confirmReset"
            />
          </el-form-item>
          <el-button type="primary" size="large" class="submit-btn" :loading="loading" @click="confirmReset">
            确认重置
          </el-button>
        </el-form>

        <div class="links">
          <router-link to="/login">返回登录</router-link>
        </div>
      </el-card>
    </div>
  </div>
</template>

<style scoped>
.auth-page {
  height: 100vh;
  display: flex;
}
.brand-panel {
  flex: 1.1;
  background: linear-gradient(135deg, #4f46e5 0%, #7c3aed 60%, #312e81 100%);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px;
  position: relative;
  overflow: hidden;
}
.brand-panel::before,
.brand-panel::after {
  content: "";
  position: absolute;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.08);
}
.brand-panel::before {
  width: 420px;
  height: 420px;
  top: -140px;
  right: -120px;
}
.brand-panel::after {
  width: 300px;
  height: 300px;
  bottom: -100px;
  left: -80px;
}
.brand-content {
  max-width: 420px;
  position: relative;
  z-index: 1;
}
.brand-logo {
  width: 56px;
  height: 56px;
  border-radius: 14px;
  background: rgba(255, 255, 255, 0.18);
  border: 1px solid rgba(255, 255, 255, 0.25);
  color: #fff;
  font-size: 26px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 28px;
}
.brand-title {
  color: #fff;
  font-size: 30px;
  font-weight: 700;
  margin: 0 0 10px;
  letter-spacing: 1px;
}
.brand-desc {
  color: rgba(255, 255, 255, 0.75);
  font-size: 14px;
  margin: 0 0 32px;
}
.brand-features {
  list-style: none;
  margin: 0;
  padding: 0;
}
.brand-features li {
  color: rgba(255, 255, 255, 0.88);
  font-size: 14px;
  line-height: 1.6;
  padding-left: 24px;
  position: relative;
  margin-bottom: 12px;
}
.brand-features li::before {
  content: "✓";
  position: absolute;
  left: 0;
  top: 0;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.2);
  font-size: 11px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.form-panel {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px;
  background: #fafbfe;
}
.form-card {
  width: 420px;
  padding: 12px 8px;
}
.steps {
  margin-bottom: 24px;
}
.submit-btn {
  width: 100%;
  margin-top: 4px;
  letter-spacing: 4px;
}
.links {
  text-align: center;
  margin-top: 16px;
}
.links a {
  color: var(--el-color-primary);
  text-decoration: none;
  font-size: 14px;
}
.links a:hover {
  text-decoration: underline;
}

@media (max-width: 860px) {
  .brand-panel {
    display: none;
  }
}
</style>
