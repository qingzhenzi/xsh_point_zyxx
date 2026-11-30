# 组织与积分管理系统

A self-hosted **organization member points & scheduling system**: users, organizations, members, point ledgers, duty schedules, announcements and site configuration — with a desktop admin console and a mobile-first PWA that includes an LLM-powered assistant.

> **Demo data only.** Every name, organization, email address and activity in this repository is fictional (`张三/李四/王五…`, `example.com`). Never commit real member data, production dumps or production credentials. See [SECURITY.md](SECURITY.md).

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
![CI](https://github.com/qingzhenzi/xsh_point_zyxx/actions/workflows/ci.yml/badge.svg)

## 功能

- **认证**：邮箱登录 + altcha（PoW 人机验证）、重置密码、JWT session（`httpOnly` / `sameSite` / 生产 `secure`）、改密后会话全量吊销（`tokenVersion`）
- **用户与权限**：superadmin / admin / user 三级角色 + 细粒度权限键，越权防护、审计日志
- **组织**：创建/管理、成员分页与远程搜索、成员绑定系统账号
- **积分**：事务化加分/扣分/归档/恢复/修正，流水分页与多维筛选，积分模板、发生日期、小数分值
- **日程 / 值班**：工作模板、执行预设、分组、批量日程、代打卡授权、审核流
- **公告**：系统公告与组织公告（分页、启用状态）
- **配置**：系统（邮件 / altcha / 备份 / 报告）与公共站点配置
- **导出**：成员积分、积分流水 CSV/XLSX（带 BOM，Excel 直接打开）
- **移动端 PWA + AI 助手**：一句话完成多人/分组/全体发分、批量日程、查询排行/对比；所有写操作先确认后执行；语音输入；详见 [docs/mobile-agent.md](docs/mobile-agent.md)
- **运维**：Docker Compose 一键部署、APISIX 网关、定时备份、审计、健康检查

## 技术栈

| 端 | 技术 |
|---|---|
| 后端 | Next.js 16（App Router，仅作 API 层）+ TypeScript + Prisma 6 + PostgreSQL + zod |
| 桌面端 | Vue 3 + Vite + Element Plus + Pinia |
| 移动端 | Vue 3 + Vite + Vant + PWA，AI 助手（服务端代理大模型，Key 不下发浏览器） |
| 桌面壳 | Tauri（`xsh-mini-app`，可选） |
| 安全 | altcha PoW + JWT session + 三级角色/权限键 + 审计日志 |

## 目录结构

```
.
├── backend/            # Next.js API（130 个路由）
│   ├── prisma/         # schema、seed、迁移基线
│   └── src/lib/        # 权限、会话、积分、日程、邮件、审计等核心逻辑
├── frontend/           # 桌面管理后台（Element Plus）
├── frontend-mobile/    # 移动端 PWA + AI 助手
├── xsh-mini-app/       # Tauri 桌面壳（可选）
├── apisix/             # 网关配置示例
├── docs/               # AI 助手、基准测试、PWA 方案
├── docker-compose.yml  # 生产编排（PG + 后端 + 双前端 + 网关）
└── DEPLOY.md           # 部署指南
```

## 快速开始（开发）

需要 Node.js 24+（`.nvmrc`）与 PostgreSQL 15+。schema 使用 PostgreSQL 专有类型，不支持 SQLite。

```bash
# 后端 → http://localhost:3000
cd backend
npm install
cp .env.example .env        # 填 DATABASE_URL，并生成 SESSION_SECRET / ALTCHA_HMAC_KEY
npx prisma db push && npx prisma generate
npm run db:seed
npm run dev

# 桌面端 → http://localhost:5173
cd frontend && npm install && npm run dev

# 移动端 → http://localhost:5174
cd frontend-mobile && npm install && npm run dev
```

Vite 已把 `/api` 代理到后端，session cookie 同源生效。

### 演示账号

| 角色 | 邮箱 | 密码 |
|---|---|---|
| 超管 | `superadmin@example.com` | `admin123` |
| 管理员 | `admin@example.com` | `admin123` |
| 普通用户 | `user@example.com` | `user123` |

> 仅用于本地演示。生产环境请通过 `SEED_*_PASSWORD` 覆盖，并在首次登录后修改或删除这些账号。

## 测试

```bash
cd frontend-mobile && npm test          # AI 助手单元测试（51+ 用例）
cd frontend-mobile && npm run typecheck
cd frontend && npm run typecheck
cd backend && npx prisma validate && npx tsc --noEmit
```

CI 会在每个 PR 上运行 gitleaks、类型检查与移动端测试，见 [.github/workflows/ci.yml](.github/workflows/ci.yml)。

## 部署

```bash
docker compose up -d --build   # 前端 :80 / 移动端 :8082 / 后端 :3000 / PG 内部 :5432
```

生产必读：[DEPLOY.md](DEPLOY.md)。其中最关键的三项：`SESSION_SECRET`、`ALTCHA_HMAC_KEY`、`POSTGRES_PASSWORD`——生产环境缺少前两项时会**拒绝启动会话/人机校验（fail-closed）**，而不是退回到公开默认值。

## 文档

- 后端接口与实现：[backend/README.md](backend/README.md)
- 桌面端说明：[frontend/README.md](frontend/README.md)
- 移动端说明：[frontend-mobile/README.md](frontend-mobile/README.md)
- AI 助手设计：[docs/mobile-agent.md](docs/mobile-agent.md)
- 复杂指令基准：[docs/ai-benchmark.md](docs/ai-benchmark.md)
- 部署：[DEPLOY.md](DEPLOY.md)
- 安全策略：[SECURITY.md](SECURITY.md)
- 贡献指南：[CONTRIBUTING.md](CONTRIBUTING.md)

## 许可证与版权

本项目以 [GNU Affero General Public License v3.0](LICENSE)（AGPL-3.0）发布，Copyright © 2026 qingzhenzi。

你可以自由使用、修改和分发，但需遵守 AGPL-3.0：**分发修改版，或把它作为网络服务提供给他人使用时，必须以同一许可证开放对应源代码**。桌面端与移动端界面底部均展示版权与许可证入口，可跳转到本仓库获取源码。
