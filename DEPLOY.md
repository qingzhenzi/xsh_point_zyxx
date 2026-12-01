# 部署指南

## 一、本地开发

```bash
# 后端（SQLite，端口 3000）
cd backend
npm install
cp .env.example .env
npx prisma db push && npx prisma generate
npm run db:seed
npm run dev

# 前端（Vite，端口 5173，/api 代理到 3000）
cd frontend
npm install
npm run dev
```

## 二、Docker 一键部署（生产，PostgreSQL）

根目录 `docker-compose.yml` 包含 3 个服务：`postgres` + `backend` + `frontend`。

```bash
docker compose up -d --build
```

- 前端镜像二选一或多选（各自独立，互不依赖）：
  - `frontend` 桌面端 → `http://localhost`（宿主 80）
  - `frontend-mobile` 移动端 → `http://localhost:8080`（宿主 8080）
- 后端：`http://localhost:3000`
- PostgreSQL：容器内 `postgres:5432`，数据持久化在 `pgdata` 卷；附件持久化在 `uploads` 卷

> 后端 Dockerfile 构建时会自动把 Prisma 的 `provider` 从 `sqlite` 换成 `postgresql`，
> 启动时自动 `prisma db push` 建表。
> 
> 也可改为拉取 CI 构建的 GHCR 镜像，见「二·补、CI/CD 上线流程」。

## 二·补、CI/CD 上线流程（GitHub Actions → GHCR）

`.github/workflows/build.yml`：push 到 `main` 或打 `v*` 标签时，自动构建三个镜像并发布到 GitHub Container Registry：

- `ghcr.io/<owner>/<repo>-backend:latest`（后端）
- `ghcr.io/<owner>/<repo>-web:latest`（桌面端，独立可部署）
- `ghcr.io/<owner>/<repo>-mobile:latest`（移动端，独立可部署）

tag 构建额外产出语义化版本（如 `1.2.3`）和 sha 标签。

### 首次接入

```bash
# ① 本地推到 GitHub（仓库可私有）
git remote add origin git@github.com:<owner>/<repo>.git
git push -u origin main          # 推送后 Actions 自动构建

# ② 服务器拉取镜像：GHCR 包默认私有，需一个有 read:packages 权限的 PAT 登录
docker login ghcr.io -u <github用户名> -p <PAT>
#   （或把仓库 Packages 可见性改为 Public，免登录）

# ③ 部署机 .env（与 docker-compose.yml 同目录）写入：
#    GHCR_OWNER=<owner>/<repo>     # 小写
#    IMAGE_TAG=latest

# ④ 拉取并启动（首次或更新均同；只部署其中一个前端就只 up 那个服务）
docker compose pull
docker compose up -d backend frontend      # 仅桌面端
docker compose up -d backend frontend-mobile  # 仅移动端（宿主 8080）
docker compose up -d                       # 全部（两个前端同跑，80 + 8080）
```

### 后端地址的两层配置

| 层 | 变量 | 时机 | 说明 |
|---|---|---|---|
| 反代目标 | `BACKEND_UPSTREAM` | **运行时**（.env） | nginx `/api/` 转发到哪；默认 `http://backend:3000`（compose 内部服务名）。改完 `docker compose up -d frontend` 即生效，无需重新构建 |
| API 基地址 | `VITE_API_BASE` | **构建时**（build-arg/.env） | 烙进前端 JS 的 axios baseURL；默认 `/api`（同源相对，走本容器反代，零跨域）。指向绝对地址（如 `https://api.xxx.cn`）即前端直连独立后端域名，**需后端开启 CORS**（当前未配置 CORS 中间件）|

### 服务端大模型（移动端 AI 助手）

移动端默认不保存 API Key，所有文字理解走后端 `POST /api/ai/plan`。部署机 `.env` 增加：

```env
AI_BASE_URL=https://api.deepseek.com/v1
AI_MODEL=deepseek-chat
AI_API_KEY=sk-...
# 可选
AI_TIMEOUT_MS=90000
AI_RATE_LIMIT_PER_MIN=20
```

