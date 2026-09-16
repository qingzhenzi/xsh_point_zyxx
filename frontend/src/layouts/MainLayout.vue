<script setup lang="ts">
import { computed, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  HomeFilled,
  OfficeBuilding,
  User,
  Bell,
  Setting,
  Key,
  Fold,
  Expand,
  ArrowDown,
  SwitchButton,
} from "@element-plus/icons-vue";
import { useAuthStore, ROLE_TEXT, type Role } from "@/stores/auth";
import { authApi } from "@/api";

const auth = useAuthStore();
const route = useRoute();
const router = useRouter();

const collapsed = ref(false);

const menus = computed(() =>
  [
    { index: "/dashboard", title: "首页", icon: HomeFilled, show: true },
    { index: "/orgs", title: "我的组织", icon: OfficeBuilding, show: true },
    { index: "/users", title: "用户管理", icon: User, show: auth.hasRole("admin") },
    { index: "/alerts", title: "系统公告", icon: Bell, show: auth.hasRole("admin") },
    { index: "/profile", title: "个人中心", icon: Bell, show: true },
    { index: "/system", title: "系统配置", icon: Setting, show: auth.hasRole("admin") },
    { index: "/system/permissions", title: "用户权限", icon: Key, show: auth.isSuperadmin },
  ].filter((m) => m.show)
);

const roleText = computed(() =>
  auth.user ? ROLE_TEXT[auth.user.prems as Role] ?? auth.user.prems : ""
);

// 组织详情页高亮「我的组织」菜单
const activeMenu = computed(() =>
  route.path.startsWith("/orgs") ? "/orgs" : route.path
);

const pageTitle = computed(() => {
  if (route.path.startsWith("/orgs/")) return "组织详情";
  return route.meta.title ?? "";
});

async function logout() {
  try {
    await authApi.logout();
  } catch {
    /* 忽略 */
  }
  auth.clear();
  router.push("/login");
}

async function onUserCommand(command: string) {
  if (command === "logout") await logout();
}
</script>

<template>
  <el-container class="layout">
    <!-- 侧边栏 -->
    <el-aside :width="collapsed ? '64px' : '232px'" class="aside">
      <div class="logo" :class="{ collapsed }">
        <div class="logo-mark">积</div>
        <transition name="fade">
          <span v-if="!collapsed" class="logo-text">组织积分系统</span>
        </transition>
      </div>

      <el-menu
        :default-active="activeMenu"
        router
        :collapse="collapsed"
        :collapse-transition="false"
        class="menu"
      >
        <el-menu-item v-for="m in menus" :key="m.index" :index="m.index">
          <el-icon><component :is="m.icon" /></el-icon>
          <template #title>{{ m.title }}</template>
        </el-menu-item>
      </el-menu>

      <div class="collapse-btn" @click="collapsed = !collapsed">
        <el-icon :size="16"><Fold v-if="!collapsed" /><Expand v-else /></el-icon>
      </div>
    </el-aside>

    <el-container class="body">
      <!-- 顶栏 -->
      <el-header class="header" :height="'60px'">
        <div class="header-left">
          <span class="page-title">{{ pageTitle }}</span>
        </div>
        <el-dropdown trigger="click" @command="onUserCommand">
          <div class="user-chip">
            <span class="user-name">{{ auth.user?.name }}</span>
            <el-tag size="small" effect="light" round>{{ roleText }}</el-tag>
            <el-icon class="user-arrow"><ArrowDown /></el-icon>
          </div>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item disabled>
                {{ auth.user?.email }}
              </el-dropdown-item>
              <el-dropdown-item divided command="logout">
                <el-icon><SwitchButton /></el-icon>
                退出登录
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </el-header>

      <!-- 内容区 -->
      <el-main class="main">
        <router-view />
      </el-main>
    </el-container>
  </el-container>
</template>

<style scoped>
.layout {
  height: 100vh;
}

/* ---------- 侧边栏 ---------- */
.aside {
  background: var(--app-sidebar-bg);
  display: flex;
  flex-direction: column;
  transition: width 0.2s ease;
  overflow: hidden;
}
.logo {
  height: 60px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 18px;
  flex-shrink: 0;
  overflow: hidden;
}
.logo-mark {
  width: 32px;
  height: 32px;
  border-radius: 8px;
  background: linear-gradient(135deg, #6366f1, #8b5cf6);
  color: #fff;
  font-size: 16px;
  font-weight: 700;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.logo-text {
  color: #fff;
  font-size: 15px;
  font-weight: 600;
  white-space: nowrap;
}
.menu {
  flex: 1;
  background: transparent;
  padding: 8px;
}
.menu :deep(.el-menu-item) {
  height: 44px;
  margin-bottom: 4px;
  border-radius: 8px;
  color: #9aa3b8;
}
.menu :deep(.el-menu-item:hover) {
  color: #fff;
  background: rgba(255, 255, 255, 0.06);
}
.menu :deep(.el-menu-item.is-active) {
  color: #fff;
  background: var(--el-color-primary);
}
.collapse-btn {
  height: 44px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: #9aa3b8;
  cursor: pointer;
  flex-shrink: 0;
}
.collapse-btn:hover {
  color: #fff;
  background: rgba(255, 255, 255, 0.06);
}

/* ---------- 顶栏 ---------- */
.body {
  min-width: 0;
}
.header {
  background: #fff;
  border-bottom: 1px solid #eef0f5;
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 0 20px;
}
.page-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--app-text-primary);
}
.user-chip {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  padding: 4px 8px;
  border-radius: 8px;
  outline: none;
}
.user-chip:hover {
  background: #f4f6fb;
}
.user-name {
  font-size: 14px;
  color: var(--app-text-primary);
}
.user-arrow {
  color: var(--app-text-muted);
  font-size: 12px;
}

/* ---------- 内容区 ---------- */
.main {
  background: var(--app-bg);
  padding: 20px;
  overflow-y: auto;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.15s;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}
</style>
