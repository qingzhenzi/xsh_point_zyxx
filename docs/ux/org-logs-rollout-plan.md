# 组织积分流水改动：上线方案与发布清单

> 适用版本：本轮“分页自动加载 + 天分组默认展开 + 日期口径 + 原地操作”改动。
> 当前状态：改动在本地 `main` 工作区，**未提交、未部署**；线上 `https://sc-edu.qestudio.org/org-logs`
> 仍是旧 bundle（5 个下拉 + 手动「加载更多」）。本文只给发布路径与检查项，不包含生产凭据。
>
> 本方案由 3 个子代理分别做上线路径、分页后续、发布风险分析后整合；代码改动另见
> [org-logs-review.md](./org-logs-review.md)。

## 0. 先确认三件事

1. **线上实际部署形态**：是仓库 `docker-compose.yml` + APISIX，还是宿主机 nginx 直接托管 dist？
   ```bash
   dig +short sc-edu.qestudio.org
   curl -sI https://sc-edu.qestudio.org/ | grep -iE 'server|x-cache|via|cf-ray'
   curl -s https://sc-edu.qestudio.org/ | grep -o 'assets/index-[^"]*\.js'
   # 有服务器权限时最准：
   docker ps --format '{{.Names}} {{.Image}}'
   docker compose config | head -40
   ```
   - `Server: APISIX/...` → 与仓库 compose 一致；
   - 只有 `nginx/openresty` → 另有反代/静态托管，路径 A 不适用，走路径 C 或按实际配置；
   - 有 `cf-ray`/`x-cache` → 前面还有 CDN，发布后要清 `sw.js`/`index.html` 缓存。
2. **镜像名是否已对齐**：本仓库已修 `docker-compose.yml`：
   `ghcr.io/${GHCR_OWNER:-local/xshpoint}-mobile`。
   部署机 `.env` 设 `GHCR_OWNER=<owner>/<repo>`（小写，如 `qingzhenzi/xsh_point_zyxx`），
   与 CI 推送的 `ghcr.io/<owner>/<repo>-mobile` 一致。**未更新过 .env 的部署机要先改**，否则 `pull` 找不到镜像。
3. **前后端必须成对发布**：新移动端会发送 `dateField/tz/order/templateId/direction` 等参数；
   旧后端会静默忽略，导致“业务日筛选”退化、导出与页面条数不一致。**先后端、后移动端；回滚逆序。**

## 1. 发布前：提交与构建

```bash
cd /home/qingzhenzi/Proxy/xsh_point_zyxx
# 建议拆两个提交，回滚更干净：
git add frontend-mobile frontend backend/src backend/prisma docs/ux
git commit -m "feat(mobile): org-logs 分页自动加载 + 天分组全展开 + 日期口径"
git add backend/prisma/migrations/20261201000000_point_log_created_at_indexes
git commit -m "chore(db): PointLog createdAt 索引迁移"

git push origin main
```

- 等 GitHub Actions `build` 绿；记录本次 `sha-xxxxxxx` 镜像 tag。
- 发布前本地再跑：`frontend-mobile build/typecheck`、`frontend build`、`backend tsc && npm test`。
- **不要提交**：`dist/`、`.next/`、`.env`、`prisma/data-dump.json`、上传附件、真实 PII 截图。

## 2. 上线路径（三选一）

### A. 服务器拉 GHCR 镜像（推荐）

```bash
# 部署机 .env（示例）
GHCR_OWNER=qingzhenzi/xsh_point_zyxx   # 小写 owner/repo
IMAGE_TAG=latest                       # 回滚改成 sha-xxxx 或旧版本号
# MOBILE_BASE=/                         # 根路径部署（APISIX 兜底 /* → mobile）

docker login ghcr.io -u <github用户> -p <PAT，勾 read:packages>
docker compose pull backend frontend-mobile
docker compose up -d backend frontend-mobile
```

