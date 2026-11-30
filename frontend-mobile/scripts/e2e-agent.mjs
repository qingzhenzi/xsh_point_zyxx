/**
 * 移动端本机助手 E2E（需要后端 + 移动端 dev server + 已 seed 的本地库）。
 *
 * 运行：
 *   cd backend && npm run dev
 *   cd frontend-mobile && npm run dev -- --port 5174
 *   cd frontend-mobile && node scripts/e2e-agent.mjs
 *
 * 环境变量：
 *   BASE_URL  默认 http://localhost:5174
 *   EMAIL     默认 admin@example.com
 *   PASSWORD  默认 admin123
 *   OCR_IMAGE 可选，一张包含“姓名 + 分值”的图片；不传则跳过图片链路
 */
import { chromium } from "playwright";
import fs from "node:fs";

const BASE = process.env.BASE_URL || "http://localhost:5174";
const EMAIL = process.env.EMAIL || "admin@example.com";
const PASSWORD = process.env.PASSWORD || "admin123";
const OCR_IMAGE = process.env.OCR_IMAGE || "";

const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok, detail });
  console.log(`${ok ? "✅" : "❌"} ${name}${detail ? ` — ${detail}` : ""}`);
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  locale: "zh-CN",
  timezoneId: "Asia/Shanghai",
  isMobile: true,
  hasTouch: true,
});
const page = await context.newPage();
page.on("pageerror", (e) => console.log("PAGEERROR>", String(e?.message ?? e)));
page.on("console", (m) => {
  if (m.type() === "error") console.log("CONSOLE-ERR>", m.text());
});

async function login() {
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 20000 });
  await page.waitForTimeout(1500);
  const altcha = page.locator(".altcha-checkbox").first();
  if (await altcha.count()) {
    await altcha.click({ force: true });
    await page.waitForSelector('.altcha[data-state="verified"]', { timeout: 20000 });
  }
  await page.getByPlaceholder("邮箱").fill(EMAIL);
  await page.getByPlaceholder("密码").fill(PASSWORD);
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForURL("**/home", { timeout: 15000 });
  await page.waitForTimeout(1200);
}

async function sendText(text) {
  const input = page.locator("textarea.composer-input");
  await input.fill(text);
  await page.locator(".send-btn").click();
  await page.waitForTimeout(300);
}

// 1. 默认页面不显示 AI UI
await login();
check("登录进入首页", page.url().includes("/home"));
check("默认首页没有 AI 悬浮球", (await page.locator(".agent-dock-ball").count()) === 0);
check("默认首页没有 AI 入口", !(await page.locator(".page").innerText()).includes("本机助手"));
check("首页底部 TabBar 可见", (await page.locator(".van-tabbar").count()) === 1);