改完执行 `docker compose up -d backend`。Key 只在后端容器环境变量里，不会打进前端 bundle，也不下发浏览器。未配置 `AI_API_KEY` 时接口返回 503，前端会明确提示。

### APISIX 统一入口（单域名方案，如 edu.example.com）

**当前采用：仅移动端暴露公网**（桌面端不部署、不暴露，需要时再上线）。用 APISIX 做边缘网关：

| 域名路径 | 上游 | 说明 |
|---|---|---|
| `/api/*` | `backend:3000` | API 直达后端，无需改写 |
| `/*`（兜底） | `frontend-mobile:80` | 移动端按根路径构建（MOBILE_BASE 默认 `/`，无需重建） |

部署：`docker compose up -d backend frontend-mobile`（**不起 frontend**；其定义保留且仅回环调试口，不暴露公网）。

Admin API 配置示例（`$KEY` 为 Admin API key，`9180` 为 Admin 端口；APISIX 与 compose 同 docker 网络用服务名，装在宿主机则换成 `127.0.0.1:8082:3000`）：

```bash
curl -H "X-API-KEY: $KEY" -X PUT http://127.0.0.1:9180/apisix/admin/upstreams/backend -d '{"type":"roundrobin","nodes":{"backend:3000":1}}'
curl -H "X-API-KEY: $KEY" -X PUT http://127.0.0.1:9180/apisix/admin/upstreams/mobile -d '{"type":"roundrobin","nodes":{"frontend-mobile:80":1}}'

curl -H "X-API-KEY: $KEY" -X PUT http://127.0.0.1:9180/apisix/admin/routes/api -d '{"uri":"/api/*","upstream_id":"backend","plugins":{"client-control":{"max_body_size":8388608}}}'
curl -H "X-API-KEY: $KEY" -X PUT http://127.0.0.1:9180/apisix/admin/routes/web -d '{"uri":"/*","upstream_id":"mobile"}'
```

> 网关层 `client-control` 把请求体限制在 8MB；如果调大附件上限（系统设置 `upload_max_size_mb`），这里和 nginx 的 `client_max_body_size` 要同步放宽。

后续若要加桌面端（可选）：`.env` 设 `MOBILE_BASE=/m/` 重建移动端镜像，`/m/*` 路由（剥前缀 → frontend-mobile）+ `/*` 改指 frontend，两行 Admin API 即可，详见下方扩展说明。

### 扩展：以后同时暴露两个端

若将来两个端都要公网，同域子路径方案：

Admin API 配置示例（`$KEY` 为 Admin API key，`9180` 为 Admin 端口）：

```bash
# 上游（APISIX 在同一 docker 网络内用服务名；装在宿主机则换 127.0.0.1:端口）
curl -H "X-API-KEY: $KEY" -X PUT http://127.0.0.1:9180/apisix/admin/upstreams/web -d '{"type":"roundrobin","nodes":{"frontend:80":1}}'
# /m/ 路由（剥前缀）+ /m 跳转
curl -H "X-API-KEY: $KEY" -X PUT http://127.0.0.1:9180/apisix/admin/routes/m -d '{"uri":"/m/*","upstream_id":"mobile","plugins":{"proxy-rewrite":{"regex_uri":["^/m/(.*)$","/$1"]}}}'
curl -H "X-API-KEY: $KEY" -X PUT http://127.0.0.1:9180/apisix/admin/routes/mroot -d '{"uri":"/m","plugins":{"redirect":{"uri":"/m/","ret":301}}}'
# 桌面端接手兑底（原 web 路由改指 frontend）
curl -H "X-API-KEY: $KEY" -X PUT http://127.0.0.1:9180/apisix/admin/routes/web -d '{"uri":"/*","upstream_id":"web"}'
# 且 .env 设 MOBILE_BASE=/m/ 后重建移动端镜像
```

