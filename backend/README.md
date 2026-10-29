# 组织与积分管理系统 · 后端

基于 **Next.js (App Router) + TypeScript + Prisma + PostgreSQL** 的后端 API，实现用户、组织、组织用户、积分、公告、配置等模块。

## 技术栈

| 模块 | 选型 | 说明 |
|---|---|---|
| 框架 | Next.js 16 (App Router) | Route Handlers 编写 API |
| 语言 | TypeScript 7 | 前后端类型统一 |
| ORM | Prisma 6 | 类型安全查询 |
| 数据库 | PostgreSQL | 当前 schema 使用 `@db.Text` / `String[]` 等 PG 特性，SQLite 不兼容 |
| 认证 | jose (JWT) + httpOnly cookie | session 登录 |
| 密码 | bcryptjs | 纯 JS，无原生编译 |
| 人机验证 | altcha | 隐私友好的 PoW 验证 |
| 邮件 | nodemailer | 开发模式打印到控制台 |
| 校验 | zod | 请求参数校验 |

## 快速开始

```bash
# 1. 安装依赖
npm install

# 2. 配置环境变量（编辑 DATABASE_URL 指向 PostgreSQL）
cp .env.example .env

# 3. 初始化数据库
npx prisma db push

# 4. 生成 Prisma 客户端
npx prisma generate

# 5. 写入种子数据（测试账号）
npm run db:seed

# 6. 启动开发服务
npm run dev
```

启动后访问 `http://localhost:3000` 可查看 API 清单。

### 测试账号

`npm run db:seed` 写入（upsert，可重复执行，不破坏已有数据）：

| 角色 | 邮箱 | 默认密码 |
|---|---|---|
| 超管 | superadmin@example.com | admin123 |
| 管理员 | admin@example.com | admin123 |
| 普通用户 | user@example.com | user123 |

**自定义种子密码**：通过环境变量覆盖默认值（不设置则用上表默认值）。

```bash
# bash / Linux
SEED_SUPERADMIN_PASSWORD=<强密码> npm run db:seed

# PowerShell
$env:SEED_SUPERADMIN_PASSWORD="<强密码>"; npm run db:seed
```

可用的环境变量：`SEED_SUPERADMIN_PASSWORD`、`SEED_ADMIN_PASSWORD`、`SEED_USER_PASSWORD`。

> ⚠️ `admin123` 等引导密码仅限本地开发。生产环境必须通过环境变量设置强密码，并在首次登录后修改。

### 语音识别（可选）

移动端 `/ai` 的语音输入支持浏览器原生或阿里云实时 ASR。阿里云模式需要：

```env
ALIYUN_ASR_ACCESS_KEY_ID=
ALIYUN_ASR_ACCESS_KEY_SECRET=
ALIYUN_ASR_APP_KEY=
ALIYUN_ASR_MODEL_LABEL=默认语音项目
# 可选：多个模型项目，页面下拉切换
# ALIYUN_ASR_PROFILES=[{"id":"paraformer","label":"Paraformer 实时","appKey":"xxx"},{"id":"funasr","label":"Fun-ASR 实时","appKey":"yyy"}]
ALIYUN_ASR_PROFILES=
ALIYUN_ASR_REGION=cn-shanghai
# 可选
ALIYUN_ASR_WS_URL=
```

AccessKey Secret 只在后端使用；`GET /api/asr/token` 校验登录后返回短期 Token + AppKey。
`GET /api/asr/profiles` 返回可选的模型项目（不含 AppKey）。
未配置时接口返回 503，前端会给出明确提示，不会静默失败。

> NLS 的模型由阿里云智能语音项目决定，WebSocket 协议不能按请求切换模型；多模型通过 `ALIYUN_ASR_PROFILES` 映射多个 AppKey 实现。

### 常见报错

**P2021: The table `main.config` does not exist**（或任意表不存在）

数据库没建表——连接到了空库或 schema 新增了模型。执行 `npm run db:push` 同步表结构即可，无需重启 dev server。

**prisma generate 报 EPERM（Windows）**

dev server 正在运行、锁住了 query engine DLL。不影响已有 client；若改了 schema，先停 dev server 再 `db:push`。

## 数据库：PostgreSQL

当前 schema 使用 PostgreSQL 专有类型（`@db.Text`、`String[]` 等），**不再兼容 SQLite**；`scripts/db-switch.mjs` 仅保留给历史 schema 使用。

本地开发可以用本机 PostgreSQL，或 SSH 隧道连远程库：

```env
DATABASE_URL="postgresql://user:password@host:5432/dbname?schema=public"
```

然后执行 `npx prisma db push && npm run db:seed`。生产使用 `docker compose` 内置的 PostgreSQL。

## 认证与权限

