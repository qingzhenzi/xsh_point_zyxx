/**
 * SW 注册 + 新版本提示（仅生产环境启用，避免干扰 dev 热更新）。
 *
 * 更新时序（与 public/sw.js 配套）：
 *  1. 注册时 / 回前台时 / 定时触发 update check → 发现新 sw.js → 新 SW install 后进入
 *     waiting（不自动接管）；页面弹「发现新版本」提示
 *  2. 用户点击提示 → postMessage SKIP_WAITING → 新 SW activate 并清旧缓存、claim 接管
 *  3. controllerchange → 整页 reload 一次，进入新版本
 *
 * 关键点：检测只发生在「页面加载 / 回前台 / 定时」——手机标签页常驻后台数天不发事件，
 * 若只在 load 时检查一次，发版后已打开的页面会一直跑旧代码（「部分页面还是旧的，
 * 要到那个页手动刷新」的根因），所以 visibilitychange + 定时兜底必不可少。
 */
export function registerSW(onUpdate: (reg: ServiceWorkerRegistration) => void) {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;

  // 首次访问（无 controller）时新 SW 激活 claim 也会触发 controllerchange，不能 reload
  const hadController = !!navigator.serviceWorker.controller;

  // 新 SW 接管（用户确认更新后）→ 整页刷新一次进入新版本；只刷一次防循环
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    location.reload();
  });

  window.addEventListener("load", async () => {
    try {
      // BASE_URL：根路径部署 = "/sw.js"，/m/ 子路径部署 = "/m/sw.js"（scope 随目录）。
      // ?v=buildId：每次发版换 URL，绕过 Cloudflare 对 /sw.js 的 4h 边缘缓存；
      // updateViaCache:"none"：update 检查再绕一层浏览器 HTTP 缓存。
      const buildId = typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "";
      const swUrl = `${import.meta.env.BASE_URL}sw.js${buildId ? `?v=${encodeURIComponent(buildId)}` : ""}`;
      const reg = await navigator.serviceWorker.register(swUrl, {
        updateViaCache: "none",
      });

      // 上次会话遗留的 waiting SW（用户此前没点提示）：进页面直接提示
      if (reg.waiting && navigator.serviceWorker.controller) onUpdate(reg);

      reg.addEventListener("updatefound", () => {
        const sw = reg.installing;
        sw?.addEventListener("statechange", () => {
          if (sw.state === "installed" && navigator.serviceWorker.controller) onUpdate(reg);
        });
      });

      // 回前台检查（节流 1min）+ 每小时兜底
      let lastCheck = Date.now();
      const check = () => {
        lastCheck = Date.now();
        reg.update().catch(() => {});
      };
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && Date.now() - lastCheck > 60_000) check();
      });
      setInterval(check, 3_600_000);
    } catch {
      /* SW 注册失败不阻塞应用 */
    }
  });
}
