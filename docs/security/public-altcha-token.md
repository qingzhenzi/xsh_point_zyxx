# 公示页 ALTCHA token：浏览器 nonce 绑定 + per-token 限流

> 实现日期：2026-12-02
> 相关代码：
> - `backend/src/lib/publicToken.ts`：token 签发/校验、nonce 绑定、per-token 限流
> - `backend/src/app/api/org/public/[orgId]/access/route.ts`：验证后签发 token
> - `backend/src/lib/settings.ts`：`public_token_rate_limit` 设置
> - `frontend/src/api/http.ts`、`frontend/src/composables/publicAccess.ts`：nonce 生成/携带
> - `backend/src/lib/publicToken.test.ts`：5 个 token 绑定测试

## 1. 改动内容

### 1.1 token 绑定浏览器 nonce

旧 token payload 只有 `{ orgId, exp }`，复制 token 到任何客户端都能用 30 分钟。

新 payload：

```json
{ "orgId": "...", "exp": 1796208972188, "n": "sha256(public-binding:orgId:nonce) 的 base64url" }
```

- 原始 nonce **不进 token**，只存摘要。
- 校验时要求请求头里的绑定值与 token 里的 `n` 匹配，否则 401。
- 绑定值优先级：
  1. `x-public-nonce`：新前端每个标签页生成的随机 nonce（`sessionStorage`，刷新保留、换 tab 重新生成）；
  2. 请求体 `nonce`：非浏览器客户端可显式传；
  3. `x-client-id`：旧页面回退（http 拦截器一直会带），避免升级瞬间把所有老访客锁死。
- 旧 token 没有 `n`，升级后会被拒绝；前端 `hasToken()` 发现 token 没有对应 nonce 会清掉并重新验证。

新前端流程：

1. `usePublicAccess.onAltchaVerified()` 先生成/读取 `public-nonce:<orgId>`；
2. `http.ts` 对 `/org/public/*` 自动带 `x-public-nonce`；
3. `POST /access` 读取 nonce，签发带 `n` 的 token；
4. 后续所有公示接口带 `x-public-token` + `x-public-nonce`，后端同时校验签名、组织、TTL、nonce。

### 1.2 per-token 限流

在原有 **per-IP** 限流之外，`publicAccessGuard` 对有效 token 再做一次独立窗口：

- key：`pubt:` + `sha256(token)` 前 32 位（不把原始 token 写进 DB）；
- 默认：**120 次/分钟/token**；
- 设置项：`public_token_rate_limit`（10-600，默认 120，环境变量 `PUBLIC_TOKEN_RATE_LIMIT`）；
- 超出返回 **429**；
- 所有公开接口（stats/members/logs/member/categories/alerts/export/log detail）统一经过 `await publicAccessGuard`；
- 设置值进程内缓存 30 秒，避免每个请求查一次 Config 表。

效果：

- 一个 token 被多人共享时，所有人共用一个 120/min 桶；
- 轮换 token 需要重新过 ALTCHA，且 access 端点本身有 per-IP 60/5min 限制；
- 另一个 token 有自己的桶，不会互相影响。

### 1.3 旧页面兼容

