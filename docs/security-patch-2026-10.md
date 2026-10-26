# Node.js 依赖漏洞修补（2026-10）

## 背景

`npm audit` 扫描结果：

| 工程 | 修复前 | 修复后 |
|---|---|---|
| `backend` | 10 个（1 critical / 7 high / 2 moderate） | 0 |
| `frontend` | 3 个（high） | 0 |
| `frontend-mobile` | 3 个（high） | 0 |
| `xsh-mini-app` | 0 | 0（未改动） |

## 直接依赖升级

### backend

| 包 | 旧版本 | 新版本 | 主要漏洞 |
|---|---|---|---|
| `next` | 16.3.4 | 16.4.3 | critical：`next/og` ImageResponse RCE（GHSA-vcvr-r3jv-pc5j）、Image Optimization SVG RCE（GHSA-2464-fhr4-w9xw）、`use cache` typed array RCE（GHSA-673q-mjm6-r5xr）、Image Optimization SSRF（GHSA-cjq9-62q9-8jv4）、SSG/ISR 缓存投毒（GHSA-4jqv-mc3x-m676、GHSA-mcj8-r9mp-w47p）等 11 条 |
| `nodemailer` | 10.0.1 | 10.2.1 | high：地址解析 O(n²) DoS、嵌套收件人数组栈溢出、DKIM 头展开 DoS、`servername` 跨传输缓存等 9 条 |
| `zod` | 4.5.4 | 4.6.7 | high：超大受约束集合内存耗尽（GHSA-mrhx-c7xc-m3w5） |

### frontend / frontend-mobile

| 包 | 旧版本 | 新版本 | 主要漏洞 |
|---|---|---|---|
| `vite` | 8.2.2 | 8.3.5 | high：6 条（GHSA-698v-4r3x-3vcv、GHSA-r825-w8mm-5pxw、GHSA-587h-7wmj-h5pm、GHSA-9jrq-w75r-8gcw、GHSA-rq7h-c2jc-7f22、GHSA-vfpm-58rq-9qcg） |
| `follow-redirects`（axios 传递依赖） | 1.16.0 | 1.16.2 | high（GHSA-q3jh-wrc6-jgq8、GHSA-8r9p-f939-6h3c） |
| `source-map-js`（传递依赖） | 1.2.1 | 1.2.2 | high：event-loop DoS（GHSA-68fv-2mgg-jv7q） |

## 传递依赖（`overrides`）

上游包尚未发版修复其传递依赖，因此用 `npm overrides` 强制锁定已修复版本：

| 包 | 旧 | 新 | 来源链 | 漏洞 |
|---|---|---|---|---|
| `uuid` | 8.3.2 | 11.1.1 | `exceljs@4.4.0` | moderate：v3/v5/v6 传入 buf 时缺边界检查（GHSA-w5hq-g745-h8pq） |
| `deepmerge-ts` | 7.1.5 | 8.0.2 | `prisma@6.19.3` → `@prisma/config` | high：递归对象图合并栈耗尽（GHSA-ggr8-5vv4-36mx） |
| `sharp` | 0.35.4 | 0.35.5 | `next` 可选依赖 | high：librsvg CVE-2026-96889（GHSA-wq5f-xc86-pv6w） |
| `source-map-js` | 1.2.1 | 1.2.2 | `postcss` / `vite` | 同上 |

兼容性验证：

- `prisma validate` / `prisma generate` / `next build` 全部通过（`deepmerge-ts` 仅被 `@prisma/config` 用于配置合并）；
- `exceljs` 实际写盘导出 xlsx 成功（`uuid` v11 仍保留 `v4` API）；
- `sharp` 加载 libvips 正常，`nodemailer` 可正常 `createTransport`。

## 验证

```bash
# 后端
cd backend && npx prisma generate && npm run build
# 前端 / 移动端
cd frontend && npm run build
cd frontend-mobile && npm run build
# 审计（四个工程均应为 0）
npm audit
```

此外已用 `next start` 启动生产构建，确认 `instrumentation` 启动自检与 API 路由正常（本地无可用 PostgreSQL，数据库相关接口按预期返回 500）。

## 运行时

- 镜像仍使用 `node:24-alpine`（Node 24 LTS，浮动 tag 可自动获取安全补丁）；本机 Node 24.20.0 已通过全部构建。
- `package-lock.json` 已重新生成，`npm ci --dry-run` 校验通过，Docker/CI 构建流程无需调整。