- 先上 `backend`，等 `/api/system/cfg` 正常，再上 `frontend-mobile`；不要同时 `up` 全部服务。
- 若线上仍用旧 `.env`（`GHCR_OWNER` 不是 `owner/repo`），先改 `.env` 或按旧方式重新 tag 镜像。
- APISIX 路由不需要改：`/api/* → backend`、`/* → frontend-mobile`；只换了 bundle。

### B. 服务器本地构建（拉不了 GHCR）

```bash
git pull
docker compose build --no-cache backend frontend-mobile
docker compose up -d backend frontend-mobile
```

- 回滚：`git checkout <旧 sha>` 后重建，或保留旧镜像 tag。
- 构建耗时较长，建议低峰。

### C. 直接替换 dist（仅应急）

仅当线上是 nginx 直接托管静态目录时：

```bash
cd frontend-mobile
npm ci && MOBILE_BASE=/ npm run build
rsync -a --delete dist/ <静态目录>/
```

- `index.html`/`sw.js` 必须 `no-cache`；`assets/*` 可 immutable。
- 容器化部署不要用这条（下次 `up -d` 会还原），只作为临时回滚/救急。

## 3. 数据库索引（后端发布前）

仓库已补 migration：`backend/prisma/migrations/20261201000000_point_log_created_at_indexes/migration.sql`。
生产后端起容器仍执行 `prisma db push`；推荐**先并发建索引**，避免启动时非并发建索引阻塞写入：

```bash
docker compose exec -T postgres psql -U app -d app -v ON_ERROR_STOP=1 <<'SQL'
SET lock_timeout = '5s';
CREATE INDEX CONCURRENTLY IF NOT EXISTS point_log_org_id_created_at_id_idx
  ON point_log (org_id, created_at, id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS point_log_org_member_id_created_at_id_idx
  ON point_log (org_member_id, created_at, id);
SQL

docker compose exec -T postgres psql -U app -d app -c \
  "select indexrelid::regclass as idx, indisvalid from pg_index where indrelid='point_log'::regclass order by 1;"
```

- `db push` 看到同名索引会视为已存在；不用改 CMD 为 `migrate deploy`。
- 若生产已经用 `migrate deploy`：先把基线 `20260101000000_init` 标记为已应用，再 deploy；
  本迁移是 `IF NOT EXISTS`，预建后 no-op。
- 回滚：索引是纯加性；旧镜像不依赖索引。确需删：`DROP INDEX CONCURRENTLY IF EXISTS ...`。
- 发布前抽查 `log_date` 历史时区：
  ```sql
  select count(*) from point_log where log_date is not null and log_date::time <> '00:00:00';
  ```
  非 0 说明历史写入时区不一致，业务日筛选可能跨日，先确认再发。

## 4. PWA / Service Worker / 图标

本轮同时修了 PWA 完整性（详见 [pwa-completeness.md](./pwa-completeness.md)）：PNG 192/512/maskable、iOS 180 图标、manifest MIME、`/icons/*` 404、SW 预缓存 assets、安装入口、iOS 启动图。

- **不需要手改版本号**：`swVersion` 注入 `__SW_VERSION__` / `__SW_BASE__` / 全部 assets；
  `register.ts` 还会用 `?v=buildId` 注册 SW，绕过 Cloudflare 对 `/sw.js` 的 4h 缓存。
- 已开页面会提示「发现新版本，点击刷新」；用户点一次或重开 App 才会接管。
- **图标 URL 已加 `-v2`**（`/icons/icon-192-v2.png` 等），绕过旧 `/icons/icon-192.png` 被 SPA 回退成 HTML 的缓存。
- **Cloudflare 必须 purge**（否则新 manifest/SW/图标最多 4h 不可见）：
  ```bash
  # 至少 purge 这些 URL（或 Purge Everything）
  /sw.js
  /manifest.webmanifest
  /manifest.webmanifest?v=2
  /index.html
  /icons/*
  /splash/*
  ```
  建议加 Cache Rule：`/sw.js`、`/manifest.webmanifest`、`/index.html` 绕过缓存。
