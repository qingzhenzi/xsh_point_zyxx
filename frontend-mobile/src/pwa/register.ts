/** SW 注册 + 新版本提示（仅生产环境启用，避免干扰 dev 热更新） */
export function registerSW(onUpdate: () => void) {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  window.addEventListener("load", async () => {
    try {
      const reg = await navigator.serviceWorker.register("/sw.js");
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
