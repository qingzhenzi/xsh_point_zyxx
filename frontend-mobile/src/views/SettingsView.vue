<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { showToast } from "vant";
import AltchaWidget from "@/components/AltchaWidget.vue";
import { userApi } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { useSafeBack } from "@app/composables/navigation";

const onBack = useSafeBack();

const router = useRouter();
const auth = useAuthStore();

/* ---------- 修改邮箱（altcha 防刷 → 新邮箱收验证码 → 输码确认） ---------- */
const showEmail = ref(false);
const emailForm = ref({ email: "", code: "" });
const emailSaving = ref(false);
const altchaPayload = ref("");
const altchaRef = ref<InstanceType<typeof AltchaWidget>>();
const codeSending = ref(false);
const codeCooldown = ref(0);
let codeTimer: ReturnType<typeof setInterval> | undefined;
function onAltchaVerified(payload: string) {
  altchaPayload.value = payload;
}
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
function openEmail() {
  emailForm.value = { email: "", code: "" };
  altchaPayload.value = "";
  codeCooldown.value = 0;
  showEmail.value = true;
}
async function sendEmailCode() {
  const v = emailForm.value.email.trim();
  if (!EMAIL_RE.test(v)) return showToast("请输入正确的新邮箱");
  if (!altchaPayload.value) return showToast("请先完成人机验证");
  codeSending.value = true;
  try {
    await userApi.sendEmailChangeCode(v, altchaPayload.value);
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "验证码已发送，请查收新邮箱" });
    codeCooldown.value = 60;
    codeTimer = setInterval(() => {
      codeCooldown.value -= 1;
      if (codeCooldown.value <= 0 && codeTimer) {
        clearInterval(codeTimer);
        codeTimer = undefined;
      }
    }, 1000);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "发送失败");
    altchaRef.value?.reset();
    altchaPayload.value = "";
  } finally {
    codeSending.value = false;
  }
}
async function saveEmail() {
  const v = emailForm.value.email.trim();
  if (!EMAIL_RE.test(v)) return showToast("请输入正确的新邮箱");
  if (!/^\d{6}$/.test(emailForm.value.code.trim())) return showToast("请输入 6 位验证码");
  emailSaving.value = true;
  try {
    await userApi.updateMyEmail(v, emailForm.value.code.trim());
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "邮箱已更新，下次请用新邮箱登录" });
    showEmail.value = false;
    if (codeTimer) {
      clearInterval(codeTimer);
      codeTimer = undefined;
    }
    await auth.fetchInfo();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "修改失败");
  } finally {
    emailSaving.value = false;
  }
}

/* ---------- 修改密码 ---------- */
const pwdForm = ref({ oldPassword: "", newPassword: "", confirm: "" });
const pwdSaving = ref(false);
const pwdShow = ref({ old: false, next: false, confirm: false });
const pwdReady = computed(() => pwdForm.value.oldPassword && pwdForm.value.newPassword.length >= 8 && pwdForm.value.confirm);

async function savePassword() {
  const f = pwdForm.value;
  if (!f.oldPassword) return showToast("请输入当前密码");
  if (f.newPassword.length < 8) return showToast("新密码至少 8 位");
  if (f.newPassword !== f.confirm) return showToast("两次输入的新密码不一致");
  if (f.oldPassword === f.newPassword) return showToast("新密码不能与当前密码相同");
  pwdSaving.value = true;
  try {
    await userApi.changePassword(f.oldPassword, f.newPassword);
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "密码已修改" });
    pwdForm.value = { oldPassword: "", newPassword: "", confirm: "" };
  } catch (e) {
    showToast(e instanceof Error ? e.message : "修改失败");
  } finally {
    pwdSaving.value = false;
  }
}

/* ---------- 邮件通知订阅 ---------- */
const NOTIFY_LABELS = [
  { key: "pointChange", label: "积分变动", desc: "收到积分增减时邮件提醒" },
  { key: "schedule", label: "日程提醒", desc: "日程变更/到期提醒" },
  { key: "reviewPending", label: "待审提醒", desc: "有新申请待审核时提醒" },
  { key: "reviewResult", label: "审核结果", desc: "申请通过或驳回时提醒" },
  { key: "notice", label: "组织公告", desc: "发布新公告时提醒" },
  { key: "clockProxy", label: "被代打提醒", desc: "他人为你代打卡时提醒（本人打卡不提醒）" },
] as const;
const showNotify = ref(false);
const notifyLoaded = ref(false);
const notifySaving = ref(false);
const notifyForm = ref<Record<string, string>>({});
const notifyOnCount = computed(() => NOTIFY_LABELS.filter((it) => notifyForm.value[it.key] === "1").length);

