# PWA 完整性审计与修复（移动端）

> 范围：`frontend-mobile` 的 manifest、图标、Service Worker、iOS/Android 独立窗口体验、nginx/Cloudflare 资源链路。
> 方法：4 个子代理分别审计 manifest/图标、SW 离线更新、iOS/Android 体验、部署侧 MIME/路径；
> 根代理用 Chromium CDP `Page.getAppManifest` / `Page.getInstallabilityErrors`、真实 nginx 容器、离线重载做验证。
>
> 结论：**“图标加载不出来”不是单一图片问题，而是 4 个问题叠加**：
> ① 没有 PNG 图标（只有 SVG）；② iOS `apple-touch-icon` 指向 SVG（Safari 不认）；
> ③ nginx 把 `.webmanifest` 返回成 `application/octet-stream`；④ `/icons/*` 缺失时被 SPA 回退成 200 HTML，
> 浏览器把 HTML 当图片解码失败；另有 Cloudflare 把 `sw.js` 缓存 4 小时，发版后新 SW 迟迟不生效。

![PWA 图标](images/pwa-icon.png)

## 1. 线上实测证据

| 请求 | 修复前 | 修复后（本地 nginx 验证） |
|---|---|---|
| `/manifest.webmanifest` | `200 application/octet-stream` | `200 application/manifest+json` + `no-cache` |
| `/icons/icon-192.png` | 文件不存在 → `200 text/html`（SPA 回退） | 改用版本化 `/icons/icon-192-v2.png` → `200 image/png`，缺文件 404 |
| `/sw.js` | `max-age=14400`（Cloudflare 边缘缓存） | nginx `Cache-Control: no-store` + 注册 URL 带 `?v=buildId` |
| iOS `apple-touch-icon` | `/icons/icon.svg`（Safari 忽略） | `/icons/apple-touch-icon-v2.png` 180×180 PNG |
| 安装能力 | 只有 SVG，Chrome Android 安装图标不稳定 | 192/512 + maskable 192/512 PNG，CDP installabilityErrors = [] |

> 线上还有 Cloudflare：`cf-cache-status: HIT/REVALIDATED`，manifest/SW 均被缓存。**部署后必须 purge**，
> 否则新 nginx 配置和新 bundle 可能 4 小时内不可见。

## 2. 已修复

### 2.1 图标矩阵

| 文件 | 尺寸 | purpose | 用途 |
|---|---|---|---|
| `icons/icon-192-v2.png` | 192×192 | any | Chrome/Android 安装 |
| `icons/icon-512-v2.png` | 512×512 | any | 安装/启动图 |
| `icons/icon-maskable-192-v2.png` | 192×192 | maskable | Android 自适应图标 |
| `icons/icon-maskable-512-v2.png` | 512×512 | maskable | Android 自适应图标/启动 |
| `icons/apple-touch-icon-v2.png` | 180×180 | — | iOS 主屏图标（不透明、不预圆角） |
| `apple-touch-icon.png`（根） | 180×180 | — | iOS 兜底路径 |
| `icons/favicon-32.png` / `-16.png` | 32/16 | — | 浏览器标签页 |
| `icons/icon.svg` | any | any | 现代浏览器 favicon 兜底 |

- 文件名带 `-v2`：线上旧 `/icons/icon-192.png` 曾被 SPA 回退成 HTML 并可能被 CF/浏览器缓存，
  换 URL 避免“新文件还没生效、旧 HTML 还在缓存”的坑。
- any 图标是**满幅蓝底**（避免桌面启动器把透明圆角放到白底上）；maskable 图形落在安全区内。

### 2.2 manifest

- `id: "./"`、`start_url: "./"`、`scope: "./"`：根路径与 `/m/` 子路径都解析到应用目录，避免重装。
- `icons` 改为 PNG 192/512 + maskable 192/512，SVG 仅作兜底。
- 补 `lang/dir/categories/prefer_related_applications`。
- 没有加 `screenshots/shortcuts`（非安装必需，避免放与真实页面不一致的截图）。

### 2.3 index.html

- manifest / favicon / apple-touch-icon / 启动图全部改成 `%BASE_URL%` 前缀：
  - 根部署 → `/...`；`MOBILE_BASE=/m/` → `/m/...`。
- `apple-touch-icon` 改 180×180 PNG，`sizes="180x180"`。
- 新增 5 张 iOS `apple-touch-startup-image`（1170×2532、1284×2778、1125×2436、828×1792、750×1334），
  减少 standalone 冷启动“系统白屏 → 品牌 splash”的二次闪烁。
- manifest 链接带 `?v=2`，绕过旧的 octet-stream/manifest 缓存；图标用 `-v2` 文件名。
- 启动失败重试从 30s 缩短到 10s。

### 2.4 Service Worker

- **SHELL 增加全部 PNG 图标、apple-touch、favicon**；用 `Promise.allSettled` 代替 `cache.addAll`，
  单个图标未来漏文件不会让整个 SW install 失败（旧逻辑一漏就无 SW/无离线）。
