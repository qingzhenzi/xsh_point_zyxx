<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { ElMessage } from "element-plus";
import { User as UserIcon } from "@element-plus/icons-vue";
import { userApi, type NotifyPref } from "@/api";
import { useAuthStore, ROLE_TEXT, type Role } from "@/stores/auth";
import AltchaWidget from "@/components/AltchaWidget.vue";
import { EditPen } from "@element-plus/icons-vue";

const auth = useAuthStore();
const loading = ref(false);
const saving = ref(false);

const form = reactive({
  pointChange: "1",
  schedule: "1",
  reviewPending: "1",
  reviewResult: "1",
  notice: "1",
  clockProxy: "1",
  quietStart: "",
  quietEnd: "",
});

/** 开关绑定：NotifyPref 用 "0"/"1" 字符串存储 */
function sw(v: string) {
  return v === "1";
}

/** 邮箱自助修改：altcha 防刷 → 新邮箱收验证码 → 输码确认（每日次数由系统设置限制） */
const emailVisible = ref(false);
const emailSaving = ref(false);
const emailForm = reactive({ email: "", code: "" });
const altchaPayload = ref("");
const altchaRef = ref<InstanceType<typeof AltchaWidget>>();
const codeSending = ref(false);
const codeCooldown = ref(0);
let codeTimer: ReturnType<typeof setInterval> | undefined;
function onAltchaVerified(payload: string) {
  altchaPayload.value = payload;
}
function openEmailDialog() {
  emailForm.email = "";
  emailForm.code = "";
  altchaPayload.value = "";
  codeCooldown.value = 0;
  emailVisible.value = true;
}
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
async function sendCode() {
  const v = emailForm.email.trim();
  if (!EMAIL_RE.test(v)) {
    ElMessage.error("请输入正确的新邮箱");
    return;
  }
  if (!altchaPayload.value) {
    ElMessage.error("请先完成人机验证");
    return;
  }
  codeSending.value = true;
  try {
    await userApi.sendEmailChangeCode(v, altchaPayload.value);
    ElMessage.success("验证码已发送，请查收新邮箱（注意垃圾箱）");
    codeCooldown.value = 60;
    codeTimer = setInterval(() => {
      codeCooldown.value -= 1;
      if (codeCooldown.value <= 0 && codeTimer) {
        clearInterval(codeTimer);
        codeTimer = undefined;
      }
    }, 1000);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "发送失败");
    altchaRef.value?.reset();
    altchaPayload.value = "";
  } finally {
    codeSending.value = false;
  }
}
async function saveEmail() {
  const v = emailForm.email.trim();
  if (!EMAIL_RE.test(v)) {
    ElMessage.error("请输入正确的新邮箱");
    return;
  }
  if (!/^\d{6}$/.test(emailForm.code.trim())) {
    ElMessage.error("请输入 6 位验证码");
    return;
  }
  emailSaving.value = true;
  try {
    await userApi.updateMyEmail(v, emailForm.code.trim());
    ElMessage.success("邮箱已更新，下次请使用新邮箱登录");
    emailVisible.value = false;
    if (codeTimer) {
      clearInterval(codeTimer);
      codeTimer = undefined;
    }
    await auth.fetchInfo();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "修改失败");
  } finally {
    emailSaving.value = false;
  }
}

async function load() {
  loading.value = true;
  try {
    const d: NotifyPref = await userApi.getNotifyPrefs();
    form.pointChange = d.pointChange;
    form.schedule = d.schedule;
    form.reviewPending = d.reviewPending;
    form.reviewResult = d.reviewResult;
    form.notice = d.notice;
    form.clockProxy = d.clockProxy;
    form.quietStart = d.quietStart ?? "";
    form.quietEnd = d.quietEnd ?? "";
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "加载订阅配置失败");
  } finally {
    loading.value = false;
  }
}

