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

## 六、从 SQLite 迁移数据到 PG（可选）

如果已有 SQLite 生产数据要迁到 PG：

1. 用 [Prisma 官方指南](https://www.prisma.io/docs/orm/prisma-migrate/migrate-from-sqlite) 的 dump/reimport 流程；
2. 或简单的：保持 schema 一致，写脚本把 SQLite 各表导出，再 `prisma db push` 后导入 PG。

> 本项目 schema 做了兼容设计（`DateTime` + `cuid()` 主键），两库表结构一致，迁移主要是数据搬运。