- **登录**：`POST /api/user/login`，邮箱 + 密码 + altcha payload（base64）。
- **Session**：登录成功后签发 7 天 JWT，写入 httpOnly cookie。
- **角色**（`user.prems` 字段）：`superadmin` > `admin` > `user`。
- **组织权限**：superadmin 可管理所有组织；组织 owner 可管理自己的组织。
- **越权防护**：admin 不能创建/修改/删除比自己等级高的用户。

### altcha 说明

- 前端 widget 通过 `GET /api/altcha/challenge` 获取挑战（后端 `createChallenge` + HMAC 签名）。
- 提交时后端用 `verifySolution` 重算 PoW 解并验签。
- 生产环境务必设置 `ALTCHA_HMAC_KEY`（与前端 altcha 配置一致）。
- 开发环境不设置该 key 时，登录/重置接口会跳过校验（打印警告）。
- 生成测试 payload：`node scripts/gen-altcha-payload.mjs`

## API 一览

### 认证 / 用户
| 方法 | 路径 | 说明 | 权限 |
|---|---|---|---|
| GET | `/api/altcha/challenge` | 获取 altcha 挑战 | 公开 |
| POST | `/api/user/login` | 登录 | 公开 |
| POST | `/api/user/logout` | 登出 | 登录 |
| GET | `/api/user/info` | 当前用户信息 | 登录 |
| POST | `/api/user/reset` | 发送重置验证码 | 公开 |
| POST | `/api/user/reset/confirm` | 确认重置密码 | 公开 |
| GET | `/api/user/manage` | 用户列表（分页 + `q` 搜索） | admin+ |
| POST | `/api/user/manage` | 创建用户 | admin+ |
| PATCH | `/api/user/manage/:id` | 更新用户 | admin+ |
| DELETE | `/api/user/manage/:id` | 删除用户 | admin+ |

### 语音
| 方法 | 路径 | 说明 | 权限 |
|---|---|---|---|
| GET | `/api/asr/token` | 阿里云 NLS 临时 Token + AppKey（服务端签名，AccessKey 不下发） | 登录 |

> 需要 `ALIYUN_ASR_ACCESS_KEY_ID` / `ALIYUN_ASR_ACCESS_KEY_SECRET` / `ALIYUN_ASR_APP_KEY`；未配置返回 503。
> Token 在服务端缓存到过期前 5 分钟；前端拿到 Token 后直连 `nls-gateway` WebSocket，音频不经过本项目后端。

### 公告
| 方法 | 路径 | 说明 | 权限 |
|---|---|---|---|
| GET | `/api/alert` | 系统公告列表（分页） | 公开 |
| POST | `/api/alert` | 创建系统公告 | admin+ |
| PATCH | `/api/alert/:id` | 更新公告 | admin+ / owner |
| DELETE | `/api/alert/:id` | 删除公告 | admin+ / owner |
| GET | `/api/org/alert?orgId=` | 组织公告列表（分页） | 登录 |
| POST | `/api/org/alert` | 创建组织公告 | owner |

### 组织
| 方法 | 路径 | 说明 | 权限 |
|---|---|---|---|
| GET | `/api/org/info` | 我的组织（分页） / 详情 `?id=` | 登录 |
| POST | `/api/org/info` | 创建组织 | 登录 |
| PATCH | `/api/org/info?id=` | 更新组织 | owner |
| GET | `/api/org/manage/user?orgId=` | 组织用户列表（分页 + `q` 搜索） | owner |
| POST | `/api/org/manage/user` | 添加组织用户（触发 member_created 条件任务） | owner |
| POST | `/api/org/manage/user/batch` | 批量添加组织成员（`names[]` 去重/跳重，上限 200/次） | owner |
| PATCH | `/api/org/manage/user/:id` | 更新组织用户 | owner |
| DELETE | `/api/org/manage/user/:id` | 删除组织用户 | owner |
| GET | `/api/org/manage/user/export?orgId=` | 导出成员 + 积分余额 CSV | owner |

> **批量添加请求体**：`{ orgId, names: string[], description?, active? }`（前端按空格/换行拆分后传入数组）。
> 返回 `{ created, skipped }`：与组织内已有成员（含归档）同名或输入内重复的姓名自动跳过。
> 每名新成员创建后自动触发组织内启用的 `member_created` 条件任务（见下）。

### 积分
| 方法 | 路径 | 说明 | 权限 |
|---|---|---|---|
| POST | `/api/org/manage/point/exec` | 添加/归档积分（事务） | owner |
| GET | `/api/org/manage/point/members?orgId=` | 发分成员选择器（id/姓名/余额，仅需 `org.point.exec`） | point.exec |
| GET | `/api/org/manage/point/log?orgId=` | 流水查询（分页 + 筛选） | owner |
| GET | `/api/org/manage/point/log/export?orgId=` | 导出流水 CSV（复用筛选） | owner |
| GET | `/api/org/manage/point/template?orgId=` | 积分模板列表（分页） | owner |
| POST | `/api/org/manage/point/template` | 创建积分模板 | owner |
| PATCH | `/api/org/manage/point/template/:id` | 更新积分模板 | owner |
| DELETE | `/api/org/manage/point/template/:id` | 删除积分模板 | owner |