HTTPS：在 APISIX 的 ssl 资源上传 `edu.example.com` 证书（或配 ACME 自动签发）。全站 HTTPS 后手机 PWA 可正常安装。所有流量同域，登录 cookie 共享，`VITE_API_BASE` 保持默认 `/api` 即可（零跨域）；`BACKEND_UPSTREAM` 也不再生效（API 由 APISIX 直达后端），无需改。

### 日常发布

```bash
git push                        # push main → 构建并覆盖 latest
# 或发版：git tag v1.2.3 && git push --tags → 产出 1.2.3 版本镜像
# 服务器：docker compose pull && docker compose up -d（回滚：IMAGE_TAG 改成旧版本号再 up -d）
```

> 注意：镜像名必须全小写，workflow 已自动把仓库名转小写；
> compose 里的 `image:` 用 `${GHCR_OWNER}-backend`（或 `-web`/`-mobile`）插值，`GHCR_OWNER=<owner>/<repo>`（小写）；与 CI 实际推送的 `ghcr.io/<owner>/<repo>-mobile` 一致。`GHCR_OWNER` 不设时默认 `local/xshpoint-*`，本地 build 不受影响。

### PWA 发版注意（图标/SW）

- 移动端镜像的 nginx 模板已处理：`.webmanifest` 返回 `application/manifest+json`、`/icons/*`/`/splash/*` 缺文件直接 404（不再被 SPA 回退成 HTML）、`sw.js` 为 `no-store`。
- 图标文件名带 `-v2`（`/icons/icon-192-v2.png` 等），manifest 链接带 `?v=2`；SW 注册 URL 带 `?v=buildId`。
- **Cloudflare 边缘缓存必须清**：pull/up 后 purge `/sw.js`、`/manifest.webmanifest`、`/index.html`、`/icons/*`、`/splash/*`；否则新 manifest/SW/图标最长 4h 不生效。更稳的是给 `/sw.js`、`/manifest.webmanifest`、`/index.html` 加 bypass 缓存规则。
- 主屏旧图标需卸载重装才会刷新（iOS 缓存尤其顽固）；iOS 添加主屏后应看到 180×180 PNG 图标与灰底启动图。

## 三、生产环境必改配置

在 `docker-compose.yml` 中替换：

| 变量 | 说明 |
|---|---|
| `SESSION_SECRET` | 必填。`openssl rand -base64 32` 生成；生产缺失时会话签发直接报错（fail-closed） |
| `ALTCHA_HMAC_KEY` | 必填。需与前端 altcha 配置一致；生产缺失时登录/公示校验一律拒绝 |
| `POSTGRES_PASSWORD` | 必改数据库密码 |
| `SMTP_HOST` 等 | 配置真实邮件服务，否则重置密码验证码只打印到容器日志 |

## 四、初始化超管账号

容器启动后进入 backend 容器执行 seed（会创建测试账号，**生产记得改密码或删除测试账号**）：

```bash
docker compose exec backend npx tsx prisma/seed.ts
```

或直接删除测试账号后，用真实邮箱注册管理员再提升为 superadmin。

## 五、数据迁移（正式生产）

仓库已内置基线迁移 `backend/prisma/migrations/20260101000000_init`（由 `schema.prisma` 生成）。
正式生产建议走 migration，保持结构变更可追踪、可回滚：

```bash
# 全新数据库
cd backend && npx prisma migrate deploy

# 已经用 db push 建过表的既有库：先把基线标记为已应用，再 deploy
npx prisma migrate resolve --applied 20260101000000_init
npx prisma migrate deploy

# 之后每次改 schema：开发机生成迁移，生产只 deploy
npx prisma migrate dev --name your_change
```

> `docker-compose` 的默认启动命令仍是 `prisma db push`（便于快速试用）。
> 生产环境请把启动命令改为 `npx prisma migrate deploy && npm run start`。

## 五·补、积分流水索引（分页重构发布）

`PointLog` 新增两个索引（`(org_id, created_at, id)`、`(org_member_id, created_at, id)`），用于“全部状态 + 按入账时间排序”的列表。仓库已补 migration：

- `backend/prisma/migrations/20261201000000_point_log_created_at_indexes/migration.sql`

