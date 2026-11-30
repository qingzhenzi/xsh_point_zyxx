<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { showToast } from "vant";
import AltchaWidget from "@/components/AltchaWidget.vue";
import { authApi, alertApi, systemApi, ApiError, type Alert, type PublicOrgItem } from "@/api";
import { useAuthStore } from "@/stores/auth";
import SiteFooter from "@/components/SiteFooter.vue";

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();

/* 系统公告（免登录接口，orgId 为空即公开） */
const notices = ref<Alert[]>([]);
/* 首页公开组织（系统设置 public_org_ids，按配置顺序；免登录接口） */
const pubOrgs = ref<PublicOrgItem[]>([]);
onMounted(async () => {
  try {
    notices.value = (await alertApi.list({ page: 1, pageSize: 5 })).list;
  } catch {
    /* 静默：无公告或网络失败时不展示 */
  }
  try {
    pubOrgs.value = (await systemApi.publicOrgs()).list;
  } catch {
    /* 静默：未配置或拉取失败时不展示 */
  }
});
function gotoOrgStats(o: PublicOrgItem) {
  if (o.publicStats) router.push(`/public/org/${o.id}`);
}

/** 打开公告附件（新窗口；图片 inline 预览，其他自动下载） */
function openAtt(id: string) {
  window.open(`/api/alert/attachment/${id}`, "_blank");
}

/** 公告详情弹层（免登录可看完整内容） */
const detail = ref<Alert | null>(null);
function openDetail(n: Alert) {
  detail.value = n;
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
      <div class="login-title">组织积分管理</div>
      <div class="login-sub">登录后查看日程、积分与考勤</div>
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

    <!-- 首页公开组织（系统设置→站点/存储→首页公开组织） -->
    <div v-if="pubOrgs.length" class="notices">
      <div class="notices-title">公开组织</div>
      <div
        v-for="o in pubOrgs"
        :key="o.id"
        class="pub-org-card"
        :class="{ clickable: o.publicStats }"
        role="button"
        @click="gotoOrgStats(o)"
      >
        <div class="pub-org-main">
          <span class="pub-org-name">{{ o.name }}</span>
          <span class="pub-org-count">{{ o.memberCount }} 名成员</span>
        </div>
        <div v-if="o.publicStats" class="pub-org-link">查看积分公示 →</div>
      </div>
    </div>

    <!-- 系统公告（可公开查看） -->
    <div v-if="notices.length" class="notices">
      <div class="notices-title">系统公告</div>
      <div v-for="n in notices" :key="n.id" class="notice-card" role="button" @click="openDetail(n)">
        <div class="notice-content">{{ n.content }}</div>
        <div v-if="n.attachments?.length" class="notice-atts">
          <span v-for="att in n.attachments" :key="att.id" class="att-chip" @click.stop="openAtt(att.id)">{{ att.isPublic ? '📎' : '🔒' }} {{ att.fileName }}</span>
        </div>
        <div class="notice-date">{{ (n.createdAt || "").slice(0, 10) }}</div>
      </div>
    </div>

    <!-- 公告详情（免登录可看完整内容 + 附件） -->
    <van-popup :show="!!detail" position="bottom" round style="min-height: 40vh" @update:show="(v: boolean) => !v && (detail = null)">
      <template v-if="detail">
        <div class="popup-title">公告详情</div>
        <div class="detail-meta">{{ (detail.createdAt || "").slice(0, 10) }}</div>
        <div class="detail-content">{{ detail.content }}</div>
        <template v-if="detail.attachments?.length">
          <div class="detail-sec">附件（{{ detail.attachments.length }}）</div>
          <div class="notice-atts detail-atts">
            <span v-for="att in detail.attachments" :key="att.id" class="att-chip" @click="openAtt(att.id)">{{ att.isPublic ? '📎' : '🔒' }} {{ att.fileName }}</span>
          </div>
        </template>
      </template>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="detail = null">关闭</van-button>
      </div>
    </van-popup>
    <SiteFooter class="login-license" />
  </div>
</template>

<style scoped>
.login-page {
  min-height: 100vh;
  min-height: 100dvh;
  display: flex;
  flex-direction: column;
  background: linear-gradient(180deg, #1989fa 0%, #1989fa 32%, #f7f8fa 32%, #f7f8fa 100%);
}
.login-hero {
  padding: calc(52px + var(--safe-top)) 24px 44px;
  color: #fff;
}
.login-title {
  font-size: 22px;
  font-weight: 600;
}
.login-sub {
  font-size: 13px;
  opacity: 0.8;
  margin-top: 4px;
}
.login-form {
  margin: -14px 12px 0;
  padding: 14px 12px 8px;
  border-radius: 16px;
  background: #fff;
  box-shadow: 0 10px 30px rgba(25, 137, 250, 0.10);
}
.login-form :deep(.van-cell-group--inset) {
  margin: 0;
}
.altcha-wrap {
  margin: 16px auto 0;
  max-width: 340px;
  display: flex;
  justify-content: center;
}
.forgot-btn {
  margin-top: 8px;
  border: none;
  color: #969799;
  font-size: 12px;
}
.login-submit {
  margin: 18px 4px 0;
}
.login-submit :deep(.van-button--block) {
  height: 44px;
  font-size: 16px;
  font-weight: 600;
  border-radius: 22px;
}
.notices {
  margin: 22px 16px 30px;
}
.notices-title {
  font-size: 13px;
  font-weight: 600;
  color: #646566;
  margin-bottom: 10px;
}
.pub-org-card {
  background: #fff;
  border-radius: 10px;
  padding: 12px 14px;
  margin-bottom: 8px;
}
.pub-org-card.clickable:active {
  background: #f2f3f5;
}
.pub-org-main {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
}
.pub-org-name {
  font-size: 14px;
  font-weight: 600;
  color: #323233;
}
.pub-org-count {
  font-size: 12px;
  color: #969799;
  flex-shrink: 0;
}
.pub-org-link {
  margin-top: 4px;
  font-size: 12px;
  color: #1989fa;
}
.notice-card {
  position: relative;
  background: #fff;
  border-radius: 12px;
  padding: 12px 14px 12px 26px;
  margin-bottom: 8px;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.04);
}
.notice-card::before {
  content: "";
  position: absolute;
  left: 12px;
  top: 18px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #ee0a24;
}
.notice-content {
  font-size: 13px;
  color: #323233;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.notice-date {
  font-size: 11px;
  color: #969799;
  margin-top: 4px;
}
.notice-atts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
.att-chip {
  font-size: 12px;
  color: #1989fa;
  background: #f0f8ff;
  border-radius: 6px;
  padding: 4px 8px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 公告详情弹层 */
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.detail-meta { text-align: center; font-size: 12px; color: #c8c9cc; padding-bottom: 6px; }
.detail-content {
  margin: 4px 16px 0; font-size: 14px; color: #323233;
  line-height: 1.7; white-space: pre-wrap; word-break: break-word;
}
.detail-sec { margin: 14px 16px 0; font-size: 13px; font-weight: 600; color: #646566; }
.detail-atts { padding: 10px 16px 0; }
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + max(var(--app-kb), var(--safe-bottom))); }

.login-license {
  padding-bottom: 24px;
}
</style>
