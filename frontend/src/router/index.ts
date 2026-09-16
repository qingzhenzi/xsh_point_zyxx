import { createRouter, createWebHistory, type RouteRecordRaw } from "vue-router";
import { useAuthStore } from "@/stores/auth";

declare module "vue-router" {
  interface RouteMeta {
    /** 页面标题 */
    title?: string;
    /** 公开页（无需登录） */
    public?: boolean;
    /** 最低角色要求 */
    role?: "superadmin" | "admin" | "user";
    /** 菜单图标名（侧边栏使用） */
    icon?: string;
  }
}

const routes: RouteRecordRaw[] = [
  { path: "/login", component: () => import("@/views/LoginView.vue"), meta: { public: true, title: "登录" } },
  { path: "/reset", component: () => import("@/views/ResetPasswordView.vue"), meta: { public: true, title: "重置密码" } },
  { path: "/public/org/:orgId", component: () => import("@/views/PublicOrgStatsView.vue"), meta: { public: true, title: "组织公示" } },
  {
    path: "/",
    component: () => import("@/layouts/MainLayout.vue"),
    children: [
      { path: "", redirect: "/dashboard" },
      { path: "dashboard", component: () => import("@/views/DashboardView.vue"), meta: { title: "首页", icon: "HomeFilled" } },
      { path: "orgs", component: () => import("@/views/OrgsView.vue"), meta: { title: "我的组织", icon: "OfficeBuilding" } },
      { path: "orgs/:id", component: () => import("@/views/OrgDetailView.vue"), meta: { title: "组织详情" } },
      { path: "orgs/:orgId/analyze", name: "org-analyze", component: () => import("@/views/OrgAnalyzeView.vue"), meta: { title: "流水分析大屏" } },
      { path: "users", component: () => import("@/views/UsersView.vue"), meta: { title: "用户管理", role: "admin", icon: "User" } },
      { path: "alerts", component: () => import("@/views/AlertsView.vue"), meta: { title: "系统公告", role: "admin", icon: "Bell" } },
      { path: "system", component: () => import("@/views/SystemView.vue"), meta: { title: "系统配置", role: "admin", icon: "Setting" } },
      { path: "system/permissions", component: () => import("@/views/SystemPermissionsView.vue"), meta: { title: "用户权限", role: "superadmin", icon: "Key" } },
      { path: "profile", component: () => import("@/views/ProfileView.vue"), meta: { title: "个人中心", icon: "Bell" } },
    ],
  },
  { path: "/:pathMatch(.*)*", redirect: "/dashboard" },
];

const router = createRouter({
  history: createWebHistory(),
  routes,
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (!auth.loaded) await auth.fetchInfo();

  if (to.meta.public) return true;
  if (!auth.user) return { path: "/login", query: { redirect: to.fullPath } };

  const role = to.meta.role;
  if (role && !auth.hasRole(role)) return { path: "/dashboard" };
  return true;
});

router.afterEach((to) => {
  const base = "组织与积分管理系统";
  document.title = to.meta.title ? `${to.meta.title} · ${base}` : base;
});

export default router;
