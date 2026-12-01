import { defineConfig, type Plugin } from "vite";
import vue from "@vitejs/plugin-vue";
import fs from "node:fs";
import path from "node:path";

/**
 * 构建后处理 dist/sw.js：
 * - __SW_VERSION__：构建时间戳，sw.js 字节变化 → 浏览器发现更新 → 新 SW install/activate 并清旧缓存
 * - __SW_BASE__：部署基路径（/ 或 /m/）
 * - /* __SW_ASSETS__ *\/ []：把 dist/assets 下全部 js/css 注入 SHELL，保证首次安装后离线/深链
 *   也能拿到懒加载 chunk（否则只缓存 index.html，断网打开新路由会动态导入失败）
 */
function swVersion(base: string): Plugin {
  return {
    name: "sw-version",
    closeBundle() {
      const p = path.resolve(__dirname, "dist/sw.js");
      if (!fs.existsSync(p)) return;
      const assetsDir = path.resolve(__dirname, "dist/assets");
      const assets = fs.existsSync(assetsDir)
        ? fs
            .readdirSync(assetsDir)
            .filter((f) => /\.(js|css)$/.test(f))
            .sort()
            .map((f) => `assets/${f}`)
        : [];
      const sw = fs
        .readFileSync(p, "utf8")
        .replace("__SW_VERSION__", `v${Date.now().toString(36)}`)
        .replace("__SW_BASE__", base)
        .replace("/* __SW_ASSETS__ */ []", JSON.stringify(assets));
      fs.writeFileSync(p, sw);
    },
  };
}

// 部署基路径（先算出，供 base 与 swVersion 插件共用）：
// Docker 构建移动端时设 MOBILE_BASE=/m/（dev 不设 → "/"）；
// 归一化：兼容带/不带前导与尾随斜杠的写法（Git Bash 会把 "/m/" 改写成 "M://"，传 "m/" 可绕开）
const APP_BASE = (() => {
  const raw = process.env.MOBILE_BASE?.trim().replace(/^\/+|\/+$/g, "");
  return raw ? `/${raw}/` : "/";
})();

export default defineConfig({
  base: APP_BASE,
  // 构建 ID：SW 注册 URL 带 ?v=buildId，绕过 Cloudflare 对 sw.js 的 4h 边缘缓存，发版后可立即检查到新 SW
  define: { __BUILD_ID__: JSON.stringify(Date.now().toString(36)) },
  plugins: [
    vue({
      template: {
        compilerOptions: {
          // altcha 验证码是原生 Web Component：<altcha-widget> 不能交给 Vue 解析，
          // 否则会被识别为与自身同名的递归组件 → mount 无限递归 → 白屏栈溢出
          isCustomElement: (tag) => tag === "altcha-widget",
        },
      },
    }),
    swVersion(APP_BASE),
  ],
  resolve: {
    alias: {
      // 与桌面端共享同一份核心源码（api/stores/utils 及其内部 @/ 引用一并解析过去）
      "@": path.resolve(__dirname, "../frontend/src"),
      // 移动端自身代码用 @app
      "@app": path.resolve(__dirname, "src"),
    },
    // 共享源码里的裸包名（pinia/vue 等）必须强制单实例：
    // 否则按文件位置向上找 node_modules，共享层（../frontend/src）会解析到桌面端自己的
    // node_modules —— pinia 双实例，生产构建白屏（Cannot read properties of undefined (reading '_s')），
    // 而 dev 因 optimizeDeps 统一路径看不出来。
    dedupe: ["vue", "vue-router", "pinia", "vant", "axios"],
  },
  server: {
    port: 5174,
    // 监听 0.0.0.0：同一局域网内手机可通过 http://<电脑IP>:5174 访问
    host: true,
    // 允许通过绑定域名访问 dev server（否则 Vite 会拦截 Host 不在白名单的请求）
    allowedHosts: (process.env.ALLOWED_HOSTS ?? "edu.example.com").split(",").map((h) => h.trim()).filter(Boolean),
    // 后端地址可用 BACKEND 环境变量覆盖（如连生产：BACKEND=https://sc-edu.example.com），默认本地 :3000
    proxy: { "/api": { target: process.env.BACKEND || "http://localhost:3000", changeOrigin: true } },
  },
  // preview 同样需要 LAN 监听 + API 代理（手机真机验证生产构建）
  preview: {
    port: 4174,
    host: true,
    allowedHosts: (process.env.ALLOWED_HOSTS ?? "edu.example.com").split(",").map((h) => h.trim()).filter(Boolean),
    proxy: { "/api": { target: process.env.BACKEND || "http://localhost:3000", changeOrigin: true } },
  },
  build: { outDir: "dist" },
});
