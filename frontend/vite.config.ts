import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  plugins: [
    vue({
      template: {
        compilerOptions: {
          isCustomElement: (tag) => tag === "altcha-widget",
        },
      },
    }),
  ],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      // 后端 API 转发，session cookie 同源生效
      "/api": {
        target: "http://localhost:3000",
        changeOrigin: true,
        // 代理时注入 X-Forwarded-For，模拟生产 nginx 链路（后端 extractIp 依赖此头取真实客户端 IP）
        xfwd: true,
      },
    },
  },
});
