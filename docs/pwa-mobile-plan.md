# 移动端 PWA 设计方案

> 目标：为现有组织积分/日程系统提供一套**功能一致、移动优先**的 PWA，与桌面 Web 共享全部核心逻辑，仅 UI 层独立定制。

## 1. 总体架构

```
/path/to/project/
├── backend/                # Next.js API（不变，两前端共用）
├── frontend/               # 桌面 Web（Element Plus，不动）
│   └── src/
│       ├── api/            # ★ 共享：axios 实例 + 全量接口 + TS 类型
│       ├── stores/         # ★ 共享：pinia（auth 等）
│       ├── utils/          # ★ 共享：scheduleEventDiff 等纯逻辑
│       └── components|views|layouts|router   # 桌面专属
├── frontend-mobile/        # ★ 新建：移动 PWA（Vant 4）
│   └── src/
│       ├── api/  stores/  utils/   # 转发共享层（见 §2 共享策略）
│       ├── layouts/  views/  components/  router/  pwa/
│       └── public/ (manifest.webmanifest, icons, sw.js)
```

**共享策略：跨目录源码引用（alias 指向 `../frontend/src`），不复制代码。**
- 移动端 vite/tsconfig 里 `@` → `../frontend/src`，`@app` → `./src`
- 共享文件内部已有的 `@/api`、`@/stores` 导入在两个 app 中解析到**同一份源码**，零迁移、零重复
- 未来若收敛 monorepo（packages/shared），仅需把目录搬走 + 改 alias，页面代码不动

## 2. 技术选型

| 项 | 选择 | 理由 |
|---|---|---|
| 框架 | Vue 3 + Vite（与桌面同版本系） | 共享层零适配 |
| UI 库 | **Vant 4** | 移动端专用组件（Tabbar/PullRefresh/SwipeCell/ActionSheet/Dialog），触控友好；Element Plus 在手机上不可用 |
| 状态 | pinia（共享 stores） | 同一份 auth store |
| PWA | **手写 manifest + Service Worker** | vite-plugin-pwa 对当前 rolldown-vite 8 兼容性未验证；手写 SW ~200 行完全可控 |
| 路由 | vue-router 5，守卫复用 auth store | 与桌面一致 |

## 3. PWA 基建

- **manifest.webmanifest**：name/short_name、standalone、主题色、图标（SVG + PNG 192/512 + maskable）、`display_override: ["standalone"]`
- **iOS 适配**：`apple-touch-icon`、`apple-mobile-web-app-capable`、状态栏样式、`env(safe-area-inset-*)` 全局 padding
- **Service Worker（手写，版本号构建时注入）**：
  - 静态资源：安装时预缓存 app shell（index.html、入口 JS/CSS）
  - 静态请求：stale-while-revalidate（带版本清理）
  - `/api/**` GET：**network-first**，超时/失败回落缓存（列表离线可看），非 GET 永不缓存
  - 离线 fallback：导航请求失败 → 返回缓存的 index.html（SPA shell）
  - 新版本：构建产物 hash 变化 → SW 检测到新 sw.js → 提示「更新新版」toast（skipWaiting + reload）
- **部署要求**：必须 HTTPS（或 localhost），加到主屏后独立窗口运行

## 4. 信息架构（功能一致 = 后端能力全覆盖，交互按端定制）

### 底部 TabBar（4 个常驻）
| Tab | 内容 | 角色 |
|---|---|---|
| 首页 | 快捷入口宫格（按权限显隐）+ 待办概览（待审日程数/即将到期） | 全部 |
| 日程 | 我的日程（成员）/ 审核队列（管理） | 全部 |
| 积分 | 余额 + 我的流水 / 快速发分 + 流水查询（管理） | 全部 |
| 我的 | 组织切换、成员卡片、公告、登录退出、管理工具入口 | 全部 |

### 页面清单（按优先级分期）
**P1 成员端（已完成）**
1. 登录（大输入框、记住组织名）
2. 我的日程列表（下拉刷新 + 上拉加载 + 状态筛选 chips）
3. ✅ 日程详情：时段 chips（含发放状态）、事件时间线、**提交申请**（完成/失败 + 时段必选 + 备注 + 附件上传）
4. 我的积分：余额大字 + 流水列表（时间/模板/分值/备注）
5. ✅ 组织公告 / 我的（成员卡片、组织信息）

