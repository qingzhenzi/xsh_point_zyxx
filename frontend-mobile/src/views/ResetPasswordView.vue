<script setup lang="ts">
/** 重置密码：邮箱 + 人机验证 → 验证码 → 新密码（对齐桌面 ResetPasswordView） */
import { computed, onBeforeUnmount, ref } from "vue";
import { useRouter } from "vue-router";
import { showToast } from "vant";
import AltchaWidget from "@/components/AltchaWidget.vue";
import { authApi } from "@/api";
import { useSafeBack } from "@app/composables/navigation";

const onBack = useSafeBack();

const router = useRouter();

const step = ref<1 | 2>(1);
const email = ref("");
const code = ref("");
const newPassword = ref("");
const confirmPassword = ref("");
const altchaPayload = ref("");
const loading = ref(false);
const altchaRef = ref<InstanceType<typeof AltchaWidget>>();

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

function onAltchaVerified(payload: string) {
  altchaPayload.value = payload;
}

async function sendCode() {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.value.trim())) return showToast("请输入正确的邮箱");
  if (!altchaPayload.value) return showToast("请先完成人机验证");
  loading.value = true;
  try {
    await authApi.sendResetCode(email.value.trim(), altchaPayload.value);
    showToast({ type: "success", message: "验证码已发送至邮箱" });
    step.value = 2;
    startCountdown(60);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "发送失败");
    altchaPayload.value = "";
    altchaRef.value?.reset();
  } finally {
    loading.value = false;
  }
}

async function confirmReset() {
  if (!/^\d{6}$/.test(code.value)) return showToast("验证码为 6 位数字");
  if (newPassword.value.length < 6) return showToast("新密码至少 6 位");
  if (newPassword.value !== confirmPassword.value) return showToast("两次输入的密码不一致");
  loading.value = true;
  try {
    await authApi.confirmReset(email.value.trim(), code.value, newPassword.value);
    showToast({ type: "success", message: "密码已重置，请使用新密码登录" });
    router.replace("/login");
  } catch (e) {
    showToast(e instanceof Error ? e.message : "重置失败");
  } finally {
    loading.value = false;
  }
}

async function resend() {
  if (!canResend.value) return;
  if (!altchaPayload.value) {
    step.value = 1;
    return showToast("请回上一步重新完成人机验证");
  }
  await sendCode();
}
</script>

<template>
  <div class="reset-page">
    <van-nav-bar :title="step === 1 ? '重置密码' : '设置新密码'" left-arrow safe-area-inset-top @click-left="step === 1 ? onBack() : (step = 1)" />

    <div class="reset-card">
      <template v-if="step === 1">
        <van-cell-group inset>
          <van-field v-model="email" label="邮箱" placeholder="注册邮箱" clearable />
        </van-cell-group>
        <div class="altcha-wrap">
          <AltchaWidget ref="altchaRef" @verified="onAltchaVerified" />
        </div>
        <van-button block round type="primary" :loading="loading" class="submit" @click="sendCode">发送验证码</van-button>
      </template>

      <template v-else>
        <div class="hint">验证码已发送至 {{ email }}，请查收邮件</div>
        <van-cell-group inset>
          <van-field v-model="code" label="验证码" type="digit" maxlength="6" placeholder="6 位数字验证码" />
          <van-field v-model="newPassword" label="新密码" type="password" placeholder="至少 6 位" />
          <van-field v-model="confirmPassword" label="确认密码" type="password" placeholder="再次输入新密码" />
        </van-cell-group>
        <van-button block round type="primary" :loading="loading" class="submit" @click="confirmReset">确认重置</van-button>
        <van-button block round plain class="submit" :disabled="!canResend" @click="resend">
          {{ canResend ? "重新发送验证码" : `${countdown}s 后可重发` }}
        </van-button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.reset-page {
  min-height: 100vh;
  min-height: 100dvh;
  background: #f7f8fa;
}
.reset-card { padding-top: 10vh; }
.hint { font-size: 13px; color: #969799; text-align: center; padding: 10px 16px 4px; }
.altcha-wrap { display: flex; justify-content: center; padding: 18px 16px; }
.altcha-wrap altcha-widget { width: 100%; }
.submit { margin: 10px 16px 0; width: calc(100% - 32px); }
</style>
