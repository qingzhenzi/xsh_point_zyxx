<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessage, type FormInstance, type FormRules } from "element-plus";
import { Message, Lock } from "@element-plus/icons-vue";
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
    <!-- 左侧品牌区 -->
    <div class="brand-panel">
      <div class="brand-content">
        <div class="brand-logo">积</div>
        <h1 class="brand-title">组织与积分管理系统</h1>
        <p class="brand-desc">成员管理 · 积分发放 · 流水归档 · 数据导出</p>
        <ul class="brand-features">
          <li>组织成员与系统账号灵活绑定</li>
          <li>积分模板一键发放，流水可追溯</li>
          <li>组预设按工作模板灵活编排</li>
          <li>CSV 导出，Excel 直接打开不乱码</li>
        </ul>
      </div>
    </div>

    <!-- 右侧表单区 -->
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
      </el-card>

      <!-- 公开组织（系统设置配置，可多个） -->
      <div v-if="pubOrgs.length" class="pub-orgs">
        <div class="pub-orgs-title">公开组织</div>
        <div class="pub-org-list">
          <div v-for="o in pubOrgs" :key="o.id" class="pub-org-card">
            <div class="pub-org-info">
              <div class="pub-org-name">{{ o.name }}</div>
              <div class="pub-org-meta">{{ o.memberCount }} 名成员<template v-if="o.description"> · {{ o.description }}</template></div>
            </div>
            <el-button v-if="o.publicStats" size="small" round plain type="primary" @click="openPublic(o)">查看公示</el-button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.auth-page {
  height: 100vh;
  display: flex;
}

/* ---------- 品牌区 ---------- */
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
  backdrop-filter: blur(4px);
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
.pub-orgs {
  width: 400px;
  margin-top: 16px;
}
.pub-orgs-title {
  font-size: 13px;
  font-weight: 600;
  color: #606266;
  margin-bottom: 10px;
}
.pub-org-list {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 10px;
}
.pub-org-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 10px;
  padding: 10px 12px;
}
.pub-org-name {
  font-size: 14px;
  font-weight: 600;
  color: #303133;
}
.pub-org-meta {
  font-size: 12px;
  color: #909399;
  margin-top: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 150px;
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
</style>
