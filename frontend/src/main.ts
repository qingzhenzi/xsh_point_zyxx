import { createApp } from "vue";
import { createPinia } from "pinia";
import ElementPlus from "element-plus";
import zhCn from "element-plus/es/locale/lang/zh-cn";
import "element-plus/dist/index.css";
import "altcha"; // 注册 <altcha-widget> Web Component

import App from "./App.vue";
import router from "./router";
import "./styles/index.css";
import { http, ApiError } from "@/api/http";
import { useAuthStore } from "@/stores/auth";

// 会话失效全局兜底：只有明确的 401 才视为退出登录并清本地身份缓存；
// 弱网/离线/超时的网络错误不跳登录（身份由 stores/auth 的本地缓存兜底）。
http.interceptors.response.use(undefined, (err: unknown) => {
  const status = err instanceof ApiError ? err.status : (err as { response?: { status?: number } } | null)?.response?.status;
  if (status === 401) {
    try {
      useAuthStore().clear();
    } catch {
      /* pinia 尚未就绪 */
    }
    const cur = router.currentRoute.value;
    if (cur.path !== "/login" && !cur.meta.public) {
      router.replace({ path: "/login", query: { redirect: cur.fullPath } });
    }
  }
  throw err;
});

const app = createApp(App);
app.use(createPinia());
app.use(router);
app.use(ElementPlus, { locale: zhCn });
app.mount("#app");
