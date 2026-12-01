/**
 * 手写 Service Worker（rolldown-vite 8 下不用 vite-plugin-pwa，保持可控）。
 * 策略：
 *  - app shell（index.html）：install 预缓存；导航请求 network-first，失败回落缓存（离线可开）
 *  - /api/** GET：network-first（8s 超时），成功回写缓存（附 x-sw-cached-at 时间戳）；
 *    失败时仅在「离线」或「缓存 ≤60s」时回退旧数据，在线且无新鲜缓存则报错（宁可让页面提示重试，也不无声给出几天前的旧数据）
 *  - 其余同源静态资源：stale-while-revalidate
 *  - activate：清理旧版本缓存；clients.claim 接管页面
 *  - 更新节奏：install 后进入 waiting（不自动生效），页面上「发现新版本」提示被用户
 *    点击后 postMessage SKIP_WAITING 才接管。不能 install 里自动 skipWaiting：那会在
 *    旧页面还在运行时就删掉旧缓存，旧页面懒加载未访问过的路由 chunk 会拿到
 *    SPA 回落的 HTML → 动态导入失败 →「部分页面坏了要手动刷新」
 * 版本号由构建插件替换（vite.config.ts swVersion），sw.js 字节变化即触发更新。
 */
const VERSION = "__SW_VERSION__";
const SHELL_CACHE = `mshell-${VERSION}`;
const RUNTIME_CACHE = `mrt-${VERSION}`;
const SW_BASE = "__SW_BASE__"; // 构建时由 swVersion 插件注入（"/" 或 "/m/"）；/api/ 是源站根路径，保持绝对
/** 构建时注入 dist/assets 下全部 js/css：首次安装后离线/深链也能加载懒加载 chunk */
const BUILD_ASSETS = /* __SW_ASSETS__ */ [];
const SHELL = [
  SW_BASE,
  `${SW_BASE}index.html`,
  `${SW_BASE}manifest.webmanifest`,
  `${SW_BASE}icons/icon.svg`,
  `${SW_BASE}icons/icon-192-v2.png`,
  `${SW_BASE}icons/icon-512-v2.png`,
  `${SW_BASE}icons/icon-maskable-192-v2.png`,
  `${SW_BASE}icons/icon-maskable-512-v2.png`,
  `${SW_BASE}icons/apple-touch-icon-v2.png`,
  `${SW_BASE}icons/favicon-32.png`,
  ...BUILD_ASSETS.map((p) => `${SW_BASE}${p}`),
];
const API_NETWORK_TIMEOUT = 8000;
/** 导航 network-first 超时：弱网/断网不能等 TCP 超时，否则首屏长时间空白 */
const NAV_NETWORK_TIMEOUT = 4000;
/** 在线状态下 API 回退缓存的保鲜期：超过则视为过期，直接报错让用户重试 */
const API_CACHE_FRESH_MS = 60_000;

self.addEventListener("install", (event) => {
  // 预缓存后不自动接管：等用户在页面上确认更新（见文件头「更新节奏」）。
  // 用 allSettled 而不是 addAll：个别图标未来改名/漏文件时，不能让整个 SW 安装失败（否则离线/更新一起坏）。
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => Promise.allSettled(SHELL.map((u) => cache.add(u))))
  );
});

// 用户点击「发现新版本」提示 → 页面 postMessage SKIP_WAITING → 立即接管并激活
self.addEventListener("message", (event) => {
  if (event.data === "SKIP_WAITING") self.skipWaiting();
  // 登出/401 时清掉 API 缓存：缓存键只有 URL，不带用户维度，避免换账号读到上一个人的数据
  if (event.data && event.data.type === "CLEAR_API_CACHE") {
    event.waitUntil(
      caches.keys().then((keys) =>
        Promise.all(keys.filter((k) => k.startsWith("mrt-")).map((k) => caches.delete(k)))
      )
    );
  }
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

  // 导航：network-first（4s 超时）→ 只接受 200 text/html → 否则回落 shell
  if (req.mode === "navigate") {
    event.respondWith(
      (async () => {
        try {
          const res = await withTimeout(fetch(req), NAV_NETWORK_TIMEOUT);
          const type = res.headers.get("content-type") || "";
          // 5xx/维护页/网关错误页不能当页面返回，也不能覆盖离线 shell
          if (res.ok && type.includes("text/html")) {
            const copy = res.clone();
            caches.open(SHELL_CACHE).then((c) => c.put(`${SW_BASE}index.html`, copy)).catch(() => {});
            return res;
          }
        } catch {
          /* 超时/断网：走缓存 */
        }
        const cached = await caches.match(`${SW_BASE}index.html`);
        return cached || Response.error();
      })()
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
          // nginx try_files 对不存在的旧 chunk 回落 200+HTML：不校验 content-type 会把
          // HTML 缓存到 JS 的 URL 下；且 HTML 是文档不该进静态资源缓存
          const isHtml = (res?.headers.get("content-type") || "").includes("text/html");
          if (res && res.ok && !isHtml) {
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
  // 剥离 HTTP 条件请求头：本 SW 自管新鲜度（network-first + 保鲜回退），不需要协商缓存。
  // 关键原因：Chromium 在 SW 内 fetch 收到 304 时不会自动合并 HTTP 缓存体（与页面网络栈行为不同），
  // 把 304 空响应透传给页面会让 request() 拿到空数据（如考勤页误显示「本组织未启用打卡」）。
  const headers = new Headers(req.headers);
  headers.delete("if-none-match");
  headers.delete("if-modified-since");
  const freshReq = new Request(req, { headers });
  // 超时后底层 fetch 继续完成并回写缓存：本次虽然失败，下次进来就是新数据
  const network = fetch(freshReq)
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
