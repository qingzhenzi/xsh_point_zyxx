# 组织与积分管理系统 · 前端

基于 **Vue 3 + Vite + TypeScript + Element Plus + Pinia + Vue Router + altcha** 的管理后台。

## 启动

```bash
npm install
npm run dev      # http://localhost:5173
```

> 需同时启动后端（`../backend` 的 `npm run dev`，端口 3000）。
> Vite 已配置 `/api` 代理转发到 `http://localhost:3000`，session cookie 同源生效，无需额外 CORS 配置。
> 登录 / 发送重置验证码需要通过 altcha 人机验证（后端需配置 `ALTCHA_HMAC_KEY`，未配置时后端跳过校验）。

## 页面

| 路由 | 说明 | 权限 |
|---|---|---|
| `/login` | 登录（邮箱 + 密码 + altcha，表单校验） | 公开 |
| `/reset` | 忘记密码（两步流程：验证邮箱 → 设置新密码，支持重发倒计时） | 公开 |
| `/dashboard` | 首页（统计卡片 + 我的组织 + 系统公告） | 登录 |
| `/orgs` | 我的组织（卡片网格 + 搜索 + 新建） | 登录 |
| `/orgs/:id` | 组织详情（成员积分/积分流水/积分模板/工作模板/组预设/公告） | 登录（成员只读，owner/superadmin 可管理） |
| `/users` | 用户管理（新建/编辑/启停/删除，按角色越权控制） | admin+ |
| `/alerts` | 系统公告（发布/编辑/删除） | admin+ |
| `/system` | 系统配置（公共配置 cfg / 系统配置 config） | admin+（config 标签仅 superadmin） |

## 与后端 API 的对应关系

- **工作模板（WorkTemplate）**：`/org/manage/work` 完整 CRUD；积分模板与组成员均通过 `workTemplateId` 关联工作模板（对应后端 schema 的 `work_template_id`）。
- **公告**：`GET /alert`、`GET /org/alert` 仅返回启用中的公告，因此 UI 提供「编辑 / 删除」而非停用开关（停用后无法从列表取回该记录）。
- **组织可见性**：组织详情对 owner / superadmin / 组织成员可见；成员管理、积分、模板、组预设等管理接口仅 owner / superadmin 可调用，前端据此显示只读模式。
- **组织成员**：支持绑定系统用户（`userId`，需 admin+ 通过用户搜索选择）、编辑、启停；删除成员会级联删除其积分与流水。
- **批量添加成员**：「添加成员」对话框内切换单个/批量模式；批量模式用空格/换行分隔姓名（实时预览、内重与同名自动跳过），走 `POST /org/manage/user/batch`（单次上限 200）。
- **条件任务**：任务管理支持 `triggerType=member_created`（新成员加入时自动执行，目标为该新成员，无固定触发时间、不可手动执行），用于新人欢迎积分/报到日程等场景。
- **积分操作**：`action=add`（point 可正可负）与 `action=archive`（余额归档清零并留档），返回最新 `balance`。
- **CSV 导出**：成员积分 `/org/manage/user/export`、积分流水 `/org/manage/point/log/export`（支持与列表相同的筛选条件）。
- **系统配置**：`/system/cfg` 读取公开、写入 admin+；`/system/config` 仅 superadmin。后端无删除接口，UI 仅允许删除未保存的新行。

## 技术要点

- **请求封装**：`src/api/http.ts` 统一解包 `{ ok, data, error }`，业务错误抛 `ApiError`（含 status）。
- **类型对齐**：`src/api/index.ts` 的类型与后端 prisma schema / 路由返回一一对应（`Paged<T>` 分页、`workTemplate` 关联对象等）。
- **权限**：路由守卫（`router.beforeEach`）+ 菜单按角色显隐 + 组织内 `canManage` 判定 + 后端二次校验；用户管理对"同级或更高级"用户禁用操作按钮。
- **altcha**：`<altcha-widget>` Web Component，`challenge="/api/altcha/challenge"`，验证完成后取 payload 随表单提交。
- **分页**：所有列表统一 `el-pagination`（`page`/`pageSize`，后端单页上限 100）。
- **远程搜索**：`MemberSelect.vue`（组织成员按姓名模糊查询）、`UserSelect.vue`（系统用户按姓名/邮箱/手机查询，用于绑定账号）。
- **全局样式**：`src/styles/index.css` 定义设计变量（主色、侧边栏、卡片圆角阴影），覆盖 Element Plus 主题变量。

## API 冒烟测试

```bash
node scripts/api-smoke.mjs <email> <password>
# 例：node scripts/api-smoke.mjs admin@example.com admin123
```

模拟 altcha 解题流程登录后，遍历前端用到的全部接口并逐项断言（需后端已运行且数据库已 seed）。

## 构建

```bash
npm run build      # vite build
npm run typecheck  # vue-tsc 类型检查（需 vue-tsc 与 typescript 版本兼容）
npm run preview    # 预览构建产物
```

> 当前依赖的 typescript 7.x（原生版）与 vue-tsc 存在兼容问题，`npm run typecheck` 可能报
> `Package subpath './lib/tsc' is not defined`；可用 `npx tsc --noEmit` 检查 .ts 文件作为过渡。
