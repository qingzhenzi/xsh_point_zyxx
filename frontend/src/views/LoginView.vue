<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessage, type FormInstance, type FormRules } from "element-plus";
import { Message, Lock } from "@element-plus/icons-vue";
import AltchaWidget from "@/components/AltchaWidget.vue";
import SiteFooter from "@/components/SiteFooter.vue";
import { authApi, alertApi, systemApi, ApiError, type Alert, type PublicOrgItem } from "@/api";
import { useAuthStore } from "@/stores/auth";

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();

/* 系统公告（公开接口，无需登录，取最近 5 条） */
const notices = ref<Alert[]>([]);
/* 首页公开组织（系统设置 public_org_ids，按配置顺序） */
const pubOrgs = ref<PublicOrgItem[]>([]);
onMounted(async () => {
  try {
    notices.value = (await alertApi.list({ page: 1, pageSize: 5 })).list;
  } catch {
    /* 静默：拉取失败时不展示 */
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

/* 公告附件：行内 📎N 指示，点击展开/收起附件列表 */
const expandedAtts = ref<string[]>([]);
function toggleAtts(id: string) {
  expandedAtts.value = expandedAtts.value.includes(id) ? expandedAtts.value.filter((x) => x !== id) : [...expandedAtts.value, id];
}

/** 公告详情弹窗（登录页免登录可看） */
const noticeVisible = ref(false);
const detail = ref<Alert | null>(null);
function openNotice(n: Alert) {
  detail.value = n;
  noticeVisible.value = true;
}
function fmtDate(iso: string) {
  return new Date(iso).toLocaleDateString("zh-CN");
}

const formRef = ref<FormInstance>();
const form = reactive({ email: "", password: "" });
const altchaPayload = ref("");
const loading = ref(false);
const altchaRef = ref<InstanceType<typeof AltchaWidget>>();

const rules: FormRules = {
  email: [
    { required: true, message: "请输入邮箱", trigger: "blur" },
    { type: "email", message: "邮箱格式不正确", trigger: "blur" },
  ],
  password: [{ required: true, message: "请输入密码", trigger: "blur" }],
};

function onAltchaVerified(payload: string) {
  altchaPayload.value = payload;
}

async function submit() {
  const valid = await formRef.value?.validate().catch(() => false);
  if (!valid) return;
  if (!altchaPayload.value) {
    ElMessage.warning("请先完成人机验证");
    return;
  }
  loading.value = true;
  try {
    await authApi.login(form.email.trim(), form.password, altchaPayload.value);
    await auth.fetchInfo();
    ElMessage.success("登录成功");
    router.push((route.query.redirect as string) || "/dashboard");
  } catch (e) {
    ElMessage.error(e instanceof ApiError ? e.message : "登录失败");
    altchaRef.value?.reset();
    altchaPayload.value = "";
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="auth-page">
    <!-- 表单区 -->
    <div class="form-panel">
      <el-card class="form-card">
        <h2 class="form-title">欢迎回来</h2>
        <p class="form-subtitle">请使用邮箱登录你的账号</p>

        <el-form ref="formRef" :model="form" :rules="rules" label-position="top" size="large" @submit.prevent="submit">
          <el-form-item label="邮箱" prop="email">
            <el-input v-model="form.email" placeholder="请输入邮箱" :prefix-icon="Message" autocomplete="email" />
          </el-form-item>
          <el-form-item label="密码" prop="password">
            <el-input
              v-model="form.password"
              type="password"
              placeholder="请输入密码"
              :prefix-icon="Lock"
              show-password
              autocomplete="current-password"
              @keyup.enter="submit"
            />
          </el-form-item>
          <el-form-item>
            <AltchaWidget ref="altchaRef" @verified="onAltchaVerified" />
          </el-form-item>
          <el-button type="primary" size="large" class="submit-btn" :loading="loading" @click="submit">
            登 录
          </el-button>
        </el-form>

        <div class="links">
          <router-link to="/reset">忘记密码？</router-link>
        </div>
        <SiteFooter class="login-license" />
      </el-card>

      <!-- 首页公开组织（系统设置→站点/存储→首页公开组织） -->
      <div v-if="pubOrgs.length" class="sys-notices">
        <div class="sys-notices-title">公开组织</div>
        <div
          v-for="o in pubOrgs"
          :key="o.id"
          class="pub-org-card"
          :class="{ clickable: o.publicStats }"
          @click="gotoOrgStats(o)"
        >
          <div class="pub-org-main">
            <span class="pub-org-name">{{ o.name }}</span>
            <span class="pub-org-count">{{ o.memberCount }} 名成员</span>
          </div>
          <div v-if="o.publicStats" class="pub-org-link">查看积分公示 →</div>
        </div>
      </div>

      <!-- 系统公告（公开接口，无公告时不占位） -->
      <div v-if="notices.length" class="sys-notices">
        <div class="sys-notices-title">系统公告</div>
        <div v-for="n in notices" :key="n.id" class="sys-notice-wrap">
          <div class="sys-notice-item" role="button" @click="openNotice(n)">
            <span class="dot" />
            <span class="content" :title="n.content">{{ n.content }}</span>
            <a
              v-if="n.attachments?.length"
              class="att-toggle"
              :title="n.attachments.map((a) => a.fileName).join('、')"
              @click.stop="toggleAtts(n.id)"
            >📎{{ n.attachments.length }}</a>
            <span class="date">{{ fmtDate(n.createdAt) }}</span>
          </div>
          <div v-if="expandedAtts.includes(n.id) && n.attachments?.length" class="sys-notice-atts">
            <a v-for="att in n.attachments" :key="att.id" :href="alertApi.attachmentUrl(att.id)" target="_blank" class="att-link">{{ att.isPublic ? '📎' : '🔒' }} {{ att.fileName }}</a>
          </div>
        </div>
      </div>
    </div>

    <!-- 公告详情（免登录可看） -->
    <el-dialog v-model="noticeVisible" :title="`公告详情 · ${fmtDate(detail?.createdAt ?? '')}`" width="480px" append-to-body>
      <template v-if="detail">
        <p class="notice-detail-content">{{ detail.content }}</p>
        <template v-if="detail.attachments?.length">
          <div class="form-label">附件（{{ detail.attachments.length }}）</div>
          <a v-for="att in detail.attachments" :key="att.id" :href="alertApi.attachmentUrl(att.id)" target="_blank" class="att-link">{{ att.isPublic ? '📎' : '🔒' }} {{ att.fileName }}</a>
        </template>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.auth-page {
  height: 100vh;
  display: flex;
}

/* ---------- 表单区 ---------- */
.form-panel {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px;
  background: #fafbfe;
}
.form-card {
  width: 400px;
  padding: 12px 8px;
}
.sys-notices {
  width: 400px;
  margin-top: 16px;
}
.pub-org-card {
  background: #fff;
  border: 1px solid #e4e7ed;
  border-radius: 8px;
  padding: 12px 14px;
  margin-bottom: 10px;
}
.pub-org-card.clickable {
  cursor: pointer;
  transition: border-color 0.15s, box-shadow 0.15s;
}
.pub-org-card.clickable:hover {
  border-color: #409eff;
  box-shadow: 0 2px 8px rgba(64, 158, 255, 0.12);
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
  color: #303133;
}
.pub-org-count {
  font-size: 12px;
  color: #909399;
  flex-shrink: 0;
}
.pub-org-link {
  margin-top: 4px;
  font-size: 12px;
  color: #409eff;
}
.sys-notices-title {
  font-size: 13px;
  font-weight: 600;
  color: #606266;
  margin-bottom: 10px;
}
.sys-notice-item {
  display: flex;
  align-items: center;
  gap: 8px;
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 10px;
  padding: 10px 12px;
}
.sys-notice-wrap + .sys-notice-wrap {
  margin-top: 8px;
}
.sys-notice-wrap .sys-notice-atts {
  background: #fff;
  border: 1px solid #ebeef5;
  border-top: none;
  border-radius: 0 0 10px 10px;
  margin-top: -8px;
  padding-top: 12px;
}
.sys-notice-item + .sys-notice-item {
  margin-top: 8px;
}
.sys-notice-item .dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--el-color-primary);
  flex-shrink: 0;
}
.notice-detail-content {
  margin: 0 0 4px;
  font-size: 14px;
  line-height: 1.8;
  color: #303133;
  white-space: pre-wrap;
  word-break: break-word;
}
.sys-notice-item .content {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: #303133;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sys-notice-item .date {
  font-size: 12px;
  color: #909399;
  flex-shrink: 0;
}
.sys-notice-item .att-toggle {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--el-color-primary);
  cursor: pointer;
  text-decoration: none;
}
.sys-notice-atts {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 0 2px 18px;
}
.sys-notice-atts .att-link {
  font-size: 12px;
  color: var(--el-color-primary);
  text-decoration: none;
}
.sys-notice-atts .att-link:hover {
  text-decoration: underline;
}
.form-title {
  margin: 0 0 6px;
  font-size: 24px;
  font-weight: 700;
}
.form-subtitle {
  margin: 0 0 24px;
  color: var(--app-text-muted);
  font-size: 14px;
}
.submit-btn {
  width: 100%;
  margin-top: 4px;
  letter-spacing: 6px;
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

/* 窄屏隐藏品牌区 */
@media (max-width: 860px) {
  .brand-panel {
    display: none;
  }
}

.login-license {
  padding: 14px 0 0;
}
</style>
