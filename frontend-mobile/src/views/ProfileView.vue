<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { authApi, type Org } from "@/api";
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
        <van-cell title="当前组织" :value="ctx.org?.name ?? '未加入'" is-link @click="ctx.orgs.length > 1 && (showOrgPicker = true)" />
        <van-cell title="切换组织" :value="`${ctx.orgs.length} 个`" is-link @click="showOrgPicker = true" />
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
        <van-cell v-if="ctx.canManage" title="组织管理" icon="apps-o" is-link to="/orgs" />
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
</style>
