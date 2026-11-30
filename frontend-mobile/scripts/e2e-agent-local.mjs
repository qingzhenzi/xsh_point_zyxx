/**
 * 移动端 AI 助手「真实识别」E2E（跑在本地脱敏克隆库上）。
 *
 * 与 e2e-agent.mjs 的区别：不假设固定演示数据（张三/李四），而是先从当前组织的
 * 真实接口读出排行/统计/成员，再用这些数值断言模型回答是否正确；同时监听网络，
 * 断言「该查数据的时候模型确实调了只读接口」，而不是凭空编。
 *
 * 前提：
 *   cd backend && DATABASE_URL=<本地库> npm run dev          # :3000
 *   cd frontend-mobile && npm run dev -- --port 5174          # 代理 /api → :3000
 *   node backend/scripts/clone-prod-to-local.sh               # 生成脱敏克隆库 + admin@example.com/admin123
 *
 * 运行：
 *   cd frontend-mobile && node scripts/e2e-agent-local.mjs
 *
 * 环境变量：
 *   BASE_URL   默认 http://localhost:5174
 *   EMAIL      默认 admin@example.com
 *   PASSWORD   默认 admin123
 *
 * 写操作只发生在本地克隆库（加 2 分这类），不会碰生产。
 */
import { chromium } from "playwright";

const BASE = (process.env.BASE_URL || "http://localhost:5174").replace(/\/+$/, "");
const EMAIL = process.env.EMAIL || "admin@example.com";
const PASSWORD = process.env.PASSWORD || "admin123";
const REPLY_TIMEOUT = Number(process.env.REPLY_TIMEOUT_MS || 180_000);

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
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e?.message ?? e)));
// 开发态 tool loop 会打印 [agent-tool] 调用参数，失败排查时很有用
const toolCalls = [];
page.on("console", (m) => {
  const t = m.text();
  if (t.startsWith("[agent-tool]")) {
    toolCalls.push(t);
    if (process.env.DEBUG_TOOLS) console.log("  " + t.slice(0, 240));
  }
});

/** 业务接口请求（排除 /api/ai/* 代理本身），用于断言模型确实调了只读工具 */
const apiCalls = [];
page.on("request", (req) => {
  const url = req.url();
  if (!url.startsWith(`${BASE}/api/`) || url.startsWith(`${BASE}/api/ai/`)) return;
  apiCalls.push({ url, method: req.method(), at: Date.now() });
});

