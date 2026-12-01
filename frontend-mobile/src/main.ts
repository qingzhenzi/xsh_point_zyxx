import { createApp } from "vue";
import { createPinia } from "pinia";
import Vant from "vant";
import "altcha"; // 注册 <altcha-widget> Web Component（与桌面端一致）
import App from "@app/App.vue";
import router from "@app/router";
import { registerSW } from "@app/pwa/register";
import { showUpgradeOverlay } from "@app/pwa/upgradeOverlay";
import { initInstallPrompt } from "@app/pwa/install";
import { showToast } from "vant";
import { http, ApiError } from "@/api/http";
import { useAuthStore } from "@/stores/auth";
import { installViewportVars } from "@app/composables/viewport";
import "@app/styles/global.css";
import "vant/lib/index.css";

// 真实可视高度/键盘遮挡高度写入 CSS 变量（聊天输入框、固定操作栏据此避让键盘）
installViewportVars();

// Tab 切换由 TabLayout 自己记住/恢复滚动位置，关闭浏览器默认的 history 滚动恢复，避免互相覆盖
if ("scrollRestoration" in history) history.scrollRestoration = "manual";

// 会话过期全局兑底：认证接口返回 401 → 跳登录页（保留回跳地址）。
// 公示页（/public/*）凭公开 token 访问，过期由页面自身事件处理，不跳登录。
// 拦截器可能先于/后于共享 http.ts 的错误拦截器执行，同时兼容 AxiosError 与 ApiError 两种形态。
http.interceptors.response.use(undefined, (err: unknown) => {
  const e = err as { status?: number; response?: { status?: number } };
  const status = err instanceof ApiError ? err.status : e?.response?.status;
  if (status === 401) {
    const cur = router.currentRoute.value;
    // 启动阶段 user/info 返回 401 时路由可能尚未解析（currentRoute 仍是 "/"），
    // 若浏览器地址栏本身是公示页 /public/*，不能跳登录（访客本就未登录）。
    const onPublicPage = cur.path.startsWith("/public") || window.location.pathname.startsWith("/public");
    if (cur.path !== "/login" && !onPublicPage) {
      // 明确的 401（会话失效）才清本地身份缓存；弱网/离线不会走到这里
      try {
        useAuthStore().clear();
      } catch {
        /* pinia 尚未就绪 */
      }
      router.replace({ path: "/login", query: { redirect: cur.fullPath } });
    }
  }
  throw err; // 继续抛出，由页面各自 toast 提示
});

const app = createApp(App);

// 全局兜底：单个组件异常不再白屏；开发时保留控制台堆栈，生产只给用户一条可恢复提示
app.config.errorHandler = (err, _instance, info) => {
  console.error("[app error]", info, err);
  showToast({ message: "页面出现异常，请重试", duration: 2500 });
};

window.addEventListener("unhandledrejection", (e) => {
  const reason = e.reason as { name?: string; message?: string } | undefined;
  if (reason?.name === "AbortError") return;
  console.error("[unhandled rejection]", e.reason);
});

app.use(createPinia());
app.use(router);
app.use(Vant);
// PWA 安装事件要尽早监听（beforeinstallprompt 可能早于「我的」页挂载）
initInstallPrompt();
app.mount("#app");

// 启动屏退场：等首个路由（含登录态/组织上下文）就绪后再淡出，避免“splash 已消失但路由还在 await auth”的白屏。
// 弱网/接口异常最多等 8s；启动失败重试入口在 index.html 内联（10s）。
const splash = document.getElementById("boot-splash");
function hideSplash() {
  if (!splash) return;
  splash.classList.add("splash-out");
  setTimeout(() => splash.remove(), 450);
}
Promise.race([router.isReady().catch(() => {}), new Promise<void>((resolve) => setTimeout(resolve, 8000))]).then(() => {
  setTimeout(hideSplash, 120);
});

// PWA：发现新版本时提示；点击后让 waiting SW 接管，新 controller 生效时统一整页刷新（见 register.ts）
registerSW((reg) =>
  showToast({
    message: "发现新版本，点击刷新",
    duration: 0,
    closeOnClick: true,
    onClose: () => {
      // 升级动画：0~8s 阻断式转圈；弱网 8s 后自动解除阻断转顶部横幅；180s 硬上限释放用户，
      // 绝不一直卡住（见 upgradeOverlay.ts）。接管完成由 register.ts 的 controllerchange 统一刷新
      showUpgradeOverlay(() =>
        showToast({ message: "本次更新未完成，稍后将自动重试", duration: 2500 })
      );
      sessionStorage.setItem("sw:updated", "1"); // 刷新后展示完成回执
      reg.waiting?.postMessage("SKIP_WAITING");
    },
  })
);

// 刷新回来后的完成回执（sessionStorage 同标签页内跨 reload 保留；router.onError 的容错重载不带此标记，不弹）
if (sessionStorage.getItem("sw:updated")) {
  sessionStorage.removeItem("sw:updated");
  showToast({ message: "已更新到最新版本", duration: 2000 });
}
