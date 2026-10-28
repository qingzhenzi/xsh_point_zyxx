import { createRouter, createWebHistory } from "vue-router";
import { useAuthStore } from "@/stores/auth";
import { useOrgCtx } from "@app/stores/orgctx";

const router = createRouter({
  // BASE_URL：部署在 /m/ 子路径时由 vite --base 注入，根路径部署时为 "/"
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    { path: "/login", name: "login", component: () => import("@app/views/LoginView.vue"), meta: { public: true } },
    {
      path: "/",
      component: () => import("@app/layouts/TabLayout.vue"),
      children: [
        { path: "", redirect: "/home" },
        { path: "home", name: "home", component: () => import("@app/views/HomeView.vue"), meta: { tabbar: true } },
        { path: "schedule", name: "schedule", component: () => import("@app/views/ScheduleView.vue"), meta: { tabbar: true } },
        { path: "schedule/:id", name: "scheduleDetail", component: () => import("@app/views/ScheduleDetailView.vue") },
        { path: "schedule/proxy/:batchId", name: "scheduleProxyGroup", component: () => import("@app/views/ProxyGroupView.vue") },
        { path: "review", name: "review", component: () => import("@app/views/ReviewView.vue") },
        { path: "quick-points", name: "quickPoints", component: () => import("@app/views/QuickPointsView.vue") },
        { path: "org-logs", name: "orgLogs", component: () => import("@app/views/OrgLogsView2.vue") },
        { path: "analytics", name: "analytics", component: () => import("@app/views/AnalyticsView.vue") },
        { path: "tasks", name: "tasks", component: () => import("@app/views/TasksView.vue") },
        { path: "members", name: "members", component: () => import("@app/views/MembersView.vue") },
        { path: "members/:id", name: "memberDetail", component: () => import("@app/views/MemberDetailView.vue") },
        { path: "audit", name: "audit", component: () => import("@app/views/AuditView.vue") },
        { path: "notices", name: "notices", component: () => import("@app/views/NoticesView.vue") },
        { path: "points", name: "points", component: () => import("@app/views/PointsView.vue"), meta: { tabbar: true } },
        { path: "profile", name: "profile", component: () => import("@app/views/ProfileView.vue"), meta: { tabbar: true } },
        // AI 功能只在显式访问 /ai 时出现；默认页面不渲染任何 AI UI
        { path: "ai", name: "ai", component: () => import("@app/views/AgentView.vue"), meta: { fullscreen: true } },
        { path: "assistant", redirect: "/ai" },
        { path: "model-settings", name: "modelSettings", component: () => import("@app/views/ModelSettingsView.vue"),  },
        { path: "settings", name: "settings", component: () => import("@app/views/SettingsView.vue") },
        // ---- 管理端补全 ----
        { path: "config", name: "config", component: () => import("@app/views/ConfigView.vue") },
        { path: "schedule-manage", name: "scheduleManage", component: () => import("@app/views/ScheduleManageView.vue") },
        { path: "schedule-manage/:id", name: "scheduleManageDetail", component: () => import("@app/views/ScheduleManageDetailView.vue") },
        { path: "point-request", name: "pointRequest", component: () => import("@app/views/PointRequestView.vue") },
        { path: "attendance", name: "attendance", component: () => import("@app/views/AttendanceView.vue") },
        { path: "point-review", name: "pointReview", component: () => import("@app/views/PointReviewView.vue") },
        { path: "archive", name: "archive", component: () => import("@app/views/ArchiveView.vue") },
        { path: "orgusers", name: "orgusers", component: () => import("@app/views/OrgUsersView.vue") },
        { path: "orgs", name: "orgs", component: () => import("@app/views/OrgsView.vue") },
        { path: "system", name: "system", component: () => import("@app/views/SystemView.vue") },
        { path: "dbg-repro", name: "dbgRepro", component: () => import("@app/views/DbgReproView.vue") },
      ],
    },
    // ---- 免登录页 ----
    { path: "/reset-password", name: "resetPassword", component: () => import("@app/views/ResetPasswordView.vue"), meta: { public: true } },
    { path: "/public/org/:orgId", name: "publicStats", component: () => import("@app/views/PublicStatsView.vue"), meta: { public: true } },
    { path: "/:pathMatch(.*)*", redirect: "/home" },
  ],
});

router.beforeEach(async (to) => {
  const auth = useAuthStore();
  if (!auth.loaded) await auth.fetchInfo();
  if (!to.meta.public && !auth.user) return { path: "/login", query: { redirect: to.fullPath } };
  if (to.path === "/login" && auth.user) return { path: "/home" };
  // 进入主框架前确保组织上下文就绪（失败静默：页面各自处理空态）
  if (!to.meta.public && auth.user) {
    const ctx = useOrgCtx();
    await ctx.load().catch(() => {});
  }
  return true;
});

// 发版后旧标签页懒加载已被部署清掉的旧 chunk（nginx try_files 回落 200+HTML）→ 动态导入失败。
// 自动整页重载一次拉新 index.html/新 chunk，替代「到哪个页手动刷新哪个页」；10s 内只重一次防循环。
const CHUNK_LOAD_ERR = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i;
router.onError((error, to) => {
  const last = Number(sessionStorage.getItem("sw:chunk-reload") || 0);
  if (CHUNK_LOAD_ERR.test(error?.message || "") && Date.now() - last > 10_000) {
    sessionStorage.setItem("sw:chunk-reload", String(Date.now()));
    window.location.assign(to.fullPath);
  }
});
router.afterEach(() => sessionStorage.removeItem("sw:chunk-reload"));

export default router;