> **积分 exec 请求体**：`{ orgId, orgUserId, action: "add"|"archive", point?, note? }`
> - `add`：添加积分（point 可正可负），写流水 active=true
> - `archive`：归档当前余额（生成负流水 active=false，余额清零）
>
> **流水筛选参数**：`orgUserId`（成员）、`startDate`/`endDate`（日期范围）、`type=active|archive`（类型）

### 执行预设 / 组预设
| 方法 | 路径 | 说明 |
|---|---|---|
| GET/POST | `/api/org/manage/exec` | 执行预设（GJ/WS）列表（分页）/创建 |
| PATCH/DELETE | `/api/org/manage/exec/:id` | 更新/删除执行预设 |
| GET/POST | `/api/org/manage/group` | 组预设列表（分页，含成员）/创建 |
| PATCH/DELETE | `/api/org/manage/group/:id` | 更新/删除组预设 |
| POST | `/api/org/manage/group/:id/member` | 添加组成员 |
| DELETE | `/api/org/manage/group/:id/member/:memberId` | 移除组成员 |

### 系统配置
| 方法 | 路径 | 说明 | 权限 |
|---|---|---|---|
| GET/PUT | `/api/system/config` | 系统配置（邮件/altcha） | superadmin |
| GET/PUT | `/api/system/cfg` | 公共配置（站点展示组织等） | 读公开 / 写 admin+ |

### 定时/条件任务
| 方法 | 路径 | 说明 |
|---|---|---|
| GET/POST | `/api/org/manage/task` | 任务列表 / 创建 |
| GET/PATCH | `/api/org/manage/task/:id` | 详情 / 编辑 |
| PATCH | `/api/org/manage/task/:id/archive` | 归档/恢复 |
| POST | `/api/org/manage/task/:id/run` | 手动立即执行（条件任务不可用） |
| GET | `/api/org/manage/task/:id/runs` | 执行记录（分页） |

> **触发类型**：`once`/`daily`/`weekly`/`monthly`/`yearly`（时间调度，进程内每 30s 巡检）；
> `member_created`（条件任务：新成员加入时自动执行，目标 = 该新成员，无固定 `nextRunAt`，不支持手动执行）。
> 动作：`schedule` 创建日程 / `point` 按模板发积分。

## 分页与筛选约定

所有列表接口统一分页：

- **请求参数**：`page`（默认 1）、`pageSize`（默认 20，上限 100）
- **响应结构**：`{ total, page, pageSize, list }`
- **成员搜索**：`/api/user/manage`、`/api/org/manage/user` 支持 `q`（姓名模糊）
- **流水筛选**：`/api/org/manage/point/log` 支持 `orgUserId`、`startDate`/`endDate`、`type`

## 导出 CSV

- `GET /api/org/manage/user/export?orgId=` — 成员 + 积分余额
- `GET /api/org/manage/point/log/export?orgId=&...筛选参数` — 流水（复用筛选条件，上限 1 万条）

CSV 带 BOM（`\uFEFF`），Excel 打开中文不乱码。

## 目录结构

```
backend/
├── prisma/
│   ├── schema.prisma        # 数据模型
│   └── seed.ts              # 种子数据
├── scripts/
│   └── gen-altcha-payload.mjs  # 生成测试 altcha payload
└── src/
    ├── app/
    │   ├── page.tsx         # API 清单页
    │   └── api/             # 所有 Route Handlers
    └── lib/
        ├── prisma.ts        # Prisma 单例
        ├── auth.ts          # session 用户解析 + 角色
        ├── session.ts       # JWT 签发/校验 + cookie
        ├── password.ts      # bcrypt
        ├── altcha.ts        # altcha 挑战创建 + 校验
        ├── mail.ts          # nodemailer（dev 打印）
        ├── org.ts           # 组织权限判断
        ├── pagination.ts    # 分页工具
        ├── point.ts         # 积分流水筛选构建器
        ├── csv.ts           # CSV 生成（带 BOM）
        ├── serialize.ts     # 用户脱敏
        └── response.ts      # 统一响应/错误处理
```

## 统一响应格式

```json
// 成功
{ "ok": true, "data": { ... } }
// 失败
{ "ok": false, "error": "错误信息" }
```

## 常用命令

```bash
npm run dev          # 开发
npm run build        # 构建
npm run start        # 生产启动
npm run db:push      # 同步 schema 到数据库
npm run db:generate  # 生成 Prisma 客户端
npm run db:seed      # 写入种子数据
npm run db:studio    # Prisma Studio（可视化查看数据）
```
