/** SW 注册 + 新版本提示（仅生产环境启用，避免干扰 dev 热更新） */
export function registerSW(onUpdate: () => void) {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", async () => {
    try {
      // BASE_URL：根路径部署 = "/sw.js"，/m/ 子路径部署 = "/m/sw.js"（scope 随目录）
      const reg = await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`);
      reg.addEventListener("updatefound", () => {
        const sw = reg.installing;
        sw?.addEventListener("statechange", () => {
          if (sw.state === "installed" && navigator.serviceWorker.controller) onUpdate();
        });
      });
    } catch {
      /* SW 注册失败不阻塞应用 */
    }
  });
}
