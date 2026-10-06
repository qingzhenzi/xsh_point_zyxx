/**
 * 手写 Service Worker（rolldown-vite 8 下不用 vite-plugin-pwa，保持可控）。
 * 策略：
 *  - app shell（index.html）：install 预缓存；导航请求 network-first，失败回落缓存（离线可开）
 *  - /api/** GET：network-first（8s 超时），成功回写缓存（附 x-sw-cached-at 时间戳）；
 *    失败时仅在「离线」或「缓存 ≤60s」时回退旧数据，在线且无新鲜缓存则报错（宁可让页面提示重试，也不无声给出几天前的旧数据）
 *  - 其余同源静态资源：stale-while-revalidate
 *  - activate：清理旧版本缓存；skipWaiting + clients.claim 立即生效
 * 版本号由构建插件替换（vite.config.ts swVersion），sw.js 字节变化即触发更新。
 */
const VERSION = "__SW_VERSION__";
const SHELL_CACHE = `mshell-${VERSION}`;
const RUNTIME_CACHE = `mrt-${VERSION}`;
const SW_BASE = "__SW_BASE__"; // 构建时由 swVersion 插件注入（"/" 或 "/m/"）；/api/ 是源站根路径，保持绝对
const SHELL = [SW_BASE, `${SW_BASE}index.html`, `${SW_BASE}manifest.webmanifest`, `${SW_BASE}icons/icon.svg`];
const API_NETWORK_TIMEOUT = 8000;
/** 在线状态下 API 回退缓存的保鲜期：超过则视为过期，直接报错让用户重试 */
const API_CACHE_FRESH_MS = 60_000;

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

  // API GET：network-first + 保鲜回退（见文件头策略说明）
  if (url.pathname.startsWith("/api/")) {
    event.respondWith(apiFetch(req));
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

/** 写入运行时缓存：附 x-sw-cached-at 时间戳供回退时判断新鲜度；大文件（附件下载）不进缓存 */
async function cacheApiPut(req, res) {
  if (Number(res.headers.get("content-length") || 0) > 5 * 1024 * 1024) return;
  const buf = await res.clone().arrayBuffer();
  const headers = new Headers(res.headers);
  headers.set("x-sw-cached-at", String(Date.now()));
  await (await caches.open(RUNTIME_CACHE)).put(req, new Response(buf, { status: res.status, statusText: res.statusText, headers }));
}

async function apiFetch(req) {
  // 超时后底层 fetch 继续完成并回写缓存：本次虽然失败，下次进来就是新数据
  const network = fetch(req)
    .then((res) => {
      if (res && res.ok) cacheApiPut(req, res).catch(() => {});
      return res;
    })
    .catch(() => undefined);
  try {
    const res = await withTimeout(network, API_NETWORK_TIMEOUT);
    if (res) return res;
    throw new Error("no-response");
  } catch {
    const cached = await caches.match(req);
    if (!cached) return Response.error();
    const age = Date.now() - Number(cached.headers.get("x-sw-cached-at") || 0);
    if (navigator.onLine === false || age <= API_CACHE_FRESH_MS) return cached; // 离线只读 / 断网瞬间的保鲜回退
    return Response.error(); // 在线但网络异常：报错让页面提示重试，不给过期旧数据
  }
}
