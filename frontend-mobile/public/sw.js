/**
 * 手写 Service Worker（rolldown-vite 8 下不用 vite-plugin-pwa，保持可控）。
 * 策略：
 *  - app shell（index.html）：install 预缓存；导航请求 network-first，失败回落缓存（离线可开）
 *  - /api/** GET：network-first（4s 超时），成功回写缓存；失败回落最近缓存（离线只读）
 *  - 其余同源静态资源：stale-while-revalidate
 *  - activate：清理旧版本缓存；skipWaiting + clients.claim 立即生效
 * 版本号由构建插件替换（vite.config.ts swVersion），sw.js 字节变化即触发更新。
 */
const VERSION = "__SW_VERSION__";
const SHELL_CACHE = `mshell-${VERSION}`;
const RUNTIME_CACHE = `mrt-${VERSION}`;
const SW_BASE = "__SW_BASE__"; // 构建时由 swVersion 插件注入（"/" 或 "/m/"）；/api/ 是源站根路径，保持绝对
const SHELL = [SW_BASE, `${SW_BASE}index.html`, `${SW_BASE}manifest.webmanifest`, `${SW_BASE}icons/icon.svg`];
const API_NETWORK_TIMEOUT = 4000;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names.filter((n) => n.startsWith("mshell-") || n.startsWith("mrt-")).filter((n) => n !== SHELL_CACHE && n !== RUNTIME_CACHE).map((n) => caches.delete(n))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return; // 写操作永不缓存，离线直接报网络错误
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // 导航：network-first → 离线回落 shell
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(SHELL_CACHE).then((c) => c.put(`${SW_BASE}index.html`, copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match(`${SW_BASE}index.html`).then((r) => r || Response.error()))
    );
    return;
  }

  // API GET：network-first + 超时回落
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(
      (async () => {
        try {
          const res = await withTimeout(fetch(req), API_NETWORK_TIMEOUT);
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(RUNTIME_CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        } catch {
          const cached = await caches.match(req);
          return cached || Response.error();
        }
      })()
    );
    return;
  }

  // 静态资源：stale-while-revalidate
  event.respondWith(
    (async () => {
      const cached = await caches.match(req);
      const network = fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(RUNTIME_CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => undefined);
      return cached || (await network) || Response.error();
    })()
  );
});

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms)),
  ]);
}
