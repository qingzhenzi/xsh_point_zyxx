<script setup lang="ts">
import { onBeforeUnmount, onMounted, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { showToast } from "vant";
import AltchaWidget from "@/components/AltchaWidget.vue";
import { authApi, ApiError } from "@/api";
import { useAuthStore } from "@/stores/auth";

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();

const form = reactive({ email: "", password: "" });
const altchaPayload = ref("");
const altchaRef = ref<InstanceType<typeof AltchaWidget>>();
const altchaEl = ref<HTMLElement>();
const submitting = ref(false);
const showPwd = ref(false);

function onStateChange(e: Event) {
  const detail = (e as CustomEvent).detail as { payload?: string; state?: string };
  if (detail.state === "verified" && detail.payload) altchaPayload.value = detail.payload;
}
onMounted(() => altchaEl.value?.addEventListener("statechange", onStateChange));
onBeforeUnmount(() => altchaEl.value?.removeEventListener("statechange", onStateChange));

function buzz() {
  navigator.vibrate?.(15);
}

async function submit() {
  if (!form.email.trim()) return showToast("请输入邮箱");
  if (!form.password) return showToast("请输入密码");
  submitting.value = true;
  try {
    await authApi.login(form.email.trim(), form.password, altchaPayload.value);
    buzz();
    await auth.fetchInfo();
    router.replace((route.query.redirect as string) || "/home");
  } catch (e) {
    showToast(e instanceof ApiError ? e.message : "登录失败");
    altchaPayload.value = "";
    altchaRef.value?.reset();
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="login-page">
    <div class="login-hero">
      <div class="login-logo">＋</div>
      <div class="login-title">组织积分管理</div>
      <div class="login-sub">移动端</div>
    </div>

    <div class="login-form">
      <van-form @submit="submit">
        <van-cell-group inset>
          <van-field
            v-model="form.email"
            name="email"
            label="邮箱"
            placeholder="邮箱"
            type="email"
            autocomplete="email"
            clearable
            :rules="[{ required: true, message: '请输入邮箱' }]"
          />
          <van-field
            v-model="form.password"
            name="password"
            label="密码"
            placeholder="密码"
            :type="showPwd ? 'text' : 'password'"
            autocomplete="current-password"
            :right-icon="showPwd ? 'eye-o' : 'closed-eye'"
            @click-right-icon="showPwd = !showPwd"
            :rules="[{ required: true, message: '请输入密码' }]"
          />
        </van-cell-group>

        <div class="altcha-wrap" ref="altchaEl">
          <AltchaWidget ref="altchaRef" />
        </div>

        <div class="login-submit">
          <van-button round block type="primary" native-type="submit" :loading="submitting" loading-text="登录中…">
            登录
          </van-button>
          <van-button round block plain size="small" class="forgot-btn" to="/reset-password">
            忘记密码？
          </van-button>
        </div>
      </van-form>
    </div>
  </div>
</template>

<style scoped>
.login-page {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  background: linear-gradient(180deg, #1989fa 0%, #1989fa 32%, #f7f8fa 32%, #f7f8fa 100%);
}
.login-hero {
  padding: calc(64px + var(--safe-top)) 24px 28px;
  color: #fff;
}
.login-logo {
  width: 64px;
  height: 64px;
  border-radius: 18px;
  background: rgba(255, 255, 255, 0.18);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 36px;
  margin-bottom: 14px;
}
.login-title {
  font-size: 24px;
  font-weight: 600;
}
.login-sub {
  font-size: 13px;
  opacity: 0.8;
  margin-top: 4px;
}
.login-form {
  padding: 0 4px;
}
.altcha-wrap {
  margin: 16px auto 0;
  max-width: 340px;
  display: flex;
  justify-content: center;
}
.forgot-btn {
  margin-top: 10px;
  border: none;
  color: #969799;
}
.login-submit {
  margin: 20px 16px 0;
}
</style>
