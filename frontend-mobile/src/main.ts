import { createApp } from "vue";
import { createPinia } from "pinia";
import Vant from "vant";
import "altcha"; // 注册 <altcha-widget> Web Component（与桌面端一致）
import App from "@app/App.vue";
import router from "@app/router";
import { registerSW } from "@app/pwa/register";
import { showToast } from "vant";
import "@app/styles/global.css";
import "vant/lib/index.css";

const app = createApp(App);
app.use(createPinia());
app.use(router);
app.use(Vant);
app.mount("#app");

// PWA：发现新版本时提示刷新
registerSW(() =>
  showToast({
    message: "发现新版本，点击刷新",
    duration: 0,
    closeOnClick: true,
    onClose: () => location.reload(),
  })
);