**P2 管理端**
6. ✅ 审核队列：待审卡片流，SwipeCell 左滑「通过 / 驳回」+ 附件预览 + 实发分回显
7. ✅ 快速发分三步向导：选成员（多选）→ 模板/自定义分值（范围模板强制输入）→ 批量确认
8. ⬜ 成员列表/详情（余额、最近流水）、组织管理工具入口（时段/模板/组/任务列表查看与编辑，表单类操作引导到桌面端做复杂编辑）

**P3 完善**
9. ✅ 任务列表（只读+立即执行+执行记录）、✅ 成员查询（余额/统计/流水）、✅ 审计（只读+搜索）
10. ⬜ Web Push（需后端加订阅端点，列入后端待办）、⬜ 深色模式、⬜ 组织公开页、⬜ 归档管理/批量操作（桌面端优先）

> 超管功能以只读概览为主，复杂操作明确提示「请使用桌面端」。

## 5. 移动端交互定制（与桌面的差异点）
- 导航：底部 TabBar + 页面级返回，替代侧边栏
- 列表：PullRefresh 下拉刷新 / van-list 无限滚动（替换分页表格）
- 审核：SwipeCell 滑动快捷操作 + ActionSheet 二次确认（桌面是对话框表单）
- 发分：三步向导 + 数字键盘，替代表单
- 提交：ActionSheet + 原生相机（`<input capture>`）直拍上传
- 反馈：轻震动（navigator.vibrate，提交/审核成功）、骨架屏、空态插画文案
- 全局：44px 最小触控区、safe-area、禁用双击缩放、justify 大按钮

## 6. API 与共享层差距分析
- **后端零改动即可支撑 P1/P2 全部功能**（接口与桌面共用）
- 共享层需微调（不改桌面行为）：
  - `stores/auth.ts`：已可复用；登录/登出调用保持在各自 app
  - `api/http.ts`：401 处理的跳转路径按端注入（提取 `onUnauthorized` 可配置回调）
  - 新增 `utils/format.ts`（金额/时间/相对时间）共享给两端
- 后端待办（P3）：Web Push 订阅/推送端点；`/user/info` 增加 lastReadAt 公告未读数（可选）

## 7. 实施阶段
| 阶段 | 内容 | 验收 |
|---|---|---|
| **P0 基建（已完成）** | mobile app 骨架、共享 alias、Vant、manifest+SW、登录、TabBar 框架、首页/日程/积分/我的真实数据接入；后端新增成员端接口 `/org/my`（概要）与 `/org/my/point-logs`（个人流水） | build 通过、E2E 318/318（含成员端接口断言） |
| **P1 成员端（已完成）** | 日程详情（时段发放状态/事件时间线/我的申请/附件预览）、提交申请面板（完成/失败+时段必选+附件 ≤5MB+自定义分值）、组织公告列表 | build 通过、提交/审核后端流程 E2E 覆盖 |
| **P2 管理端（已完成）** | 审核队列（SwipeCell 左滑通过/驳回、通过可调分、驳回必填原因、附件预览）、快速发分三步向导（多选成员→模板/自定义分值→批量 execPoint） | build 通过、接口签名与 E2E 一致，待手机实测 |
| **P3 完善（核心页已完成）** | 任务/成员/审计只读页已上线；离线打磨、Push、深色模式待做 | Lighthouse PWA 达标 |

## 8. 风险与对策
- **rolldown-vite 8 生态兼容**：不用 vite-plugin-pwa，SW 手写 → 已规避
- **共享层被两端耦合**：约定共享层禁止 import UI 库；PR 审查守门
- **iOS PWA 限制**（无 beforeinstallprompt、存储 7 天回收）：登录态为 cookie，提示用户;核心数据可离线只读
- **API 离线写冲突**：只缓存 GET；写操作离线直接报网络错误（不做后台队列，避免重复发分）