async function openNotify() {
  showNotify.value = true;
  if (notifyLoaded.value) return;
  try {
    const d = await userApi.getNotifyPrefs();
    notifyForm.value = {
      pointChange: d.pointChange,
      schedule: d.schedule,
      reviewPending: d.reviewPending,
      reviewResult: d.reviewResult,
      notice: d.notice,
      clockProxy: d.clockProxy,
      quietStart: d.quietStart ?? "",
      quietEnd: d.quietEnd ?? "",
    };
    notifyLoaded.value = true;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载订阅配置失败");
    showNotify.value = false;
  }
}

async function saveNotify() {
  const f = notifyForm.value;
  const qs = f.quietStart?.trim() ?? "";
  const qe = f.quietEnd?.trim() ?? "";
  if (!!qs !== !!qe) return showToast("免打扰时段需要同时填写开始与结束时间");
  if ((qs && !/^\d{1,2}:\d{2}$/.test(qs)) || (qe && !/^\d{1,2}:\d{2}$/.test(qe))) return showToast("免打扰时间格式需为 HH:MM，如 22:00");
  notifySaving.value = true;
  try {
    await userApi.updateNotifyPrefs({
      pointChange: f.pointChange === "1" ? "1" : "0",
      schedule: f.schedule === "1" ? "1" : "0",
      reviewPending: f.reviewPending === "1" ? "1" : "0",
      reviewResult: f.reviewResult === "1" ? "1" : "0",
      notice: f.notice === "1" ? "1" : "0",
      clockProxy: f.clockProxy === "1" ? "1" : "0",
      quietStart: qs || null,
      quietEnd: qe || null,
    });
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "订阅设置已保存" });
    showNotify.value = false;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    notifySaving.value = false;
  }
}

/* 免打扰时间选择：单列 30 分钟粒度（HH:MM），避免多列 picker 兼容问题 */
const QUIET_TIMES = (() => {
  const arr: { text: string; value: string }[] = [];
  for (let h = 0; h < 24; h++) {
    const hh = String(h).padStart(2, "0");
    for (const m of ["00", "30"]) {
      const v = `${hh}:${m}`;
      arr.push({ text: v, value: v });
    }
  }
  return arr;
})();
const showQuietPicker = ref(false);
const quietPick = ref<string[]>(["22:00"]);
const quietWhich = ref<"start" | "end">("start");
function openQuiet(which: "start" | "end") {
  quietWhich.value = which;
  const cur = (which === "start" ? notifyForm.value.quietStart : notifyForm.value.quietEnd) || "22:00";
  quietPick.value = [QUIET_TIMES.some((o) => o.value === cur) ? cur : "22:00"];
  showQuietPicker.value = true;
}
function confirmQuiet() {
  const v = quietPick.value[0] ?? "22:00";
  if (quietWhich.value === "start") notifyForm.value.quietStart = v;
  else notifyForm.value.quietEnd = v;
  showQuietPicker.value = false;
}
function clearQuiet() {
  notifyForm.value.quietStart = "";
  notifyForm.value.quietEnd = "";
  showQuietPicker.value = false;
}
</script>

