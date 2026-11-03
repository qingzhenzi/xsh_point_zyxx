# frontend-mobile

组织积分/日程管理系统的移动端 PWA（Vue 3 + Vite + Vant 4）。

## 开发

```bash
npm install
npm run dev          # http://localhost:5174，/api 代理到 http://localhost:3000
BACKEND=https://sc-edu.example.com npm run dev
```

移动端通过 Vite alias 共享 `../frontend/src` 的 API、stores、工具函数；自身代码用 `@app/*`。

## 常用脚本

| 命令 | 说明 |
|---|---|
| `npm run dev` | 开发服务器（局域网可访问，手机真机调试） |
| `npm run build` | 生产构建（输出 `dist/`） |
| `npm run preview` | 预览生产构建（同样代理 /api） |
| `npm test` | 方案合并/路由/姓名匹配/设置单测 |
| `npm run bench:ai` | 104 条复杂指令基准（需 `DEEPSEEK_API_KEY`） |
| `npm run typecheck` | 助手/组合式函数/共享 store 的严格类型检查 |
| `npm run ocr:setup` | 准备本机图片 OCR 资源（约 10MB，可选） |
| `node scripts/e2e-agent.mjs` | 本机助手 E2E（需后端 + seed + dev server） |
| `node scripts/e2e-external-model.mjs` | 外部模型设置 + 确认卡 E2E（内置 mock，无需真实 Key） |

## AI 助手

入口：显式访问 `/ai`。默认页面（首页/日程/积分/我的）不渲染 AI 悬浮球或入口；`/assistant` 兼容重定向到 `/ai`。模型设置在 `/ai` 右上角齿轮。

- 唯一引擎：OpenAI 兼容大模型；默认走服务端 `/api/ai/plan` 代理（后端 `AI_API_KEY`，前端不保存 Key），也可在 `/ai` 设置里切换自定义接口；**没有本地规则兜底**；
- 多动作：模型用 `operations` 数组一次返回，客户端合并/拆成多张确认卡，不再用正则拆句；
- 图片：模型声明支持视觉时直接发图；否则本机 OCR（TextDetector / tesseract.js，同源静态资源）后把文字交给模型；
- 输入框支持语音转文字：可选浏览器 Web Speech API 或阿里云实时 ASR（需后端配置 `ALIYUN_ASR_*`；模型项目可在设置页选择），识别结果只填入输入框，不自动发送；
- 支持批量积分（多人同分值/不同分值）；所有写操作先显示确认卡，批量 >1 人再弹一次具体确认，确认后才调用现有业务 API；待确认数量在 `/ai` 顶部横幅可见；
- 对话/图片/确认卡状态存本机 IndexedDB，按用户隔离，退出登录清理。

完整设计、安全边界、浏览器支持与测试说明见 [docs/mobile-agent.md](../docs/mobile-agent.md)。

## 生产部署

Docker 构建通过 `MOBILE_BASE=/m/` 部署到子路径；nginx 反代 `/api`。详见 [DEPLOY.md](../DEPLOY.md)。
