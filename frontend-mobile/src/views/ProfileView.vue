<script setup lang="ts">
import { computed, onActivated, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { authApi, orgApi, userApi, type Org } from "@/api";
import { ROLE_TEXT, useAuthStore } from "@/stores/auth";
import { useOrgCtx } from "@app/stores/orgctx";
import { clearDataCache } from "@app/utils/dataCache";
import { clearMessages } from "@app/agent/history";
import { useAgentUi } from "@app/stores/agentUi";

// keep-alive include 依赖组件名（不写则缓存不生效，页面每次切换都重建）
defineOptions({ name: "ProfileView" });

const router = useRouter();
const auth = useAuthStore();
const ctx = useOrgCtx();
const agentUi = useAgentUi();

// 空闲时预取「个人设置」页面 chunk：点开时不再等待下载，消除进入卡顿
onMounted(() => {
  const w = window as Window & { requestIdleCallback?: (cb: () => void) => number };
  const idle = w.requestIdleCallback ?? ((cb: () => void) => setTimeout(cb, 1500));
  idle(() => {
    import("@app/views/SettingsView.vue").catch(() => {});
  });
});

// keep-alive 页回访：刷新组织上下文（成员身份/权限可能被管理员变更）
let activatedOnce = false;
onActivated(() => {
  if (!activatedOnce) {
    activatedOnce = true;
    return; // 首次 activated 紧随 mounted，避免双请求
  }
  void ctx.load().catch(() => {});
});

const showOrgPicker = ref(false);

/* ---------- 改名（管理员/超管自改；普通用户不显示入口） ---------- */
const showNameEdit = ref(false);
const nameForm = ref("");
const nameSaving = ref(false);
function openNameEdit() {
  nameForm.value = auth.user?.name ?? "";
  showNameEdit.value = true;
}
async function saveName() {
  const name = nameForm.value.trim();
  if (!name) return showToast("请输入姓名");
  if (name === auth.user?.name) return (showNameEdit.value = false);
  nameSaving.value = true;
  try {
    const r = await userApi.updateMyName(name);
    if (r.changed) {
      await auth.fetchInfo(); // 刷新本地用户快照
      navigator.vibrate?.(15);
      showToast({ type: "success", message: "姓名已更新" });
    }
    showNameEdit.value = false;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    nameSaving.value = false;
  }
}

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

async function logout() {
  try {
    await showConfirmDialog({ title: "退出登录", message: "确定要退出当前账号吗？" });
  } catch {
    return;
  }
  await authApi.logout().catch(() => {});
  const uid = auth.user?.id;
  auth.clear();
  ctx.clear();
  clearDataCache(); // 共用设备：登出清空本地缓存的组织/成员/申请等业务数据
  // 本机助手对话里可能有成员姓名、分值、图片，登出必须一并清掉（仍按 uid 兜底隔离）
  await clearMessages(uid).catch(() => {});
  router.replace("/login");
}
</script>

<template>
  <div>
    <van-nav-bar title="我的" fixed placeholder safe-area-inset-top />
    <div class="page">
      <!-- 用户卡 -->
      <div class="m-card user-card">
        <div class="avatar">{{ (auth.user?.name ?? "?").slice(0, 1) }}</div>
        <div class="user-info">
          <div class="user-name">{{ auth.user?.name }}</div>
          <div class="user-email">{{ auth.user?.email }}</div>
        </div>
        <van-tag type="primary">{{ ROLE_TEXT[auth.user?.prems ?? "user"] }}</van-tag>
        <van-button v-if="auth.isAdmin" size="mini" plain round class="name-edit-btn" @click="openNameEdit">改名</van-button>
      </div>

      <!-- 组织 -->
      <van-cell-group inset class="cell-group">
        <van-cell title="当前组织" :value="ctx.org?.name ?? '未加入'" is-link @click="showOrgPicker = true" />
        <van-cell title="切换组织" :value="`${ctx.orgs.length} 个`" is-link @click="showOrgPicker = true" />
      </van-cell-group>

      <!-- AI 助手 -->
      <van-cell-group inset class="cell-group">
        <van-cell title="本机助手" icon="chat-o" is-link @click="agentUi.open()">
          <template #value>
            <span v-if="agentUi.pendingCount" class="pending-pill">{{ agentUi.pendingCount }} 待确认</span>
            <span v-else>随手发分 / 查日程</span>
          </template>
        </van-cell>
        <van-cell title="AI 模型设置" icon="setting-o" is-link to="/model-settings" />
      </van-cell-group>

      <!-- 邮件通知 -->
      <van-cell-group inset class="cell-group">
        <van-cell title="个人设置" icon="setting-o" is-link to="/settings" />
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
        <van-cell v-if="ctx.perm('org.point.request')" title="积分申请" icon="edit" is-link to="/point-request" />
        <van-cell v-if="ctx.perm('org.point.review')" title="积分审核" icon="checked" is-link to="/point-review" />
        <van-cell v-if="ctx.perm('org.task.manage')" title="定时任务" icon="clock-o" is-link to="/tasks" />
        <van-cell v-if="cfgPerm" title="组织配置" icon="setting-o" is-link to="/config" />
        <van-cell v-if="ctx.perm('org.audit.view')" title="操作审计" icon="shield-o" is-link to="/audit" />
        <van-cell v-if="ctx.canManage" title="归档数据" icon="box" is-link to="/archive" />
        <van-cell v-if="ctx.canManage" title="组织用户" icon="manager" is-link to="/orgusers" />
        <van-cell v-if="ctx.isOwnerAnywhere" title="组织管理" icon="apps-o" is-link to="/orgs" />
        <van-cell v-if="auth.canManageUsers" title="系统管理" icon="warning-o" is-link to="/system" />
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
      <div v-if="auth.canCreateOrg" class="picker-create safe-bottom" @click="openCreate">
        <van-icon name="plus" />
        <span>创建新组织</span>
      </div>
    </van-popup>

    <!-- 改名弹层（管理员/超管自改） -->
    <van-popup v-model:show="showNameEdit" position="bottom" round>
      <div class="picker-title">修改姓名</div>
      <van-cell-group inset>
        <van-field v-model="nameForm" label="姓名" placeholder="1~20 字" maxlength="20" clearable />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showNameEdit = false">取消</van-button>
        <van-button block round type="primary" :loading="nameSaving" @click="saveName">保存</van-button>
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
  </div>
</template>

<style scoped>
.user-card {
  display: flex;
  align-items: center;
  gap: 14px;
}
.name-edit-btn {
  margin-left: auto;
  flex-shrink: 0;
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
  padding-bottom: calc(12px + max(var(--app-kb), var(--safe-bottom)));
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
.pending-pill { color: #ee0a24; font-size: 12px; font-weight: 600; }
</style>
