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

- 前端：`http://localhost`（nginx 托管静态 + 反代 `/api`）
- 后端：`http://localhost:3000`
- PostgreSQL：容器内 `postgres:5432`，数据持久化在 `pgdata` 卷

> 后端 Dockerfile 构建时会自动把 Prisma 的 `provider` 从 `sqlite` 换成 `postgresql`，
> 启动时自动 `prisma db push` 建表。

## 三、生产环境必改配置

在 `docker-compose.yml` 中替换：

| 变量 | 说明 |
|---|---|
| `SESSION_SECRET` | 必改。`openssl rand -base64 32` 生成 |
| `ALTCHA_HMAC_KEY` | 必改。需与前端 altcha 配置一致 |
| `POSTGRES_PASSWORD` | 必改数据库密码 |
| `SMTP_HOST` 等 | 配置真实邮件服务，否则重置密码验证码只打印到容器日志 |

## 四、初始化超管账号

容器启动后进入 backend 容器执行 seed（会创建测试账号，**生产记得改密码或删除测试账号**）：

```bash
docker compose exec backend npx tsx prisma/seed.ts
```

或直接删除测试账号后，用真实邮箱注册管理员再提升为 superadmin。

## 五、数据迁移（正式生产）

当前 `docker-compose` 用 `prisma db push` 同步结构（适合快速部署）。

**正式生产建议改用 migration**，保持 schema 变更可追踪、可回滚：

```bash
# 开发时生成 migration
cd backend && npx prisma migrate dev --name init

# 部署时应用（把 Dockerfile CMD 改为）
npx prisma migrate deploy && npm run start
```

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
