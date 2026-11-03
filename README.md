# 组织与积分管理系统

前后端分离的**组织成员积分管理系统**：用户/组织/成员/积分流水/公告/配置的完整后台。

## 技术栈

| 端 | 技术 |
|---|---|
| 后端 | Next.js 16 (App Router) + TypeScript + Prisma 6 + PostgreSQL |
| 前端 | Vue 3 + Vite + TypeScript + Element Plus + Pinia + Vue Router |
| 安全 | altcha（PoW 人机验证）+ JWT session + 三级角色权限 |

## 目录结构

```
.
├── backend/             # Next.js 后端 API（26 个路由）
├── frontend/            # Vue 3 管理后台
├── docker-compose.yml   # 生产一键部署（PG + 后端 + 前端 nginx）
├── DEPLOY.md            # 部署指南
└── 技术栈.txt           # 原始需求文档
```

## 快速开始（开发）

> 当前 Prisma schema 使用 PostgreSQL 专有类型（`@db.Text`、`String[]`），不再兼容 SQLite；开发/生产都请使用 PostgreSQL。

```bash
# 终端 1：后端（http://localhost:3000）
cd backend
npm install
cp .env.example .env   # 编辑 DATABASE_URL 指向本地 PostgreSQL
npx prisma db push && npx prisma generate
npm run db:seed
npm run dev

# 终端 2：前端（http://localhost:5173）
cd frontend
npm install
npm run dev
```

前端 Vite 已配置 `/api` 代理到后端，session cookie 同源生效。

## 测试账号

| 角色 | 邮箱 | 密码 |
|---|---|---|
| 超管 | superadmin@example.com | admin123 |
| 管理员 | admin@example.com | admin123 |
| 普通用户 | user@example.com | user123 |

## 功能一览

- **认证**：邮箱登录 + altcha、重置密码、session
- **用户**：CRUD + 分页搜索 + 越权防护（superadmin > admin > user）
- **组织**：创建/管理，成员（分页 + 远程搜索）
- **积分**：事务化加分/扣分/归档、流水（分页 + 时间/类型/成员筛选）、模板
- **执行预设 / 分组**：预设（GJ/WS）+ 分组 + 成员关联
- **公告**：系统/组织公告（分页）
- **配置**：系统（邮件/altcha）+ 公共（站点展示）
- **导出**：成员积分、积分流水 CSV（带 BOM，Excel 直接打开）
- **移动端 AI 助手**：显式访问 `/ai` 启用，默认页面不渲染 AI UI；所有理解交给大模型（默认走服务端 `/api/ai/plan` 代理，Key 只在后端 `AI_API_KEY`，无本地规则兜底），图片在本机 OCR 后交给模型；支持多人/分组/全体积分、批量日程、多成员查询、排行/对比、多轮修正和一句话多动作（模型 `operations` 返回后拆成多张确认卡）；输入框支持浏览器/阿里云语音转文字（只填文字、不自动发送）；所有写操作先确认后执行（见 [docs/mobile-agent.md](docs/mobile-agent.md)、[docs/ai-benchmark.md](docs/ai-benchmark.md)）

## 文档索引

- 后端 API 详情：[backend/README.md](backend/README.md)
- 前端说明：[frontend/README.md](frontend/README.md)
- 移动端本机 AI 助手：[docs/mobile-agent.md](docs/mobile-agent.md)
- 复杂指令识别基准：[docs/ai-benchmark.md](docs/ai-benchmark.md)
- 部署（Docker/PG/生产）：[DEPLOY.md](DEPLOY.md)

## 生产部署

```bash
docker compose up -d --build   # 前端 :80 / 后端 :3000 / PG 内部 :5432
```

详见 [DEPLOY.md](DEPLOY.md)。
