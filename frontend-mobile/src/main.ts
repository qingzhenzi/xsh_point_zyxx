import { createApp } from "vue";
import { createPinia } from "pinia";
import Vant from "vant";
import "altcha"; // 注册 <altcha-widget> Web Component（与桌面端一致）
import App from "@app/App.vue";
import router from "@app/router";
import { registerSW } from "@app/pwa/register";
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

// PWA：发现新版本时提示；点击后让 waiting SW 接管，新 controller 生效时统一整页刷新（见 register.ts）
registerSW((reg) =>
  showToast({
    message: "发现新版本，点击刷新",
    duration: 0,
    closeOnClick: true,
    onClose: () => reg.waiting?.postMessage("SKIP_WAITING"),
  })
);