- 旧页面没有 `x-public-nonce`，但 http 拦截器一直带 `x-client-id`；access 端点回退用 client-id 绑定。
- 旧 token 没有 `n` → 401 → 旧页面走原有验证门 → access（带 client-id）→ 新 token（n=hash(client-id））→ 后续请求带 client-id → 通过。
- 因此不需要强制所有访客同时刷新；新页面用更强 nonce，旧页面用 client-id 兜底。

## 2. 测试

### 2.1 单元测试

```bash
cd backend
npm test   # 29/29
```

覆盖：

- 同一 nonce 通过，不同 nonce / 空 nonce / 不同组织拒绝；
- token 里只有 nonce 摘要，不含原 nonce；
- 篡改签名拒绝；
- 绑定值格式校验；
- `x-public-nonce` 优先于 `x-client-id`；
- 缺少绑定值时签发抛错。

### 2.2 本地 nonce 头

浏览器登录公示页（token+nonce 存在）后，在 DevTools Network 看 `/org/public/*` 请求：

```text
x-public-token: ...
x-public-nonce: <sessionStorage public-nonce:orgId>
```

也可用 Playwright 断言：本地 mock 页面请求都带 `x-public-nonce`（已验证）。

### 2.3 本地 per-token 限流

把设置改成 10 便于验证：

```bash
# 管理端设置 public_token_rate_limit=10，或
PUBLIC_TOKEN_RATE_LIMIT=10
```

用同一个 token 连续请求 11 次：

```bash
for i in $(seq 1 11); do
  curl -s -o /dev/null -w "%{http_code}\n" \
    -H "x-public-token: $TOKEN" \
    -H "x-public-nonce: $NONCE" \
    http://localhost:3000/api/org/public/$ORG
done
# 前 10 次 200，第 11 次 429
```

换另一个 token（重新验证）应重新从 200 开始。

本轮已用临时 PostgreSQL 做过集成验证（不提交测试脚本）：

- 同一 token 前 10 次 200，第 11/12 次 429；
- 同一 token 换 nonce：401；
- 另一个 token 首次：200（独立桶）。

### 2.4 本地 token 复制

- 只复制 `x-public-token` 到另一个 context/浏览器，不带 nonce：**401**；
- 复制 token + 同一 nonce：**200**，但和原客户端共享同一个 per-token 桶；
- 旧客户端只带 `x-client-id`：如果 token 是用 client-id 签发的，则 200；这是兼容路径。

### 2.5 远程安全验证

生产只做轻量检查，不压测/不爆破：

```bash
# 挑战参数（当前线上 SHA-256 / cost=10 / keyPrefix=0000）
curl -s 'https://sc-edu.qestudio.org/api/altcha/challenge?org=<orgId>'

# 无 token
curl -s -o /dev/null -w '%{http_code}\n' \
  'https://sc-edu.qestudio.org/api/org/public/<orgId>'
# 401
```

浏览器完成一次验证后，只复制 token、不带 nonce 请求：401；带 token+nonce：200。

## 3. 实测结果（本轮）

- 后端单测 **29/29**；
- 临时 PostgreSQL 集成：
  `statuses: [200,200,200,200,200,200,200,200,200,200,429,429]`，
  `wrongBinding: 401`，
  `otherTokenFirst: 200`；
- 浏览器 nonce 头已在本地 Playwright 验证：`x-public-nonce` 出现在 `/org/public/*` 请求；
- 生产线上仍是旧版后端，**未部署本轮 nonce/限流**；以上是本地验证。

## 4. 兼容/部署

- **旧 token 全部失效**：升级后带 `n` 才通过；页面会自动重新验证，不需要手动清 localStorage。
- **旧页面**：access 用 `x-client-id` 回退；后续请求也带 client-id，可继续使用。
- **新页面**：nonce 在 `sessionStorage`；关 tab 丢失，token 也丢失，重新验证即可。
- **混合版本窗口**：旧后端不校验 nonce，会签发无 `n` token；新后端上线后这些 token 失效，重新验证。建议后端和前端一起发，或接受一次重验。
- 生产 `SESSION_SECRET`、`ALTCHA_HMAC_KEY` 必须显式配置；缺失时生产 fail-closed（token 签发/验证会失败），不要用 dev 的 fail-open。

## 5. 仍未解决/边界

1. **nonce 不是秘密**：如果攻击者同时拿到 token 和 nonce，仍可共享；per-token 限流只能限制总量，不能阻止。
2. **ALTCHA 不是身份认证**：确定性的攻击者仍可花约 4 秒（桌面）解一次挑战；30 分钟 token 内可读公开详情。
3. **详细数据**（备注/快照/导出）本质仍是“解一次挑战即可看”；如果敏感，必须加组织访问密码或登录限制。
4. **per-token 限流 fail-open**：DB 故障时 `hit` 放行（与现有 per-IP 一致），可用性优先。
5. **token TTL 仍 30 分钟**；需要更短可调 `public_verify_ttl_min`（5-1440）。
6. **旧客户端回退 client-id**：client-id 是 localStorage 稳定值，复制 token+client-id 仍可共享；新页面 nonce 更强。
