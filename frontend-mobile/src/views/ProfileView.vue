<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { authApi, orgApi, userApi, type Org } from "@/api";
import { ROLE_TEXT, useAuthStore } from "@/stores/auth";
import { useOrgCtx } from "@app/stores/orgctx";

const router = useRouter();
const auth = useAuthStore();
const ctx = useOrgCtx();

const showOrgPicker = ref(false);

const cfgPerm = computed(
  () => ctx.perm("org.timeslot.manage") || ctx.perm("org.point.template") || ctx.perm("org.work.manage") || ctx.perm("org.group.manage")
);

function pickOrg(o: Org) {
  ctx.select(o.id);
  showOrgPicker.value = false;
  showToast(`已切换到「${o.name}」`);
  navigator.vibrate?.(10);
}

/* ---------- 创建组织 ---------- */
const showCreate = ref(false);
const creating = ref(false);
const createForm = ref({ name: "", description: "" });

function openCreate() {
  createForm.value = { name: "", description: "" };
  showCreate.value = true;
}

async function submitCreate() {
  const name = createForm.value.name.trim();
  if (!name) return showToast("请输入组织名称");
  creating.value = true;
  try {
    const org = await orgApi.create(name, createForm.value.description.trim() || undefined);
    await ctx.load(true); // 重新拉取我的组织（新建后我是 owner）
    ctx.select(org.id); // 直接切到新组织
    navigator.vibrate?.(20);
    showToast({ type: "success", message: `组织「${name}」已创建` });
    showCreate.value = false;
    showOrgPicker.value = false;
    router.push("/home");
  } catch (e) {
    showToast(e instanceof Error ? e.message : "创建失败");
  } finally {
    creating.value = false;
  }
}

/* ---------- 邮件通知订阅 ---------- */
const NOTIFY_LABELS = [
  { key: "pointChange", label: "积分变动", desc: "收到积分增减时邮件提醒" },
  { key: "schedule", label: "日程提醒", desc: "日程变更/到期提醒" },
  { key: "reviewPending", label: "待审提醒", desc: "有新申请待审核时提醒" },
  { key: "reviewResult", label: "审核结果", desc: "申请通过或驳回时提醒" },
  { key: "notice", label: "组织公告", desc: "发布新公告时提醒" },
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

/* 免打扰时间选择 */
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, "0"));
const showQuietPicker = ref(false);
const quietPick = ref<string[]>(["22", "00"]);
const quietWhich = ref<"start" | "end">("start");
function openQuiet(which: "start" | "end") {
  quietWhich.value = which;
  const cur = (which === "start" ? notifyForm.value.quietStart : notifyForm.value.quietEnd) || "22:00";
  const [h, m] = cur.split(":");
  quietPick.value = [h ?? "22", m ?? "00"];
  showQuietPicker.value = true;
}
function confirmQuiet() {
  const v = `${quietPick.value[0]}:${quietPick.value[1]}`;
  if (quietWhich.value === "start") notifyForm.value.quietStart = v;
  else notifyForm.value.quietEnd = v;
  showQuietPicker.value = false;
}
function clearQuiet() {
  notifyForm.value.quietStart = "";
  notifyForm.value.quietEnd = "";
  showQuietPicker.value = false;
}

async function logout() {
  try {
    await showConfirmDialog({ title: "退出登录", message: "确定要退出当前账号吗？" });
  } catch {
    return;
  }
  await authApi.logout().catch(() => {});
  auth.clear();
  ctx.clear();
  router.replace("/login");
}
</script>

