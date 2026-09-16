<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { showToast } from "vant";
import AltchaWidget from "@/components/AltchaWidget.vue";
import { authApi, systemApi, ApiError, type PublicOrgItem } from "@/api";
import { useAuthStore } from "@/stores/auth";

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();

/* 首页公开组织（免登录接口，超管在系统设置中配置） */
const pubOrgs = ref<PublicOrgItem[]>([]);
onMounted(async () => {
  try {
    pubOrgs.value = (await systemApi.publicOrgs()).list;
  } catch {
    /* 静默：未配置或网络失败时不展示 */
  }
});
function openPublic(o: PublicOrgItem) {
  router.push(`/public/org/${o.id}`);
}

const form = reactive({ email: "", password: "" });
const altchaPayload = ref("");
const altchaRef = ref<InstanceType<typeof AltchaWidget>>();
const submitting = ref(false);
const showPwd = ref(false);

// altcha 的 statechange 事件不冒泡，必须通过 AltchaWidget 的 @verified 获取 payload
function onAltchaVerified(payload: string) {
  altchaPayload.value = payload;
}

function buzz() {
  navigator.vibrate?.(15);
}

async function submit() {
  if (!form.email.trim()) return showToast("请输入邮箱");
  if (!form.password) return showToast("请输入密码");
  if (!altchaPayload.value) return showToast("请先完成人机验证");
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

        <div class="altcha-wrap">
          <AltchaWidget ref="altchaRef" @verified="onAltchaVerified" />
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

    <!-- 公开组织（系统设置配置，可多个） -->
    <div v-if="pubOrgs.length" class="pub-orgs">
      <div class="pub-orgs-title">公开组织</div>
      <div v-for="o in pubOrgs" :key="o.id" class="pub-org-card">
        <div class="pub-org-info">
          <div class="pub-org-name">{{ o.name }}</div>
          <div class="pub-org-meta">{{ o.memberCount }} 名成员<template v-if="o.description"> · {{ o.description }}</template></div>
        </div>
        <van-button v-if="o.publicStats" size="small" plain round type="primary" @click="openPublic(o)">查看公示</van-button>
      </div>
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
.pub-orgs {
  margin: 22px 16px 30px;
}
.pub-orgs-title {
  font-size: 13px;
  font-weight: 600;
  color: #646566;
  margin-bottom: 10px;
}
.pub-org-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  background: #fff;
  border-radius: 12px;
  padding: 12px 14px;
  margin-bottom: 8px;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.04);
}
.pub-org-name {
  font-size: 14px;
  font-weight: 600;
  color: #323233;
}
.pub-org-meta {
  font-size: 11px;
  color: #969799;
  margin-top: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 220px;
}
</style>