- 发布后验证：
  ```bash
  curl -sI 'https://sc-edu.qestudio.org/manifest.webmanifest?v=2' | grep -i content-type   # application/manifest+json
  curl -sI 'https://sc-edu.qestudio.org/icons/icon-192-v2.png' | grep -iE 'HTTP|content-type' # 200 image/png
  curl -sI 'https://sc-edu.qestudio.org/icons/icon-192.png' | grep -iE 'HTTP'                # 404，不是 200 HTML
  curl -s 'https://sc-edu.qestudio.org/sw.js' | grep -o 'const VERSION = "[^"]*"'
  curl -sI 'https://sc-edu.qestudio.org/sw.js' | grep -i cache-control                     # no-store
  curl -s 'https://sc-edu.qestudio.org/' | grep -o 'assets/index-[^"]*\.js'
  ```
  `index-*.js` hash 应变化；手机 DevTools → Application → Manifest 应无 errors、Installability 可安装；
  **iOS/Android 主屏上的旧图标需卸载重装才会刷新**。

## 5. 发布后验证（按顺序）

1. **后端**：`curl -s https://sc-edu.qestudio.org/api/system/cfg` 返回 JSON；
   登录后请求 `/api/org/manage/point/log?orgId=...&page=1&pageSize=2.5` 应取整为 2，不再 500。
2. **静态资源**：`/` 200、`/sw.js` 200 + no-cache、新 hash。
3. **真机 `/org-logs`**：
   - 新版：顶部只有「成员 + 筛选」；有筛选 chip；摘要「共 N 条 · 已显示 50 / 收起全部」；
   - 滚到底不出现「加载更多」，自动补页；
   - 天分组默认全部展开；
   - 旧版特征：5 个下拉 +「加载更多」+ 20/页 → 说明还是旧 bundle。
4. **接口矩阵**：`dateField=logDate/createdAt` × `tz` × `direction` × `type`，确认 `total`/list/导出条数一致；CSV 与页面筛选一致。
5. **权限**：只读账号无批量/导出/重算入口，直连接口 403；owner 全通过。
6. **写操作**：归档/恢复/修正/批量归档，确认列表原地更新、滚动不跳、天汇总变化。
7. **离线/PWA**：断网重开能显示缓存 shell；恢复网络后 SW 更新提示正常。
8. **观察 10 分钟**：500 率、流水写入、PG 锁等待、索引 `indisvalid`。

## 6. 回滚

```bash
# 代码/镜像：三端保持同一个 tag 回滚，不要只回一端
IMAGE_TAG=<旧 sha 或旧版本号> docker compose up -d backend frontend-mobile
```

- 不要把新移动端配旧后端：旧后端不认 `dateField/tz`，会出现“业务日筛选失效/导出不一致”。
  回滚顺序：先回移动端（或同时回两端）→ 后端。
- DB 索引纯加性，旧镜像可正常运行；需要时再 `DROP INDEX CONCURRENTLY`。
- SW 回退会再触发一次“发现新版本”提示，属预期。

## 7. 下一迭代（本次不必做）

按子代理评审，**先上线，再迭代**：

1. **虚拟列表 / 天级懒渲染**（500~750 行以上）：目前天分组收起仍保留 DOM；500 行后 iOS 可能掉帧。
2. **cursor/keyset 分页**（≥10 页或写入频繁）：免 `refreshInPlace` 重放 N 页，避免 offset 漂移。
3. **批量跨页选择**：目前批量模式暂停自动加载、退出会清空勾选；可做“保留勾选/全选筛选结果”接口。
4. **错误退避重试**：`error` 目前永久阻断自动加载，可加一次指数退避。
5. **加载预算/骨架占位**：`rootMargin` 随列表长度收缩，续页 2~3 行骨架。

## 8. 当前环境能/不能做什么

- 能：提交、构建、跑测试、产出发布包/命令、更新文档。
- 不能：直接 SSH/部署 `sc-edu.qestudio.org`（本环境访问该域名超时，也没有服务器凭据）。
- 因此下一步需要：你确认部署形态（compose/APISIX 还是静态 nginx）并提供服务器执行通道，或自行按上面清单执行。