async function save() {
  // 免打扰：只填一端或格式不对在前端先拦一道
  const s = form.quietStart.trim();
  const e = form.quietEnd.trim();
  if ((s && !/^\d{1,2}:\d{2}$/.test(s)) || (e && !/^\d{1,2}:\d{2}$/.test(e))) {
    ElMessage.warning("免打扰时间格式需为 HH:MM，如 22:00");
    return;
  }
  if ((s || e) && (!s || !e)) {
    ElMessage.warning("免打扰时段需要同时填写开始与结束时间");
    return;
  }
  saving.value = true;
  try {
    await authApi.updateNotifyPrefs({
      pointChange: sw(form.pointChange) ? "1" : "0",
      schedule: sw(form.schedule) ? "1" : "0",
      reviewPending: sw(form.reviewPending) ? "1" : "0",
      reviewResult: sw(form.reviewResult) ? "1" : "0",
      notice: sw(form.notice) ? "1" : "0",
      clockProxy: sw(form.clockProxy) ? "1" : "0",
      quietStart: s || null,
      quietEnd: e || null,
    });
    ElMessage.success("订阅设置已保存");
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : "保存失败");
  } finally {
    saving.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="page">
    <div class="page-header">
      <div>
        <h2 class="title">个人中心</h2>
        <p class="subtitle">账户信息与邮件通知订阅</p>
      </div>
    </div>

    <!-- 账户信息 -->
    <div class="page-card">
      <div class="section-header">
        <h3 class="section-title"><el-icon style="vertical-align: -2px"><UserIcon /></el-icon> 账户信息</h3>
      </div>
      <el-descriptions :column="3" border>
        <el-descriptions-item label="姓名">{{ auth.user?.name }}</el-descriptions-item>
        <el-descriptions-item label="邮箱">{{ auth.user?.email }}</el-descriptions-item>
        <el-descriptions-item label="角色">{{ ROLE_TEXT[auth.user?.prems as Role] ?? auth.user?.prems }}</el-descriptions-item>
      </el-descriptions>
      <div style="margin-top: 12px">
        <el-button :icon="EditPen" @click="openEmailDialog">修改邮箱</el-button>
      </div>
      <el-alert type="info" :closable="false" show-icon style="margin-top: 12px"
        title="通知邮件发送到上方邮箱；修改邮箱需通过新邮箱验证码确认所有权，每日次数由系统设置限制。如需修改密码，可在登录页使用「忘记密码」通过邮箱验证码重置。" />
    </div>

    <!-- 修改邮箱（两步：altcha 防刷发验证码 → 输码确认） -->
    <el-dialog v-model="emailVisible" title="修改邮箱" width="420px">
      <el-form label-width="80px" @submit.prevent="saveEmail">
        <el-form-item label="当前邮箱">
          <el-input :model-value="auth.user?.email" disabled />
        </el-form-item>
        <el-form-item label="新邮箱">
          <div class="email-code-row">
            <el-input v-model="emailForm.email" placeholder="请输入新邮箱" clearable />
            <el-button :loading="codeSending" :disabled="codeCooldown > 0" @click="sendCode">
              {{ codeCooldown > 0 ? `${codeCooldown}s 后重发` : "发送验证码" }}
            </el-button>
          </div>
        </el-form-item>
        <el-form-item label="人机验证">
          <AltchaWidget ref="altchaRef" @verified="onAltchaVerified" />
        </el-form-item>
        <el-form-item label="验证码">
          <el-input v-model="emailForm.code" placeholder="新邮箱收到的 6 位验证码" maxlength="6" @keyup.enter="saveEmail" />
        </el-form-item>
      </el-form>
      <div class="email-tip">验证码 5 分钟内有效；每天请求次数由系统设置限制，管理员可代改</div>
      <template #footer>
        <el-button @click="emailVisible = false">取消</el-button>
        <el-button type="primary" :loading="emailSaving" @click="saveEmail">确认修改</el-button>
      </template>
    </el-dialog>

    <!-- 通知订阅 -->
    <div class="page-card" style="margin-top: 16px" v-loading="loading">
      <div class="section-header">
        <h3 class="section-title">邮件通知订阅</h3>
        <el-button type="primary" :loading="saving" @click="save">保存</el-button>
      </div>
      <el-alert type="info" :closable="false" show-icon style="margin-bottom: 16px"
        title="关闭某类通知后，对应邮件不再投递给您。免打扰时段内的通知会推迟到时段结束后集中发送。" />

      <div class="sub-grid">
        <div class="sub-item">
          <div>
            <div class="sub-name">积分变动</div>
            <div class="sub-desc">您的积分被发放、扣减或调整时通知</div>
          </div>
          <el-switch v-model="form.pointChange" active-value="1" inactive-value="0" />
        </div>
        <div class="sub-item">
          <div>
            <div class="sub-name">日程安排</div>
            <div class="sub-desc">有新的日程指派给您时通知</div>
          </div>
          <el-switch v-model="form.schedule" active-value="1" inactive-value="0" />
        </div>
        <div class="sub-item">
          <div>
            <div class="sub-name">审核待办</div>
            <div class="sub-desc">组织成员提交完成/失败申请待您审核时通知（仅管理者相关）</div>
          </div>
          <el-switch v-model="form.reviewPending" active-value="1" inactive-value="0" />
        </div>
        <div class="sub-item">
          <div>
            <div class="sub-name">审核结果</div>
            <div class="sub-desc">您提交的申请被通过或驳回时通知</div>
          </div>
          <el-switch v-model="form.reviewResult" active-value="1" inactive-value="0" />
        </div>
        <div class="sub-item">
          <div>
            <div class="sub-name">系统与组织公告</div>
            <div class="sub-desc">发布公告时通知</div>
          </div>
          <el-switch v-model="form.notice" active-value="1" inactive-value="0" />
        </div>
        <div class="sub-item">
          <div>
            <div class="sub-name">被代打提醒</div>
            <div class="sub-desc">他人为您代打卡时通知（本人打卡不通知）</div>
          </div>
          <el-switch v-model="form.clockProxy" active-value="1" inactive-value="0" />
        </div>
      </div>

      <div class="quiet-row">
        <span class="quiet-label">免打扰时段</span>
        <el-time-select v-model="form.quietStart" start="00:00" step="00:15" end="23:45" placeholder="开始" clearable style="width: 120px" />
        <span class="quiet-dash">至</span>
        <el-time-select v-model="form.quietEnd" start="00:00" step="00:15" end="23:45" placeholder="结束" clearable style="width: 120px" />
        <span class="quiet-tip">跨天示例：开始 22:00、结束 08:00；两端都清空 = 不启用</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.sub-grid {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.sub-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 8px;
  border-bottom: 1px solid #f0f2f5;
}
.sub-item:last-child {
  border-bottom: none;
}
.sub-name {
  font-size: 14px;
  font-weight: 600;
  color: #303133;
}
.sub-desc {
  font-size: 12.5px;
  color: #909399;
  margin-top: 2px;
}
.quiet-row {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 18px;
  padding: 14px 8px;
  background: #f8f9fc;
  border-radius: 10px;
  flex-wrap: wrap;
}
.quiet-label {
  font-size: 14px;
  font-weight: 600;
  color: #303133;
}
.quiet-dash {
  color: #909399;
}
.quiet-tip {
  font-size: 12px;
  color: #909399;
}
.email-code-row {
  display: flex;
  gap: 8px;
  width: 100%;
}
.email-code-row .el-input {
  flex: 1;
}
.email-tip {
  font-size: 12px;
  color: #909399;
  padding: 0 4px;
}
</style>
