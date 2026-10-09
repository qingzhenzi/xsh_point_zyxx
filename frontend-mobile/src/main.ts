import { createApp } from "vue";
import { createPinia } from "pinia";
import Vant from "vant";
import "altcha"; // 注册 <altcha-widget> Web Component（与桌面端一致）
import App from "@app/App.vue";
import router from "@app/router";
import { registerSW } from "@app/pwa/register";
import { showUpgradeOverlay } from "@app/pwa/upgradeOverlay";
import { showToast } from "vant";
import { http, ApiError } from "@/api/http";
import "@app/styles/global.css";
import "vant/lib/index.css";

// 会话过期全局兑底：认证接口返回 401 → 跳登录页（保留回跳地址）。
// 公示页（/public/*）凭公开 token 访问，过期由页面自身事件处理，不跳登录。
// 拦截器可能先于/后于共享 http.ts 的错误拦截器执行，同时兼容 AxiosError 与 ApiError 两种形态。
http.interceptors.response.use(undefined, (err) => {
  const status = err instanceof ApiError ? err.status : err?.response?.status;
  if (status === 401) {
    const cur = router.currentRoute.value;
    if (cur.path !== "/login" && !cur.path.startsWith("/public")) {
      router.replace({ path: "/login", query: { redirect: cur.fullPath } });
    }
  }
  throw err; // 继续抛出，由页面各自 toast 提示
});

const app = createApp(App);
app.use(createPinia());
app.use(router);
app.use(Vant);
app.mount("#app");

// 启动屏退场：淡出后移除（样式与 30s 启动失败重试兑底在 index.html 内联）
const splash = document.getElementById("boot-splash");
if (splash) {
  splash.classList.add("splash-out");
  setTimeout(() => splash.remove(), 450);
}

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