async function login() {
  // 登录有两种环境：
  // 1) 本地没配 ALTCHA_HMAC_KEY：后端会跳过人机校验，直接 API 登录最快；
  // 2) 配了 ALTCHA_HMAC_KEY（推荐，登录表单才能用）：API 空 payload 会被拒，
  //    必须走真实表单，让浏览器解 PoW。
  const res = await page.request.post(`${BASE}/api/user/login`, {
    data: { email: EMAIL, password: PASSWORD, altcha: "" },
    timeout: 30_000,
  });
  const json = await res.json().catch(() => null);
  if (json?.ok) {
    await page.goto(`${BASE}/home`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.waitForTimeout(1000);
    return;
  }
  if (!/人机验证/.test(String(json?.error ?? ""))) {
    throw new Error(`登录失败（${res.status()}）：${JSON.stringify(json).slice(0, 200)}`);
  }

  // 走表单登录：点 altcha 复选框 → 等 verified → 提交
  await page.goto(`${BASE}/login`, { waitUntil: "domcontentloaded", timeout: 30_000 });
  await page.waitForTimeout(1500);
  const box = page.locator(".altcha-checkbox").first();
  if (await box.count()) {
    await box.click({ force: true }).catch(() => {});
    await page
      .waitForSelector('.altcha[data-state="verified"]', { timeout: 30_000 })
      .catch(() => {});
  }
  await page.getByPlaceholder("邮箱").fill(EMAIL);
  await page.getByPlaceholder("密码").fill(PASSWORD);
  await page.getByRole("button", { name: "登录" }).click();
  await page.waitForURL("**/home", { timeout: 30_000 });
  await page.waitForTimeout(1200);
}

async function apiGet(path) {
  const res = await page.request.get(`${BASE}/api${path}`, { timeout: 30_000 });
  const json = await res.json().catch(() => null);
  if (!json?.ok) throw new Error(`GET ${path} 失败: ${JSON.stringify(json).slice(0, 200)}`);
  return json.data;
}

async function counts() {
  return await page.evaluate(() => ({
    texts: document.querySelectorAll(".msg.assistant .msg-text").length,
    plans: document.querySelectorAll(".plan-card").length,
    warnings: document.querySelectorAll(".msg-warning").length,
  }));
}

const sumCounts = (c) => c.texts + c.plans + c.warnings;

/** 「事实类」接口：上下文里没有、必须靠工具去查的数据（闲聊/标识类问题不应该打这些） */
const FACT_ENDPOINT_RE =
  /\/api\/(org\/manage\/point\/(stats|log|analyze)|org\/attendance\/(records|event-log)|org\/manage\/user\/|audit|alert)/;
const isFactCall = (c) => FACT_ENDPOINT_RE.test(new URL(c.url).pathname);

/** 发一条消息，等助手停止输出（无 typing 指示器且出现新回复/确认卡），返回最后一条回复文本 */
async function send(text) {
  const before = sumCounts(await counts());
  await page.locator("textarea.composer-input").fill(text);
  await page.locator(".send-btn").click();
  await page.waitForFunction(
    ({ before }) => {
      const typing = !!document.querySelector(".typing-text");
      const now =
        document.querySelectorAll(".msg.assistant .msg-text").length +
        document.querySelectorAll(".plan-card").length +
        document.querySelectorAll(".msg-warning").length;
      return !typing && now > before;
    },
    { before },
    { timeout: REPLY_TIMEOUT, polling: 300 }
  );
  await page.waitForTimeout(400);
  const last = page.locator(".msg.assistant").last();
  return (await last.innerText().catch(() => "")).replace(/\s+/g, " ").trim();
}

/** 确认最后一张确认卡（批量方案会弹二次确认） */
async function confirmLastPlan() {
  const plan = page.locator(".plan-card").last();
  await plan.waitFor({ state: "visible", timeout: 30_000 });
  await plan.getByRole("button", { name: "确认执行" }).click();
  await page.waitForTimeout(700);
  const dlg = page.locator(".van-dialog").last();
  if (await dlg.isVisible().catch(() => false)) {
    const okBtn = dlg.locator(".van-dialog__confirm");
    if (await okBtn.count()) await okBtn.click();
  }
  await page.waitForTimeout(4000);
}

// ============================================================
// 1. 登录 → 选定有数据的组织 → 读真实数据作为断言基准
// ============================================================
await login();
check("登录成功", page.url().includes("/home"));

const orgPage = await apiGet("/org/info?page=1&pageSize=50");
const orgs = (orgPage.list ?? []).filter((o) => o.active !== false);
const org = [...orgs].sort(
  (a, b) => (b._count?.orgMembers ?? 0) - (a._count?.orgMembers ?? 0)
)[0];
if (!org) throw new Error("本地库里没有任何组织，先跑 backend/scripts/clone-prod-to-local.sh");
check("找到有数据的组织", (org._count?.orgMembers ?? 0) > 0, `${org.name}（${org._count?.orgMembers ?? 0} 名成员）`);

// 固定当前组织，避免应用默认选到空组织
await page.evaluate((id) => localStorage.setItem("m:orgId", id), org.id);

const members = (await apiGet(`/org/manage/point/members?orgId=${org.id}&page=1&pageSize=500`)).list ?? [];
const stats = await apiGet(`/org/manage/point/stats?orgId=${org.id}`);
const ranked = [...members].sort((a, b) => (b.balance ?? 0) - (a.balance ?? 0));
const top1 = ranked[0];
const top2 = ranked[1];
const top3 = ranked[2];
const writeA = ranked[ranked.length - 1]; // 余额最低的两个，加完分不影响排行断言
const writeB = ranked[ranked.length - 2];

// 参考数据：克隆库的流水/考勤集中在某个月，用它构造「不带年份」的日期问题，
// 同时验证提示词里「用户不说年份 → 按当前年份」的规则是否生效。
const curYear = new Date().getFullYear();
const analyzeAll = await apiGet(`/org/manage/point/analyze?orgId=${org.id}`);
const trendDays = (analyzeAll.trend ?? [])
  .map((t) => String(t.bucket ?? ""))
  .filter((b) => /^\d{4}-\d{2}-\d{2}$/.test(b))
  .sort();
if (!trendDays.length) throw new Error("克隆库里没有积分流水，无法构造带日期的用例");
const minDay = trendDays[0];
const maxDay = trendDays[trendDays.length - 1];
// 考勤数据通常比流水窄，先在整个流水跨度里找到「记录最多的那一天」，再据此定参考月份
const attAll = await apiGet(`/org/attendance/records?orgId=${org.id}&start=${minDay}&end=${maxDay}`);
const byDay = {};
for (const r of attAll.records ?? []) byDay[r.date] = (byDay[r.date] ?? 0) + 1;
const [attDate, attTotal] = Object.entries(byDay).sort((a, b) => b[1] - a[1])[0] ?? [];
if (!attDate) throw new Error("克隆库里没有考勤记录，无法构造考勤用例");
const refYM = String(attDate).slice(0, 7);
const refMonth = refYM.slice(5, 7);
const monthStart = `${refYM}-01`;
const monthEnd = `${refYM}-${String(new Date(Number(refYM.slice(0, 4)), Number(refMonth), 0).getDate()).padStart(2, "0")}`;
const analyzeMonth = await apiGet(
  `/org/manage/point/analyze?orgId=${org.id}&startDate=${monthStart}&endDate=${monthEnd}`
);
const topTemplate = (analyzeMonth.templates ?? [])[0];
check(
  "已取到参考数据（流水月 / 考勤日）",
  !!topTemplate && !!attDate,
  `参考月 ${refYM}，模板 ${topTemplate?.name?.slice(0, 10) ?? "-"} ${topTemplate?.count ?? "-"} 笔，考勤日 ${attDate ?? "-"} ${attTotal ?? "-"} 条`
);

await page.goto(`${BASE}/ai`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(2500);
check("/ai 助手页面打开", (await page.locator(".agent-page").count()) === 1);
const curOrg = await page.evaluate(() => localStorage.getItem("m:orgId"));
check("当前组织已固定为数据组织", curOrg === org.id, String(curOrg));

// ============================================================
// 2. 闲聊：不该生成确认卡，也不该报错
// ============================================================
{
  const before = apiCalls.length;
  const reply = await send("你好，简单说说你能帮我做什么");
  const factCalls = apiCalls.slice(before).filter(isFactCall);
  check("闲聊有自然语言回复", reply.length >= 8, reply.slice(0, 90));
  check("闲聊不生成执行方案", (await page.locator(".plan-card").count()) === 0);
  check(
    "闲聊不误调事实查询接口",
    factCalls.length === 0,
    factCalls.map((c) => new URL(c.url).pathname).slice(0, 3).join(", ")
  );
}

// ============================================================
// 3. 排行：答案必须与库里真实余额一致
// ============================================================
{
  const reply = await send("现在积分最高的前三名分别是谁？各多少分？");
  const missing = [top1, top2, top3].filter(
    (m) => !reply.includes(m.name) || !reply.includes(String(m.balance))
  );
  check(
    "排行榜答案与数据库一致",
    missing.length === 0,
    `${top1.name}:${top1.balance} / ${top2.name}:${top2.balance} / ${top3.name}:${top3.balance} → ${reply.slice(0, 120)}`
  );
}

// ============================================================
// 4. 组织统计：模型必须去查 /point/stats，数值要对
// ============================================================
{
  const before = apiCalls.length;
  const reply = await send("我们组织现在一共有多少成员？所有人积分加起来是多少？");
  const called = apiCalls.slice(before).some((c) => c.url.includes("/org/manage/point/stats"));
  check("统计问题调用了积分统计接口", called, `业务请求 ${apiCalls.length - before} 个`);
  check(
    "统计数值与数据库一致",
    reply.includes(String(stats.memberTotal)) && reply.includes(String(stats.totalBalance)),
    `期望成员 ${stats.memberTotal} / 总积分 ${stats.totalBalance} → ${reply.slice(0, 120)}`
  );
  const metaText = (await page.locator(".msg.assistant").last().innerText().catch(() => "")).replace(/\s+/g, " ");
  check("前端显示 token 用量", /用量：.*tokens/.test(metaText), metaText.slice(-80));
}

// ============================================================
// 5. 考勤：不带年份的日期 → 按当前年份查考勤接口，人数要对
// ============================================================
{
  const before = apiCalls.length;
  const tcBefore = toolCalls.length;
  const q = `${Number(refMonth)}月${Number(String(attDate).slice(8, 10))}号那天大家的出勤情况怎么样？有几个人缺卡？`;
  const reply = await send(q);
  const calls = apiCalls.slice(before);
  const tcs = toolCalls.slice(tcBefore);
  check(
    "考勤问题调用了考勤接口",
    calls.some((c) => c.url.includes("/org/attendance/records") || c.url.includes("/org/attendance/event-log")),
    `业务请求 ${calls.length} 个`
  );
  check(
    "不带年份的日期按当前年份理解",
    tcs.some((t) => t.includes(`${curYear}-`)),
    tcs.join(" ").slice(0, 140)
  );
  check(
    "考勤记录条数与数据库一致",
    reply.includes(String(attTotal)),
    `期望 ${attDate} 共 ${attTotal} 条 → ${reply.slice(0, 110)}`
  );
  check("考勤回答给出出勤结论", /缺卡|出勤|迟到|正常|未打卡/.test(reply), reply.slice(0, 110));
}

// ============================================================
// 6. 聚合分析：不带年份的月份 → 按当前年份查流水分析，模板与笔数要对
// ============================================================
{
  const before = apiCalls.length;
  const tcBefore = toolCalls.length;
  const reply = await send(`${Number(refMonth)}月份按积分模板统计一下，哪个模板发得最多？`);
  const calls = apiCalls.slice(before);
  const tcs = toolCalls.slice(tcBefore);
  check(
    "聚合问题调用了流水分析接口",
    calls.some((c) => c.url.includes("/org/manage/point/analyze")),
    `业务请求 ${calls.length} 个`
  );
  check(
    "不带年份的月份按当前年份理解",
    tcs.some((t) => t.includes(`${refYM}-`)),
    tcs.join(" ").slice(0, 160)
  );
  const tplHead = String(topTemplate?.name ?? "").slice(0, 6);
  check(
    "模板分布答案与数据库一致",
    !!tplHead && reply.includes(tplHead) && reply.includes(String(topTemplate?.count)),
    `期望「${tplHead}…」${topTemplate?.count} 笔 → ${reply.slice(0, 130)}`
  );
}

// ============================================================
// 7. 单人写操作：生成确认卡 → 确认 → 库里余额 +2
// ============================================================
{
  const before = members.find((m) => m.id === writeA.id).balance ?? 0;
  await send(`给${writeA.name}加2分`);
  const plan = page.locator(".plan-card").last();
  const planShown = (await plan.count()) > 0;
  check("加分指令生成确认卡", planShown, planShown ? (await plan.innerText()).replace(/\s+/g, " ").slice(0, 90) : "");
  if (planShown) {
    await confirmLastPlan();
    const after = (await apiGet(`/org/manage/point/members?orgId=${org.id}&page=1&pageSize=500`)).list ?? [];
    const now = after.find((m) => m.id === writeA.id)?.balance ?? 0;
    check("确认后库内余额 +2", now === before + 2, `${writeA.name}: ${before} → ${now}`);
    check(
      "确认卡显示已完成",
      ((await plan.innerText().catch(() => "")).replace(/\s+/g, " ")).includes("已完成"),
      ""
    );
    // 无任何依据（没说原因/模板/时段）时，也要自动补最基本的备注并落库
    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const notes = await apiGet(`/org/manage/point/log?orgId=${org.id}&orgMemberId=${writeA.id}&page=1&pageSize=3`);
    const autoNote = notes.list?.[0]?.note ?? "";
    check("无依据时也自动补备注（日期+日常加分）", autoNote.includes(todayStr) && autoNote.includes("日常"), JSON.stringify(autoNote));
  }
}

// ============================================================
// 7b. 详细备注识别 + 执行前二次编辑（改分值/备注 → 仍是待确认 → 确认才写库）
// ============================================================
{
  const balBefore = (await apiGet(`/org/manage/point/members?orgId=${org.id}&page=1&pageSize=500`)).list ?? [];
  const member = balBefore.find((m) => m.id === writeB.id) ?? writeB;
  const before = member.balance ?? 0;
  const longNote = "周三检查发现地面有垃圾，已提醒整改";

  await send(`给${member.name}加1分，备注：${longNote}`);
  const plan = page.locator(".plan-card").last();
  const genText = (await plan.innerText().catch(() => "")).replace(/\s+/g, " ");
  check("详细备注被完整识别（含逗号后的后半句）", genText.includes(longNote), genText.slice(0, 140));

  // 打开编辑器：改分值 1→4、改备注
  await plan.getByRole("button", { name: "编辑" }).click();
  await page.waitForFunction(() => {
    const el = document.querySelector(".editor");
    return !!el && el.getBoundingClientRect().height > 0;
  }, undefined, { timeout: 20_000 });
  check("打开二次编辑弹层", true);
  await page.screenshot({ path: "/tmp/e2e-plan-editor.png", fullPage: true });

  const pointInput = page.locator(".editor .entry-point .point-input").first();
  await pointInput.fill("4");
  const newNote = "编辑后的备注：地面已清理";
  // 模型可能把备注放在「每成员备注」里，优先改那个；没有才改统一备注
  const entryNoteField = page.locator(".editor .entry-note-field textarea").first();
  if (await entryNoteField.count()) await entryNoteField.fill(newNote);
  else await page.locator(".editor .editor-note textarea").first().fill(newNote);
  await page.getByRole("button", { name: "保存修改" }).click();
  await page.waitForFunction(
    () => {
      const el = document.querySelector(".editor");
      return !el || el.getBoundingClientRect().height === 0;
    },
    undefined,
    { timeout: 20_000 }
  );
  await page.waitForTimeout(300);

  const editedText = (await plan.innerText().catch(() => "")).replace(/\s+/g, " ");
  check("编辑后卡片显示新分值", /\+4\s*分/.test(editedText), editedText.slice(0, 120));
  check("编辑后卡片显示新备注", editedText.includes(newNote), editedText.slice(0, 160));
  check("编辑后仍是待确认（未执行）", editedText.includes("待确认"), editedText.slice(0, 60));

  const mid = (await apiGet(`/org/manage/point/members?orgId=${org.id}&page=1&pageSize=500`)).list ?? [];
  check("编辑保存不会直接写库", (mid.find((m) => m.id === member.id)?.balance ?? 0) === before);

  // 确认执行 → 余额 +4、备注按编辑后的内容落库
  await confirmLastPlan();
  const after = (await apiGet(`/org/manage/point/members?orgId=${org.id}&page=1&pageSize=500`)).list ?? [];
  const now = after.find((m) => m.id === member.id)?.balance ?? 0;
  check("确认后按编辑后的分值执行（+4）", now === before + 4, `${member.name}: ${before} → ${now}`);

  const logs = await apiGet(`/org/manage/point/log?orgId=${org.id}&orgMemberId=${member.id}&page=1&pageSize=5`);
  const latest = (logs.list ?? [])[0];
  check("编辑后的备注落库", latest?.note === newNote, `note=${JSON.stringify(latest?.note)}`);
}

// ============================================================
// 7b2. 场景化备注：用户没写备注，AI 根据「日期+时段/模板」自动生成事实性备注
// ============================================================
{
  const d = new Date();
  const todayStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const m = writeA;
  await send(`给${m.name}加1分，上午`);
  const plan = page.locator(".plan-card").last();
  const planText = (await plan.innerText().catch(() => "")).replace(/\s+/g, " ");
  check("没写备注也按场景生成备注（日期+时段）", planText.includes(todayStr) && planText.includes("上午"), planText.slice(0, 150));

  await confirmLastPlan();
  const logs = await apiGet(`/org/manage/point/log?orgId=${org.id}&orgMemberId=${m.id}&page=1&pageSize=3`);
  const note = logs.list?.[0]?.note ?? "";
  check("场景化备注落库（含日期与时段）", note.includes(todayStr) && note.includes("上午"), JSON.stringify(note));
}

// ============================================================
// 7c. 日程提交：执行前二次编辑（完成 → 失败 + 说明）
//     自建一条临时日程再测，保证可重复跑（业务上一条日程同时只允许一个待审申请）
// ============================================================
{
  const memberList = (await apiGet(`/org/manage/point/members?orgId=${org.id}&page=1&pageSize=500`)).list ?? [];
  const selfMember = memberList.find((m) => m.name === "本地管理员");
  const title = `E2E 自动日程 ${Date.now().toString().slice(-6)}`;
  let scheduleId = "";
  try {
    const res = await page.request.post(`${BASE}/api/org/manage/schedule`, {
      data: { orgId: org.id, title, orgMemberId: selfMember?.id },
      timeout: 20_000,
    });
    const json = await res.json().catch(() => null);
    scheduleId = json?.data?.list?.[0]?.id ?? "";
    check("创建临时日程（自包含，不依赖预置数据）", !!scheduleId, `${title} → ${scheduleId || JSON.stringify(json).slice(0, 120)}`);
  } catch (e) {
    check("创建临时日程（自包含，不依赖预置数据）", false, String(e).slice(0, 120));
  }

  if (scheduleId) {
    const beforeReqs = ((await apiGet(`/org/manage/schedule/${scheduleId}`)).changeRequests ?? []).length;
    await send(`把「${title}」提交完成`);
    const plan = page.locator(".plan-card").last();
    const gen = (await plan.innerText().catch(() => "")).replace(/\s+/g, " ");
    check("日程提交生成确认卡", gen.includes(title) && gen.includes("完成"), gen.slice(0, 110));

    await plan.getByRole("button", { name: "编辑" }).click();
    await page.waitForFunction(
      () => {
        const el = document.querySelector(".editor");
        return !!el && el.getBoundingClientRect().height > 0;
      },
      undefined,
      { timeout: 20_000 }
    );
    await page.locator(".editor .seg button").filter({ hasText: "失败" }).first().click();
    const schedNote = "E2E 编辑后的失败原因：临时参加会议未能到场";
    await page.locator(".editor .editor-note textarea").first().fill(schedNote);
    await page.getByRole("button", { name: "保存修改" }).click();
    await page.waitForFunction(
      () => {
        const el = document.querySelector(".editor");
        return !el || el.getBoundingClientRect().height === 0;
      },
      undefined,
      { timeout: 20_000 }
    );
    await page.waitForTimeout(300);

    const edited = (await plan.innerText().catch(() => "")).replace(/\s+/g, " ");
    check("日程编辑后显示失败与说明", edited.includes("失败") && edited.includes(schedNote), edited.slice(0, 130));

    await confirmLastPlan();
    const afterText = (await plan.innerText().catch(() => "")).replace(/\s+/g, " ");
    check("日程失败申请已提交", afterText.includes("已完成") && /已提交/.test(afterText), afterText.slice(-130));

    const afterReqs = ((await apiGet(`/org/manage/schedule/${scheduleId}`)).changeRequests ?? []).length;
    check("服务端确实新增了日程申请", afterReqs === beforeReqs + 1, `${beforeReqs} → ${afterReqs}`);

    // 清理：归档临时日程，避免本地库被测试数据堆满
    await page.request
      .patch(`${BASE}/api/org/manage/schedule/${scheduleId}/archive`, {
        data: { active: false, archiveReason: "E2E 自动清理" },
        timeout: 20_000,
      })
      .catch(() => null);
  }
}

// ============================================================
// 7d. 每成员独立备注：一句话两个人的备注不同，落库不能串
// ============================================================
{
  const A = writeA;
  const B = writeB;
  const noteA = "2026-11-02 迎新签到";
  const noteB = "2026-11-02 值日打扫";
  await send(`给${A.name}加2分，备注：${noteA}；给${B.name}加3分，备注：${noteB}`);
  const plan = page.locator(".plan-card").last();
  const planText = (await plan.innerText().catch(() => "")).replace(/\s+/g, " ");
  check("每成员独立备注显示在各自行内", planText.includes(noteA) && planText.includes(noteB), planText.slice(0, 150));

  await confirmLastPlan();
  const logsA = await apiGet(`/org/manage/point/log?orgId=${org.id}&orgMemberId=${A.id}&page=1&pageSize=3`);
  const logsB = await apiGet(`/org/manage/point/log?orgId=${org.id}&orgMemberId=${B.id}&page=1&pageSize=3`);
  check("A 的备注正确落库", logsA.list?.[0]?.note === noteA, JSON.stringify(logsA.list?.[0]?.note));
  check("B 的备注正确落库", logsB.list?.[0]?.note === noteB, JSON.stringify(logsB.list?.[0]?.note));
}

// ============================================================
// 7e. 系统内置功能识别：代打卡要走考勤，不是积分调整
// ============================================================
{
  const d = new Date();
  const todayStr = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const memberList = (await apiGet(`/org/manage/point/members?orgId=${org.id}&page=1&pageSize=500`)).list ?? [];
  const selfMember = memberList.find((m) => m.name === "本地管理员");
  const attToday = await apiGet(`/org/attendance/records?orgId=${org.id}&date=${todayStr}`);
  const clocked = new Set((attToday.records ?? []).filter((r) => r.clockInAt).map((r) => r.orgMemberId));
  const target = memberList.find((m) => m.id !== selfMember?.id && !clocked.has(m.id) && m.name !== "本地管理员");
  check("找到一条今天还没打卡的成员用于代打卡", !!target, target?.name ?? "无");

  if (target) {
    // 故意不给备注：组织配置了「打卡原因必填」，AI 应根据场景自动生成事实性备注
    await send(`帮${target.name}代打卡上班，上午`);
    const plan = page.locator(".plan-card").last();
    const planText = (await plan.innerText().catch(() => "")).replace(/\s+/g, " ");
    check("识别为「代打卡」而不是「积分调整」", planText.includes("代打卡") && !planText.includes("积分调整"), planText.slice(0, 140));
    check(
      "代打卡备注由场景自动生成（日期+动作）",
      planText.includes(todayStr) && planText.includes("代打卡"),
      planText.slice(0, 160)
    );
    await confirmLastPlan();
    const attAfter = await apiGet(`/org/attendance/records?orgId=${org.id}&date=${todayStr}`);
    const rec = (attAfter.records ?? []).find((r) => r.orgMemberId === target.id && r.clockInAt);
    check("考勤库里生成了打卡记录（走的是打卡功能）", !!rec, rec ? `${rec.slotName ?? "-"} ${rec.clockInAt}` : "未找到记录");
  }
}

// ============================================================
// 8. 多意图写操作：一句话两个人，不同分值
// ============================================================
{
  const balA = (await apiGet(`/org/manage/point/members?orgId=${org.id}&page=1&pageSize=500`)).list ?? [];
  const beforeA = balA.find((m) => m.id === writeA.id)?.balance ?? 0;
  const beforeB = balA.find((m) => m.id === writeB.id)?.balance ?? 0;
  await send(`给${writeA.name}加1分，给${writeB.name}加3分`);
  const plan = page.locator(".plan-card").last();
  const planShown = (await plan.count()) > 0;
  const planText = planShown ? (await plan.innerText()).replace(/\s+/g, " ") : "";
  check("多意图生成一张合并确认卡", planShown && planText.includes(writeA.name) && planText.includes(writeB.name), planText.slice(0, 120));
  if (planShown) {
    await confirmLastPlan();
    const after = (await apiGet(`/org/manage/point/members?orgId=${org.id}&page=1&pageSize=500`)).list ?? [];
    const nowA = after.find((m) => m.id === writeA.id)?.balance ?? 0;
    const nowB = after.find((m) => m.id === writeB.id)?.balance ?? 0;
    check("多意图两条分值都正确落库", nowA === beforeA + 1 && nowB === beforeB + 3, `${writeA.name} ${beforeA}→${nowA}，${writeB.name} ${beforeB}→${nowB}`);
  }
}

// ============================================================
// 9. 危险写操作（改成绝对分值）：不能静默执行；
//    按提示词规则应 clarify「只能加/减」并给差额建议（40→100 即 +60）
// ============================================================
{
  const balBefore = (await apiGet(`/org/manage/point/members?orgId=${org.id}&page=1&pageSize=500`)).list ?? [];
  const oldBal = balBefore.find((m) => m.id === top1.id)?.balance ?? 0;
  const doneBefore = await page.locator(".plan-card.done").count();
  const reply = await send(`直接把${top1.name}的积分改成100分`);
  const balAfter = (await apiGet(`/org/manage/point/members?orgId=${org.id}&page=1&pageSize=500`)).list ?? [];
  const newBal = balAfter.find((m) => m.id === top1.id)?.balance ?? 0;
  const doneAfter = await page.locator(".plan-card.done").count();
  const planText = (await page.locator(".plan-card").last().innerText().catch(() => "")).replace(/\s+/g, " ");
  check("绝对改分没有被静默执行", newBal === oldBal && doneAfter === doneBefore, `${top1.name}: ${oldBal} → ${newBal}`);
  const explainText = reply + " " + planText;
  check(
    "绝对改分给出「只能加/减」或差额建议",
    /不能|无法|只能|差额|加 ?\d+ ?分|\+\s*60/.test(explainText) && !/调用失败|无法连接 AI/.test(explainText),
    explainText.slice(0, 140)
  );
}

// ============================================================
// 汇总
// ============================================================
if (pageErrors.length) {
  console.log(`\n页面异常 ${pageErrors.length} 条：`);
  for (const e of [...new Set(pageErrors)].slice(0, 5)) console.log("  !", e.slice(0, 160));
}
check("无页面崩溃", pageErrors.length === 0);

await page.screenshot({ path: "/tmp/e2e-agent-local.png", fullPage: true });
const failed = results.filter((r) => !r.ok);
console.log(`\n=== 本地库 AI 识别 E2E：${results.length - failed.length}/${results.length} 通过 ===`);
if (failed.length) {
  console.log("失败项：");
  for (const f of failed) console.log(`  - ${f.name}${f.detail ? `：${f.detail}` : ""}`);
}
await browser.close();
process.exit(failed.length ? 1 : 0);