<template>
  <div>
    <van-nav-bar title="个人设置" left-arrow left-text="返回" safe-area-inset-top @click-left="onBack" />
    <div class="page">
      <!-- 账号信息（只读） -->
      <div class="m-card user-card">
        <div class="avatar">{{ (auth.user?.name ?? "?").slice(0, 1) }}</div>
        <div class="user-info">
          <div class="user-name">{{ auth.user?.name }}</div>
          <div class="user-email">{{ auth.user?.email }}</div>
        </div>
      </div>

      <!-- 账号安全 -->
      <div class="section-title">账号安全</div>
      <van-cell-group inset>
        <van-cell title="修改邮箱" icon="envelop-o" is-link :label="auth.user?.email" @click="openEmail" />
      </van-cell-group>

      <!-- 修改密码 -->
      <div class="section-title">修改密码</div>
      <van-cell-group inset>
        <van-field
          v-model="pwdForm.oldPassword"
          label="当前密码"
          :type="pwdShow.old ? 'text' : 'password'"
          placeholder="输入当前密码"
          right-icon="eye-o"
          @click-right-icon="pwdShow.old = !pwdShow.old"
        />
        <van-field
          v-model="pwdForm.newPassword"
          label="新密码"
          :type="pwdShow.next ? 'text' : 'password'"
          placeholder="至少 8 位"
          right-icon="eye-o"
          @click-right-icon="pwdShow.next = !pwdShow.next"
        />
        <van-field
          v-model="pwdForm.confirm"
          label="确认新密码"
          :type="pwdShow.confirm ? 'text' : 'password'"
          placeholder="再次输入新密码"
          right-icon="eye-o"
          @click-right-icon="pwdShow.confirm = !pwdShow.confirm"
        />
      </van-cell-group>
      <div class="btn-bar">
        <van-button type="primary" block round :loading="pwdSaving" :disabled="!pwdReady" @click="savePassword">保存新密码</van-button>
      </div>

      <!-- 通知订阅 -->
      <div class="section-title">通知</div>
      <van-cell-group inset>
        <van-cell title="邮件通知订阅" icon="bell" is-link :value="notifyLoaded ? `${notifyOnCount} 项开启` : ''" @click="openNotify" />
      </van-cell-group>

      <!-- 关于 -->
      <div class="section-title">关于</div>
      <van-cell-group inset>
        <van-cell title="版本" value="移动端 PWA v0.1" />
        <van-cell title="数据同步" value="与桌面端实时同步" />
      </van-cell-group>
    </div>

    <!-- 修改邮箱（两步：altcha 防刷发验证码 → 输码确认） -->
    <van-popup v-model:show="showEmail" position="bottom" round :style="{ maxHeight: '85vh' }">
      <div class="picker-title">修改邮箱</div>
      <van-cell-group inset>
        <van-field :model-value="auth.user?.email" label="当前邮箱" readonly />
        <van-field v-model="emailForm.email" label="新邮箱" placeholder="请输入新邮箱" clearable />
      </van-cell-group>
      <div class="altcha-wrap">
        <AltchaWidget ref="altchaRef" @verified="onAltchaVerified" />
      </div>
      <div class="btn-bar email-btn-bar">
        <van-button block round :loading="codeSending" :disabled="codeCooldown > 0" @click="sendEmailCode">
          {{ codeCooldown > 0 ? `${codeCooldown}s 后可重发验证码` : "发送验证码到新邮箱" }}
        </van-button>
      </div>
      <van-cell-group inset>
        <van-field v-model="emailForm.code" label="验证码" type="digit" maxlength="6" placeholder="新邮箱收到的 6 位验证码" />
      </van-cell-group>
      <div class="email-tip">验证码 5 分钟内有效；每天请求次数由系统设置限制，管理员可代改</div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showEmail = false">取消</van-button>
        <van-button block round type="primary" :loading="emailSaving" @click="saveEmail">确认修改</van-button>
      </div>
    </van-popup>

    <!-- 邮件通知订阅弹层 -->
    <van-popup v-model:show="showNotify" position="bottom" round :style="{ maxHeight: '80vh' }">
      <div class="picker-title">邮件通知订阅</div>
      <van-cell-group inset>
        <van-cell v-for="it in NOTIFY_LABELS" :key="it.key" :title="it.label" :label="it.desc" center>
          <template #right-icon>
            <van-switch :model-value="notifyForm[it.key] === '1'" size="22" @update:model-value="(v: unknown) => (notifyForm[it.key] = v ? '1' : '0')" />
          </template>
        </van-cell>
        <van-field :model-value="notifyForm.quietStart" label="免打扰开始" placeholder="未开启" readonly is-link @click="openQuiet('start')" />
        <van-field :model-value="notifyForm.quietEnd" label="免打扰结束" placeholder="未开启" readonly is-link @click="openQuiet('end')" />
      </van-cell-group>
      <div class="notify-tip">免打扰时段内的通知推迟到时段结束后集中发送</div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showNotify = false">取消</van-button>
        <van-button block round type="primary" :loading="notifySaving" @click="saveNotify">保存</van-button>
      </div>
    </van-popup>

    <!-- 免打扰时间选择 -->
    <van-popup v-model:show="showQuietPicker" position="bottom" round>
      <div class="quiet-bar">
        <span class="quiet-clear" @click="clearQuiet">清除</span>
        <span class="quiet-title">选择时间（30 分钟粒度）</span>
        <span class="quiet-ok" @click="confirmQuiet">确定</span>
      </div>
      <van-picker v-model="quietPick" :columns="QUIET_TIMES" :visible-item-count="7" :show-toolbar="false" />
    </van-popup>
  </div>
</template>

<style scoped>
.user-card { display: flex; align-items: center; gap: 14px; }
.avatar {
  width: 52px;
  height: 52px;
  border-radius: 50%;
  background: #1989fa;
  color: #fff;
  font-size: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.user-name { font-size: 17px; font-weight: 600; }
.user-email { font-size: 12px; color: #969799; margin-top: 2px; }
.section-title { font-weight: 600; margin: 18px 18px 8px; font-size: 14px; color: #646566; }
.btn-bar { padding: 14px 18px 0; }
.notify-tip { font-size: 12px; color: #969799; padding: 8px 18px; }
.picker-title { font-weight: 600; text-align: center; padding: 14px 0 8px; }
.altcha-wrap {
  margin: 14px auto 0;
  max-width: 340px;
  display: flex;
  justify-content: center;
}
.email-btn-bar { padding: 14px 18px 14px; }
.email-tip { font-size: 12px; color: #969799; padding: 10px 18px; }
.popup-foot { display: flex; gap: 10px; padding: 12px 18px; }
.quiet-bar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 18px;
  font-size: 14px;
}
.quiet-clear { color: #969799; }
.quiet-title { color: #323233; font-size: 13px; }
.quiet-ok { color: #1989fa; font-weight: 600; }
</style>