<template>
  <div>
    <van-nav-bar title="我的" fixed placeholder />
    <div class="page">
      <!-- 用户卡 -->
      <div class="m-card user-card">
        <div class="avatar">{{ (auth.user?.name ?? "?").slice(0, 1) }}</div>
        <div class="user-info">
          <div class="user-name">{{ auth.user?.name }}</div>
          <div class="user-email">{{ auth.user?.email }}</div>
        </div>
        <van-tag type="primary">{{ ROLE_TEXT[auth.user?.prems ?? "user"] }}</van-tag>
      </div>

      <!-- 组织 -->
      <van-cell-group inset class="cell-group">
        <van-cell title="当前组织" :value="ctx.org?.name ?? '未加入'" is-link @click="showOrgPicker = true" />
        <van-cell title="切换组织" :value="`${ctx.orgs.length} 个`" is-link @click="showOrgPicker = true" />
      </van-cell-group>

      <!-- 邮件通知 -->
      <van-cell-group inset class="cell-group">
        <van-cell title="邮件通知" icon="bell" is-link :value="notifyLoaded ? `${notifyOnCount} 项开启` : ''" @click="openNotify" />
      </van-cell-group>

      <!-- 功能入口（按组织级 RBAC 权限渲染） -->
      <van-cell-group inset class="cell-group">
        <van-cell title="组织公告" icon="volume-o" is-link to="/notices" />
        <van-cell v-if="ctx.perm('org.schedule.review')" title="申请审核" icon="records" is-link to="/review" />
        <van-cell v-if="ctx.perm('org.point.exec')" title="快速发分" icon="balance-o" is-link to="/quick-points" />
        <van-cell v-if="ctx.perm('org.member.manage') || ctx.perm('org.member.export')" title="成员管理" icon="friends-o" is-link to="/members" />
        <van-cell v-if="ctx.perm('org.point.log')" title="积分流水" icon="bill-o" is-link to="/org-logs" />
        <van-cell v-if="ctx.perm('org.stats.view')" title="流水分析" icon="chart-trending-o" is-link to="/analytics" />
        <van-cell v-if="ctx.perm('org.schedule.manage') || ctx.perm('org.schedule.submit')" title="日程管理" icon="tosend" is-link to="/schedule-manage" />
        <van-cell v-if="ctx.perm('org.task.manage')" title="定时任务" icon="clock-o" is-link to="/tasks" />
        <van-cell v-if="cfgPerm" title="组织配置" icon="setting-o" is-link to="/config" />
        <van-cell v-if="ctx.perm('org.audit.view')" title="操作审计" icon="shield-o" is-link to="/audit" />
        <van-cell v-if="ctx.canManage" title="归档数据" icon="box" is-link to="/archive" />
        <van-cell v-if="ctx.canManage" title="组织用户" icon="manager" is-link to="/orgusers" />
        <van-cell v-if="ctx.isOwnerAnywhere" title="组织管理" icon="apps-o" is-link to="/orgs" />
        <van-cell v-if="auth.isSuperadmin" title="系统管理" icon="warning-o" is-link to="/system" />
      </van-cell-group>

      <!-- 其他 -->
      <van-cell-group inset class="cell-group">
        <van-cell title="添加到主屏幕" icon="apps-o" @click="showToast('浏览器菜单 → 添加到主屏幕')" />
        <van-cell title="退出登录" icon="cross" is-link @click="logout" />
      </van-cell-group>

      <div class="ver-hint">移动端 PWA v0.1 · 与桌面端数据实时同步</div>
    </div>

    <!-- 组织切换弹层 -->
    <van-popup v-model:show="showOrgPicker" position="bottom" round>
      <div class="picker-title">选择组织</div>
      <div class="picker-list">
        <div
          v-for="o in ctx.orgs"
          :key="o.id"
          class="picker-item"
          :class="{ active: o.id === ctx.orgId }"
          @click="pickOrg(o)"
        >
          <span>{{ o.name }}</span>
          <van-icon v-if="o.id === ctx.orgId" name="success" color="#1989fa" />
        </div>
        <van-empty v-if="!ctx.orgs.length" description="未加入任何组织" />
      </div>
      <div class="picker-create safe-bottom" @click="openCreate">
        <van-icon name="plus" />
        <span>创建新组织</span>
      </div>
    </van-popup>

    <!-- 创建组织弹层 -->
    <van-popup v-model:show="showCreate" position="bottom" round>
      <div class="picker-title">创建组织</div>
      <van-cell-group inset>
        <van-field v-model="createForm.name" label="名称" placeholder="组织名称" maxlength="30" />
        <van-field v-model="createForm.description" label="描述" placeholder="选填" maxlength="100" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showCreate = false">取消</van-button>
        <van-button block round type="primary" :loading="creating" @click="submitCreate">创建</van-button>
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
          <span class="quiet-ok" @click="confirmQuiet">确定</span>
        </div>
        <van-picker v-model="quietPick" :columns="[HOURS, MINUTES]" :show-toolbar="false" />
      </van-popup>
  </div>
</template>

<style scoped>
.user-card {
  display: flex;
  align-items: center;
  gap: 14px;
}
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
.user-name {
  font-size: 18px;
  font-weight: 600;
  color: #323233;
}
.user-email {
  font-size: 12px;
  color: #969799;
  margin-top: 2px;
}
.cell-group {
  margin-top: 12px;
}
.ver-hint {
  text-align: center;
  font-size: 12px;
  color: #c8c9cc;
  padding: 18px 0;
}
.picker-title {
  text-align: center;
  padding: 16px 0 8px;
  font-weight: 600;
  color: #323233;
}
.picker-list {
  max-height: 50vh;
  overflow: auto;
  padding-bottom: calc(12px + var(--safe-bottom));
}
.picker-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 20px;
  font-size: 15px;
  color: #323233;
}
.picker-item:active {
  background: #f2f3f5;
}
.picker-item.active {
  color: #1989fa;
}
.picker-create {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  color: #1989fa;
  font-size: 15px;
  border-top: 1px solid #f2f3f5;
  padding: 14px 0 calc(14px + var(--safe-bottom));
}
.picker-create:active {
  background: #f2f3f5;
}
.popup-foot {
  display: flex;
  gap: 12px;
  padding: 14px 16px 12px;
}
.notify-tip {
  font-size: 12px;
  color: #969799;
  padding: 10px 20px 0;
}
.quiet-bar {
  display: flex;
  justify-content: space-between;
  padding: 14px 20px 4px;
  font-size: 14px;
}
.quiet-clear { color: #969799; }
.quiet-ok { color: #1989fa; font-weight: 500; }
</style>