推荐在低峰先并发建索引，再发布后端（避免容器启动 `prisma db push` 时非并发建索引阻塞写入）：

```bash
# 1) 先看表大小/行数
docker compose exec -T postgres psql -U app -d app -c \
  "select count(*) as rows, pg_size_pretty(pg_total_relation_size('point_log')) as size from point_log;"

# 2) 并发建索引（不能在事务里；IF NOT EXISTS 可重复执行）
docker compose exec -T postgres psql -U app -d app -v ON_ERROR_STOP=1 <<'SQL'
SET lock_timeout = '5s';
CREATE INDEX CONCURRENTLY IF NOT EXISTS point_log_org_id_created_at_id_idx
  ON point_log (org_id, created_at, id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS point_log_org_member_id_created_at_id_idx
  ON point_log (org_member_id, created_at, id);
SQL

# 3) 校验有效
docker compose exec -T postgres psql -U app -d app -c \
  "select indexrelid::regclass as idx, indisvalid from pg_index where indrelid='point_log'::regclass order by 1;"
```

说明：

- 启动命令仍是 `prisma db push`：索引已按 Prisma 默认名建好，db push 会视为已存在；无需改 CMD。
- 若生产已切到 `prisma migrate deploy`，先按第六节把基线 `20260101000000_init` 标记为已应用，再 deploy；本迁移里是 `CREATE INDEX IF NOT EXISTS`，预建后为 no-op。
- 回滚旧镜像不会回滚数据；旧 schema 的 db push/迁移不会主动删除新索引。确需删除：`DROP INDEX CONCURRENTLY IF EXISTS point_log_org_id_created_at_id_idx;`（另一条同理）。
- `log_date` 的历史值应为服务器本地零点；发布前可抽查：
  ```sql
  select count(*) from point_log where log_date is not null and log_date::time <> '00:00:00';
  ```
  若不为 0，业务日筛选可能跨日，需先确认历史写入时区。

## 六、从 SQLite 迁移数据到 PG（已有 prisma/data-dump.json 导入脚本）

本项目 schema 做了兼容设计（`DateTime` + `cuid()` 主键、无自增/原生类型注解），两库表结构一致，
迁移就是「导出 → 切 provider 建表 → 导入」三步，脚本已内置：

### 开发机（SQLite → 本地/远程 PG）

```bash
cd backend
npm run db:dump                  # ① 还在 SQLite 时导出全部数据 → prisma/data-dump.json

# ② 切 provider：schema.prisma 里 datasource 改为 provider = "postgresql"
#    并把 .env 的 DATABASE_URL 改为 PG 连接串，如：
#    DATABASE_URL="postgresql://app:app_password@localhost:5432/app"

npx prisma db push               # ③ 建表（自动重新生成 PG 客户端）
npm run db:load                  # ④ 导入数据（拓扑序插入 + 逐表行数校验）
```

说明：
- `db:load` 目标库非空时会拒绝执行；确要覆盖加 `--fresh`（先清空全部表）；`--dry-run` 只看计划不写库；
- 导入完成后重启后端（`next dev` / `next start` 启动时读 `.env`，改库不热生效）；
- 导入真实数据后无需再 `db:seed`（seed 会额外创建测试账号）；
- `prisma/data-dump.json` 含真实用户数据，已加入 `.gitignore` / `.dockerignore`，不要提交或打进镜像。

### 生产（把开发机 SQLite 数据带进 docker compose 的 PG）

```bash
# 开发机导出后，把 data-dump.json 传到服务器项目根目录，然后：
docker compose up -d --build                                        # 首次启动自动 db push 建表
docker compose cp prisma/data-dump.json backend:/tmp/dump.json
docker compose exec backend npx tsx prisma/load-pg.ts /tmp/dump.json
```

### 验证

```bash
# 容器内抽查：成员积分余额应与迁移前一致
docker compose exec backend npx tsx -e "import{PrismaClient}from'@prisma/client';const p=new PrismaClient();console.log(await p.orgMember.findMany({select:{name:true},include:{point:true}}));await p.$disconnect()"
```