- **构建期注入 dist/assets 全部 JS/CSS**（`vite.config.ts` 的 `swVersion` 插件把 109 个 chunk 注入 `SHELL`）：
  首次安装后离线打开深链/懒加载路由不再白屏。
- **导航 network-first 加 4s 超时 + 200 text/html 校验**：弱网/网关错误页不再长时间空白，也不会污染离线 shell。
- **登出/401 清 API 缓存**：`mrt-*` 缓存键只有 URL，不带用户维度；`auth.clear` 通过
  `postMessage({type:"CLEAR_API_CACHE"})` 清掉，避免换账号读到上一个人的数据。
- **注册 URL 带 `?v=buildId`**：每次发版换 URL，绕过 Cloudflare 对 `sw.js` 的 4 小时边缘缓存；
  仍保留 `updateViaCache:"none"`。
- 版本号继续由构建时间戳替换，`activate` 清旧 `mshell-*`/`mrt-*`。

### 2.5 nginx / 资源链路

- `location = /manifest.webmanifest`（兼容 `/m/`）显式 `default_type application/manifest+json` + `no-cache` + `try_files =404`。
- `location ^~ /icons/`、`/splash/`：`try_files $uri =404`，**缺失图标直接 404，绝不回退成 HTML**；`expires 30d`。
- `sw.js`：`Cache-Control: no-store`；`index.html`：`no-cache`。
- `apple-touch-icon.png` 根路径显式 404/缓存规则。
- 已用真实 `nginx:alpine` + 当前 dist 验证：manifest MIME、图标 PNG、缺文件 404、SW no-store、splash PNG。

### 2.6 安装入口与启动体验

- 新增 `src/pwa/install.ts`：
  - Android/Chrome 捕获 `beforeinstallprompt`，用户点「添加到主屏幕」再 `prompt()`，不自动弹；
  - iOS 弹「分享 → 添加到主屏幕」图文步骤；
  - 已 standalone 显示「已在主屏运行」。
- 「我的」页原「添加到主屏幕」从一句 toast 改成真实安装入口。
- `main.ts` 启动屏不再 `mount` 后立即消失，而是等 `router.isReady()`（含登录态/组织上下文）再淡出，
  最多 8s；避免“splash 没了但路由还在 await auth”的白屏。

## 3. 验证结果

| 检查 | 结果 |
|---|---|
| CDP `Page.getAppManifest` | `manifest errors: []` |
| CDP `Page.getInstallabilityErrors` | `[]`（persistent profile，非 incognito） |
| 图标资源 | 192/512/maskable 192/512/180 均 `200 image/png`，尺寸正确 |
| iOS 启动图 | 5 张 `200 image/png`，尺寸正确 |
| SW 安装 | `mshell-*` 119 个条目（含 109 个 assets）+ `mrt-*` |
| 离线重载 | 断网刷新 `/login` 仍渲染登录页（app 5076 字符），SW 控制中 |
| nginx | manifest `application/manifest+json`；缺图标 404；sw `no-store` |
| 安装入口 | 桌面无安装事件时给出浏览器菜单提示；iOS 走图文引导 |
| 构建 | `frontend-mobile build/typecheck`、`frontend build` 通过 |

## 4. 上线必须做（代码之外）

1. **部署新前端镜像**（nginx 模板 + dist + SW）；只更新 `dist` 不改 nginx，manifest MIME/图标 404 仍会复现。
2. **Cloudflare 清缓存**：至少 purge
   `/sw.js`、`/manifest.webmanifest`、`/manifest.webmanifest?v=2`、`/index.html`、`/icons/*`、`/splash/*`；
   建议加 Cache Rule：`/sw.js`、`/manifest.webmanifest`、`/index.html` 绕过缓存。
3. **卸载重装 PWA**：iOS 主屏图标缓存很顽固；不删除旧图标，可能仍显示 SVG/灰块。
4. 真机验证：
   - Android Chrome：菜单「安装应用」图标为蓝色方块 + 白色加号；
   - iOS Safari：分享 → 添加到主屏幕，图标为 180 PNG；冷启动先看到灰底蓝图标启动图；
   - 断网重开：至少已访问过的页面/登录页可打开。
5. 如果线上仍是旧 nginx（没有 `/icons/` 404 规则），新 manifest 会被旧 SPA 回退逻辑继续返回 HTML；
   **必须随本次一起发布 nginx.conf**。

## 5. 仍未做 / 后续

- `screenshots` 与 `shortcuts`：非安装必需；补真实截图后再加，避免“富安装卡片”展示假图。
- iOS 真机自动化：本项目无 iOS 设备农场，需人工验证主屏图标/启动图。
- SW 更新提示的 toast 去重、`pageshow`/bfcache 检查可再打磨（不影响安装/离线主链路）。
- Cloudflare 是否遵守 `no-store` 取决于账户缓存规则；以 purge + bypass 规则为准。
