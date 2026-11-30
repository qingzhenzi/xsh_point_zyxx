# 贡献指南 / Contributing

感谢你愿意改进这个项目。提交前请先读这一页。

## 数据红线（最重要）

- **禁止提交任何真实数据**：真实姓名、学号、手机号、邮箱、组织名称、生产库导出、截图中的真实界面数据、日志。
- 演示数据一律使用虚构姓名（张三/李四/王五…）、`example.com` 邮箱、`example.org` 域名。
- 提交前请自检：

  ```bash
  grep -rnE '1[3-9][0-9]{9}|@(qq|163|gmail|outlook)\.com' backend/src frontend/src frontend-mobile/src
  ```

- CI 会用 gitleaks 扫描新增提交；命中即拒绝合并。

## 开发环境

需要 Node.js 24+（见 `.nvmrc`）与 PostgreSQL 15+。

```bash
# 后端 :3000
cd backend
npm install
cp .env.example .env          # 填 DATABASE_URL / SESSION_SECRET / ALTCHA_HMAC_KEY
npx prisma db push && npx prisma generate
npm run db:seed
npm run dev

# 桌面端 :5173
cd frontend && npm install && npm run dev

# 移动端 :5174
cd frontend-mobile && npm install && npm run dev
```

> 移动端通过 Vite/TS 路径别名复用 `frontend/src` 的 API 层与 store，因此**测试前需要先安装 frontend 依赖**（`npm install --prefix frontend`），否则 `tools.test.ts` 解析不到 axios。

## 测试与检查

```bash
cd frontend-mobile && npm test && npm run typecheck   # 54 用例，应全绿
cd frontend && npm run build                          # CI 必过
cd frontend && npm run typecheck                      # 目前会报历史 .vue 类型问题（欢迎 PR 清理）
cd backend && npx prisma validate && npx tsc --noEmit && npm test
```

## 代码约定

- TypeScript `strict`，禁止无理由的 `any`。
- 接口入参一律用 zod 校验；错误响应不要透传底层技术细节（见 `backend/src/lib/response.ts`）。
- 所有写操作走权限守卫（`requireUser` / `requireAccess`），并记录审计日志。
- 新增 API 路由请同步 `backend/README.md` 的接口表。
- 桌面端与移动端共享逻辑放在 `frontend/src`，移动端只做 UI 层差异。

## 提交与 PR

- 提交信息用中文或英文均可，建议 `feat:` / `fix:` / `docs:` / `chore:` 前缀。
- 一个 PR 只做一件事；涉及 UI 的改动请附截图（截图内必须是演示数据）。
- PR 描述里说明：改了什么、为什么、怎么验证。

## 许可证

项目以 [AGPL-3.0](LICENSE) 发布。提交即表示你同意以 AGPL-3.0 授权你的贡献（你保留自己贡献的版权）。