// 2. 只有访问 /ai 才启用 AI UI
await page.goto(`${BASE}/ai`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(900);
check("/ai 打开 AI UI", (await page.locator(".agent-page").count()) === 1);
check("/ai 标题", (await page.locator(".head-title").innerText()) === "本机助手");
check("/ai 隐藏页面 TabBar", (await page.locator(".van-tabbar").count()) === 0);
check("/ai 不显示悬浮球", (await page.locator(".agent-dock-ball").count()) === 0);
const capText = await page.locator(".cap-detail").innerText().catch(() => "");
console.log("   本机能力:", capText.replace(/\s+/g, " "));
await page.screenshot({ path: "/tmp/agent-e2e-empty.png" });

// 3. 文本指令 → 确认卡 → 执行
await sendText("给张三加5分");
const plan = page.locator(".plan-card").last();
await plan.waitFor({ state: "visible", timeout: 15000 });
const planText = (await plan.innerText()).replace(/\s+/g, " ");
check("生成积分确认卡", planText.includes("积分调整") && planText.includes("张三"), planText.slice(0, 120));
check("确认卡带“待确认”", planText.includes("待确认"));
check("确认卡有确认按钮", (await plan.getByRole("button", { name: "确认执行" }).count()) === 1);
const beforeResult = await page.locator(".msg.assistant .plan-result").count();
check("确认前没有执行结果", beforeResult === 0);
await plan.getByRole("button", { name: "确认执行" }).click();
await page.waitForTimeout(2500);
const afterCard = page.locator(".plan-card").last();
const afterText = (await afterCard.innerText()).replace(/\s+/g, " ");
check("确认后才执行并显示结果", afterText.includes("已完成") && /余额/.test(afterText), afterText.slice(-160));
await page.screenshot({ path: "/tmp/agent-e2e-confirmed.png" });

// 4. 查询链路
await sendText("张三有多少分");
await page.waitForTimeout(1800);
const lastAssistant = page.locator(".msg.assistant .msg-text").last();
const queryReply = (await lastAssistant.innerText().catch(() => "")).replace(/\s+/g, " ");
check("查询成员积分", /张三/.test(queryReply) && /分/.test(queryReply), queryReply.slice(0, 100));

// 5. 图片 OCR 链路（可选）
if (OCR_IMAGE && fs.existsSync(OCR_IMAGE)) {
  const fileInput = page.locator('input[type="file"]').last();
  await fileInput.setInputFiles(OCR_IMAGE);
  await page.waitForTimeout(800);
  check("图片已加入待发送区", (await page.locator(".file-thumb").count()) >= 1);
  const planCountBefore = await page.locator(".plan-card").count();
  await page.locator(".composer-input").fill("");
  await page.locator(".send-btn").click();
  // OCR 首次需要加载 worker/字库（本机资源），等待新确认卡出现而不是误取旧卡
  await page.waitForFunction(
    (n) => document.querySelectorAll(".plan-card").length > n,
    planCountBefore,
    { timeout: 90000 }
  );
  const imagePlan = page.locator(".plan-card").last();
  const imageText = (await imagePlan.innerText()).replace(/\s+/g, " ");
  check("图片 OCR 生成确认卡", imageText.includes("积分调整") && /李四|王五/.test(imageText), imageText.slice(0, 160));
  const lastMsg = (await page.locator(".msg.assistant").last().innerText()).replace(/\s+/g, " ");
  check("图片方案标注本机 OCR 误差提示", imageText.includes("误差") || lastMsg.includes("OCR"));
  await imagePlan.getByRole("button", { name: "确认执行" }).click();
  await page.waitForTimeout(300);
  const batchDialog = page.locator(".van-dialog");
  check("批量方案弹出具体确认", (await batchDialog.count()) === 1);
  const dialogText = (await batchDialog.innerText()).replace(/\s+/g, " ");
  check("批量确认包含人数与合计", dialogText.includes("2 位成员") && dialogText.includes("合计"), dialogText.slice(0, 140));
  await page.locator(".van-dialog__confirm").click();
  await page.waitForTimeout(2500);
  const imageAfter = (await page.locator(".plan-card").last().innerText()).replace(/\s+/g, " ");
  check("图片方案确认后执行", imageAfter.includes("已完成") && /余额/.test(imageAfter), imageAfter.slice(-160));
  await page.screenshot({ path: "/tmp/agent-e2e-ocr.png" });
} else {
  console.log("⏭️  跳过图片链路（未提供 OCR_IMAGE）");
}

// 6. 待确认横幅 + 刷新后仍可见（确认卡状态持久化）
await sendText("给张三加1分");
const pendingPlan = page.locator(".plan-card").last();
await pendingPlan.waitFor({ state: "visible", timeout: 15000 });
check("显示待确认横幅", (await page.locator(".pending-banner").innerText()).includes("待你确认"));
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForTimeout(1200);
check("刷新 /ai 后确认卡仍可见", (await page.locator(".plan-card").count()) >= 1);
check("刷新后待确认横幅仍可见", (await page.locator(".pending-banner").count()) === 1);
const reopenPlan = page.locator(".plan-card").last();
await reopenPlan.getByRole("button", { name: "取消" }).click();
await page.waitForTimeout(400);
check("取消后待确认横幅消失", (await page.locator(".pending-banner").count()) === 0);

// 7. /assistant 兼容重定向到 /ai
await page.goto(`${BASE}/assistant`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(900);
check("/assistant 重定向到 /ai", page.url().includes("/ai"));
check("重定向后 AI UI 可用", (await page.locator(".agent-page").count()) === 1);

// 8. 模型设置页从 /ai 的齿轮进入
await page.locator('.agent-header button[aria-label="AI 模型设置"]').click();
await page.waitForTimeout(900);
check("模型设置页打开", (await page.locator(".settings-page").count()) === 1);
check("模型设置页有运行模式", (await page.locator(".settings-page").innerText()).includes("自动（推荐）"));
check("模型设置页有语音输入说明", (await page.locator(".settings-page").innerText()).includes("浏览器原生"));

const failed = results.filter((r) => !r.ok);
console.log(`\n结果：${results.length - failed.length}/${results.length} 通过`);
await browser.close();
process.exit(failed.length ? 1 : 0);
