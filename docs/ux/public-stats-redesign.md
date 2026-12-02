# 公示页：在册口径 + 详细直观 + 组件拆分

> 页面：`frontend-mobile/src/views/PublicStatsView.vue`（父页面：验证门/期间/数据编排）
> 组件：`frontend-mobile/src/components/public/*`
> 后端：`/api/org/public/[orgId]/{stats,members,logs,export}`
>
> 线上实测组织：50 名成员（42 在册、8 归档），1716 条 active 流水。
>
> 核心结论：**归档成员不算数。** 旧版把归档成员算进总余额/总记录，却只给 42 名在册成员排行，
> 所以总余额 2163 与 42 人余额之和 2065 对不上；现已统一为在册口径。
> 同时恢复“详细但不泄露”的公开信息，并把 1400 行大文件拆成 7 个组件。

## 1. 余额为什么“不正常”

| 指标 | 旧口径 | 新口径 |
|---|---:|---:|
| 概览 `totalBalance` | 2163 | **2065** |
| 42 名在册成员余额之和 | 2065 | 2065 |
| `range.memberCount` | 50 | 42 |
| 有效流水 | 1716 | 1699（在册） |
| 差额 | — | 8 名归档成员，98 分 / 17 条流水 |

根因：

- `totalBalance` 用 `Prisma.point.aggregate({ orgId })`，没有过滤 `orgMember.active`；
- `totalEarned/totalSpent/logCount/trend` 只过滤 `pointLog.active`，没有过滤成员 `active`；
- `logs` 也只过滤 `pointLog.active`，仍会返回归档成员流水；
- 排行 `members` 本来就只取 `orgMember.active=true`，于是“总额含归档、排行不含归档”。

修复后：**统计、发放/扣除、范围内汇总、趋势、模板/时段分布、流水、导出、排行全部只算在册成员**。

## 2. 目标与页面

### 2.1 目标

1. 详细直观：访客能看懂“组织、在册人数、余额、本期发放/扣除/净分、参与人数、前 50、最近流水、走势、积分用途”。
2. 不泄露：不展示备注原文、余额前后快照、归档原因、事件留痕、成员下钻、导出、分类搜索。
3. 口径一致：归档成员完全不计入；总余额 = 在册成员余额之和；参与人数 = 排行人数。
4. 结构可维护：父页面只做数据/验证门，展示拆成组件。

### 2.2 页面结构

```
组织头（名称/简介/在册人数）
本月 | 上月 | 全部 + 当前范围
6 项汇总：在册成员 / 余额合计 / 本期净分 / 本期发放 / 本期扣除 / 本期参与
成员积分排行：Top3 领奖台 + 4~50 列表；本期净分 / 累计余额切换
最近积分记录：最近 30 条，姓名 + 分值 + 模板/时段 + 时间
积分走势：全期累计
积分构成：模板分布 + 时段分布（发放/扣除图例）
组织公告：最近 5 条（可选）
口径说明
```

![新版公示页](images/public-page.webp)

![最近流水](images/public-logs.webp)

![积分走势](images/public-trend.webp)

![积分构成](images/public-distribution.webp)

### 2.3 组件拆分

| 组件 | 职责 |
|---|---|
| `PeriodBar.vue` | 本月/上月/全部，范围文案 |
| `StatsSummary.vue` | 6 项汇总，余额/期间口径说明 |
| `RankBoard.vue` | Top3 领奖台 + 前 50 列表 + 排序切换 |
| `RecentLogs.vue` | 最近 30 条，时间/姓名/分值/模板/时段；不含备注/快照 |
| `TrendPanel.vue` | 全期累计走势（最近 60 个有记录日） |
| `DistributionPanel.vue` | 模板/时段分布，发放/扣除图例 |
| `PublicNotices.vue` | 最近 5 条公告，不弹窗 |
| `PublicStatsView.vue` | 验证门、URL 期间/排序、数据加载、刷新、错误态 |

父页面从 1000+ 行降到约 330 行；展示细节各自内聚，后续改排行/流水不影响验证门和加载逻辑。

### 2.4 隐私边界

| 信息 | 公开 | 说明 |
|---|---|---|
| 组织名/简介 | ✅ | |
| 在册人数、余额合计 | ✅ | 只算在册成员 |
| 本期发放/扣除/净分/参与人数 | ✅ | 组织级聚合 |
| 前 50 姓名、本期分、累计余额 | ✅ | 公示排行需要 |
| 最近流水：姓名/分值/时间/模板/时段 | ✅ | 让人看懂“为什么加减分” |
| 备注原文 | ❌ | 可能含敏感细节 |
| 余额前后快照 | ❌ | 不公开历史余额轨迹 |
| 归档原因、事件留痕 | ❌ | 内部处理 |
| 成员下钻/完整历史 | ❌ | 只到最近 30 条 |
| 导出/XLSX | ❌ | 手机 UI 不提供 |
| 分类/姓名搜索 | ❌ | 减少枚举与抓取面 |

## 3. 后端改动

- `org/public/[orgId]/route.ts`：`balanceAgg` 加 `orgMember.active`；三条 SQL 加 `EXISTS org_member.active`；`rangeLogs` 加 `orgMember.active`。
- `org/public/[orgId]/logs/route.ts`：基础 `memberWhere = { active: true }`，列表/计数/搜索都在在册成员内。
- `org/public/[orgId]/export/route.ts`：流水/发放/扣除聚合排除归档成员。
- 未改路径、响应键名、altcha/访问密码；桌面公示页仍兼容。

## 4. 验证

| 检查 | 结果 |
|---|---|
| 线上在册余额之和 | 2065 |
| 线上在册 active 流水净和 | 2065 |
| 线上归档流水 | 17 条，净 98 |
| 后端 `tsc` | 通过 |
| 后端单测 | 24/24 |
| 手机 build/typecheck | 通过 |
| Playwright 组件测试 | 6 汇总、3 领奖台、39 行（4~42）、30 条流水、4 个面板、排序/期间 URL、无旧控件、无页面错误 |
| 线上旧版 | 确认排行在第 3 屏、2163/2065 差额 |

> 后端在册过滤是 Prisma/SQL 改动，单测未连真实 DB。上线前建议用线上同结构数据复核：
> `totalBalance == sum(members.balance)`、`range.memberCount == members.total`、`logs.total == 在册流水数`。

## 5. 仍保留 / 后续

1. **公开接口字段**：手机页面不展示备注/快照/事件，但 `/logs` 仍返回这些字段给桌面公示页兼容。
   如果要求接口层也删掉，需要同步改桌面 `PublicOrgStatsView.vue`。
2. **公开导出/成员详情接口**：手机 UI 已隐藏；导出已按在册口径。要禁止访客直接调用需加登录限制/组织开关。
3. **姓名脱敏**：当前保留真实姓名用于公示；如要“张*三”，需确认成员是否还能找到自己。
4. **桌面公示页**：仍是旧分析视图；后端统计已按在册口径。若桌面链接也在用，建议下一轮对齐同样的组件/隐私边界。
5. **性能**：`stats` 仍把范围内 active 流水拉进内存聚合模板/时段；大组织可改 SQL `groupBy`。
6. **部署**：代码已提交但未部署；生产仍为旧版。

## 6. 复现/验证

```bash
cd backend && npx tsc --noEmit && npm test
cd ../frontend-mobile && npm run build && npm run typecheck
```

线上在册/归档核对：`/tmp/ux/public-active-sum.mjs`（临时脚本，不提交）。
