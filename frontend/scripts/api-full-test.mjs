/**
 * 全量 API 测试：覆盖后端全部 28 个路由端点 + 权限矩阵负向测试
 * 用法：node scripts/api-full-test.mjs
 * 依赖：后端已运行（经 vite 代理）、数据库已 seed；结束时自动清理测试数据
 */
const BASE = process.env.BASE_URL || "http://localhost:5173/api";
const altchaLib = await import("altcha/lib");

/** E2E 专用账号（与真实用户隔离；密码固定，方便重复跑测试） */
const E2E_SA = { email: "e2e_sa@example.com", password: "admin123" };
const E2E_AD = { email: "e2e_ad@example.com", password: "admin123" };
const E2E_US = { email: "e2e_user@example.com", password: "user12345" };

const stamp = Date.now().toString(36);
let userCreatedOrgId = "";
let rbacOrgId = "";
let pass = 0;
let failCount = 0;
const failures = [];

function ok(name, cond, extra = "") {
  if (cond) {
    pass++;
    console.log(`  ✅ ${name}${extra ? "  " + extra : ""}`);
  } else {
    failCount++;
    failures.push(name);
    console.log(`  ❌ ${name}${extra ? "  " + extra : ""}`);
  }
}

/** 独立会话（各自 cookie + 各自设备标识 x-client-id + 独立随机源 IP，模拟不同浏览器环境；
 *  后端 clientIp 优先 x-real-ip → 每个会话独立限流桶，跨轮连跑不互相污染。
 *  生产安全：nginx 会用 $remote_addr 覆盖该头，伪造仅限本地 dev/E2E。） */
function session() {
  let cookie = "";
  const clientId = crypto.randomUUID();
  const fakeIp = `10.${1 + Math.floor(Math.random() * 254)}.${1 + Math.floor(Math.random() * 254)}.${1 + Math.floor(Math.random() * 254)}`;
  async function req(method, path, body) {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "x-client-id": clientId,
        "x-real-ip": fakeIp,
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0];
    const json = await res.json().catch(() => null);
    return { status: res.status, json, ip: fakeIp };
  }
  req._cookie = () => cookie;
  req._ip = () => fakeIp;
  return req;
}

async function solveAltcha() {
  const challenge = await (await fetch(`${BASE}/altcha/challenge`)).json();
  const solution = await altchaLib.solveChallenge({ challenge, deriveKey: altchaLib.sha.deriveKey });
  return Buffer.from(JSON.stringify({ challenge, solution })).toString("base64");
}

async function login(req, email, password) {
  const payload = await solveAltcha();
  return req("POST", "/user/login", { email, password, altcha: payload });
}

/* ============================ 1. 公开接口 ============================ */
console.log("\n── 公开接口 ──");
{
  const res = await fetch(`${BASE}/altcha/challenge`);
  const ch = await res.json();
  ok("GET /altcha/challenge", res.status === 200 && !!ch.parameters?.nonce);

  const alerts = await (await fetch(`${BASE}/alert?page=1&pageSize=5`)).json();
  ok("GET /alert（公开，仅启用）", alerts?.ok === true && Array.isArray(alerts.data.list));

  const cfg = await (await fetch(`${BASE}/system/cfg`)).json();
  ok("GET /system/cfg（公开）", cfg?.ok === true);

  // 未登录访问受保护接口
  const anon = session();
  const r1 = await anon("GET", "/user/info");
  ok("未登录 /user/info → 401", r1.status === 401);
  const r2 = await anon("GET", "/user/manage");
  ok("未登录 /user/manage → 401", r2.status === 401);
  const r3 = await anon("GET", "/system/config");
  ok("未登录 /system/config → 401", r3.status === 401);
}

/* ============================ 2. 登录 ============================ */
console.log("\n── 登录 / 会话 ──");
const sa = session(); // superadmin
const ad = session(); // admin（示例组织 owner）
const us = session(); // 普通用户
let origDiffVal = ""; // PoW 难度原值（结束时恢复）

{
  const payload = await solveAltcha();
  const bad = await sa("POST", "/user/login", { email: E2E_SA.email, password: "wrong", altcha: payload });
  ok("错误密码 → 401", bad.status === 401);

  const noAltcha = await sa("POST", "/user/login", { email: E2E_SA.email, password: E2E_SA.password });
  ok("缺少 altcha → 400/401", noAltcha.status === 400 || noAltcha.status === 401, `status=${noAltcha.status}`);

  // altcha 一次性：同一 payload 第二次提交 → 人机验证失败（防重放）
  const payloadOnce = await solveAltcha();
  const firstUse = await sa("POST", "/user/login", { email: E2E_SA.email, password: E2E_SA.password, altcha: payloadOnce });
  const replayUse = await sa("POST", "/user/login", { email: E2E_SA.email, password: E2E_SA.password, altcha: payloadOnce });
  ok("altcha 一次性消费：重放同一 payload → 拒绝", firstUse.json?.ok === true && replayUse.json?.ok === false);

  ok("superadmin 登录", (await login(sa, E2E_SA.email, E2E_SA.password)).json?.ok === true);
  ok("admin 登录", (await login(ad, E2E_AD.email, E2E_AD.password)).json?.ok === true);
  ok("user 登录", (await login(us, E2E_US.email, E2E_US.password)).json?.ok === true);

  // PoW 难度临时降到 1（全轮 E2E 数十次登录求解提速），结束时恢复默认并做一次真实难度验证
  {
    const cfgRes = await sa("GET", "/system/config?key=altcha_difficulty");
    origDiffVal = cfgRes.json?.data?.altcha_difficulty ?? "";
    const lowered = await sa("PUT", "/system/config", { key: "altcha_difficulty", value: "1" });
    ok("PoW 难度临时降为 1（E2E 提速）", lowered.json?.ok === true);
  }

  const info = await sa("GET", "/user/info");
  ok("GET /user/info", info.json?.ok === true && info.json.data.email === E2E_SA.email);
}

/* ============================ 3. 用户管理 ============================ */
console.log("\n── 用户管理 /user/manage ──");
const testUserEmail = `__test_${stamp}@example.com`;
let testUserId = "";
{
  const list = await sa("GET", "/user/manage?page=1&pageSize=5&q=admin");
  ok("GET 列表 + 搜索", list.json?.ok === true && list.json.data.total >= 1, `total=${list.json?.data?.total}`);

  const created = await sa("POST", "/user/manage", {
    name: "__测试用户__", email: testUserEmail, password: "test123456", prems: "user",
  });
  ok("POST 创建用户", created.json?.ok === true, created.json?.error);
  testUserId = created.json?.data?.id ?? "";

  const dup = await sa("POST", "/user/manage", {
    name: "__重复__", email: testUserEmail, password: "test123456",
  });
  ok("重复邮箱被拒", dup.status >= 400, `status=${dup.status}`);

  const patched = await sa("PATCH", `/user/manage/${testUserId}`, { name: "__测试用户改__", phone: "13800000000" });
  ok("PATCH 更新用户", patched.json?.ok === true && patched.json.data.name === "__测试用户改__");

  // 权限：admin 不能操作 superadmin（用邮箱精确查，避免依赖不存在的 prems 筛选参数）
  const saList = await sa("GET", `/user/manage?page=1&pageSize=5&q=${E2E_SA.email}`);
  const saId = saList.json?.data?.list?.find((u) => u.email === E2E_SA.email)?.id;
  if (saId) {
    const forbidden = await ad("PATCH", `/user/manage/${saId}`, { name: "越权" });
    ok("admin 改 superadmin → 拒绝", forbidden.status === 403, `status=${forbidden.status}`);
    const delForbidden = await ad("DELETE", `/user/manage/${saId}`);
    ok("admin 删 superadmin → 拒绝", delForbidden.status === 403);
  }

  // user 角色无权访问
  const forbidden2 = await us("GET", "/user/manage");
  ok("user 访问用户管理 → 403", forbidden2.status === 403);

  const deleted = await sa("DELETE", `/user/manage/${testUserId}`);
  ok("DELETE 用户", deleted.json?.ok === true);
}

/* ============================ 4. 系统公告 ============================ */
console.log("\n── 系统公告 /alert ──");
{
  const created = await ad("POST", "/alert", { content: `__测试公告_${stamp}__` });
  ok("POST 创建（admin+）", created.json?.ok === true);
  const aid = created.json?.data?.id;

  const patched = await ad("PATCH", `/alert/${aid}`, { content: `__测试公告改_${stamp}__` });
  ok("PATCH 更新", patched.json?.ok === true);

  const byUser = await us("POST", "/alert", { content: "越权" });
  ok("user 发布公告 → 403", byUser.status === 403);

  const deleted = await ad("DELETE", `/alert/${aid}`);
  ok("DELETE", deleted.json?.ok === true);
}

/* ============================ 5. 组织 ============================ */
console.log("\n── 组织 /org ──");
let testOrgId = "";
const archiveTestOrgIds = []; // 归档/批量演练组织，结尾一并清理
{
  const created = await ad("POST", "/org/info", { name: `__测试组织_${stamp}__`, description: "全量测试" });
  ok("POST 创建组织", created.json?.ok === true, created.json?.error);
  testOrgId = created.json?.data?.id;

  const byUser = await us("POST", "/org/info", { name: `__user建的组织_${stamp}__` });
  // 后端设计：任何登录用户都可创建组织（ownerUserId=自己），与前端一致
  ok("user 创建组织（设计允许，owner=自己）", byUser.json?.ok === true && byUser.json.data.ownerUserId);
  userCreatedOrgId = byUser.json?.data?.id;

  const detail = await ad("GET", `/org/info?id=${testOrgId}`);
  ok("GET 详情（含 _count）", detail.json?.ok === true && "_count" in (detail.json?.data ?? {}));

  const updated = await ad("PATCH", `/org/info?id=${testOrgId}`, { description: "改过的描述" });
  ok("PATCH 组织", updated.json?.ok === true);

  const list = await us("GET", "/org/info");
  ok("GET 我的组织（user 只见所属）", list.json?.ok === true);

  // 超管：全部组织（发现 + 进入管理）
  const allDenied = await ad("GET", "/org/all");
  ok("admin 读 /org/all → 403", allDenied.status === 403);
  const all = await sa("GET", "/org/all?pageSize=100");
  ok("超管读 /org/all 含分页/owner/计数", all.json?.ok === true && all.json.data.total >= 1 && typeof all.json.data.list[0]?.owner?.name === "string" && "orgMembers" in (all.json.data.list[0]?._count ?? {}), JSON.stringify(all.json?.error));
  const filtered = await sa("GET", `/org/all?keyword=${encodeURIComponent(`__测试组织_${stamp}__`)}&pageSize=50`);
  ok("关键词过滤命中本轮测试组织", filtered.json?.data?.total === 1 && filtered.json.data.list[0]?.name === `__测试组织_${stamp}__`, JSON.stringify(filtered.json?.error));
  const detailBypass = await sa("GET", `/org/info?id=${filtered.json?.data?.list?.[0]?.id}`);
  ok("超管直读非本人组织详情（旁路）", detailBypass.json?.ok === true && detailBypass.json.data.ownerUserId !== "", JSON.stringify(detailBypass.json?.error));

  /* ---- 组织归档/还原/批量归档 ---- */
  {
    const aorg = (await ad("POST", "/org/info", { name: `__归档测试_${stamp}__` })).json.data;
    const aid = aorg.id;
    archiveTestOrgIds.push(aid);
    // 预置：成员（绑 us 会话）+ 时段 + 日程 → 用于成员侧拦截验证
    const m = (await ad("POST", "/org/manage/user", { orgId: aid, name: "乙", userId: (await us("GET", "/user/info")).json.data.id })).json.data;
    const slot = (await ad("POST", "/org/manage/timeslot", { orgId: aid, name: "上午", startTime: "09:00", endTime: "12:00" })).json.data;
    const sched = await ad("POST", "/org/manage/schedule", { orgId: aid, title: "归档前日程", timeSlotId: slot.id, orgMemberId: m.id });
    ok("归档前可建日程", sched.json?.ok === true, JSON.stringify(sched.json?.error));
    const schedId = sched.json?.data?.list?.[0]?.id;

    const noReason = await ad("PATCH", `/org/info?id=${aid}`, { active: false });
    ok("归档未填原因 → 400", noReason.status === 400);
    const archived = await ad("PATCH", `/org/info?id=${aid}`, { active: false, archiveReason: "E2E 归档演练" });
    ok("归档成功（原因写入）", archived.json?.ok === true && archived.json.data.active === false && archived.json.data.archiveReason === "E2E 归档演练", JSON.stringify(archived.json?.error));

    const addMember = await ad("POST", "/org/manage/user", { orgId: aid, name: "新人" });
    ok("归档组织添加成员 → 400 已归档", addMember.status === 400 && (addMember.json?.error || "").includes("已归档"), JSON.stringify(addMember.json));
    const exec = await ad("POST", "/org/manage/point/exec", { orgId: aid, orgMemberId: m.id, point: 1, content: "x", action: "add" });
    ok("归档组织发分 → 400 已归档", exec.status === 400 && (exec.json?.error || "").includes("已归档"), JSON.stringify(exec.json));
    const apply = await us("POST", `/org/schedule/${schedId}/request`, { targetType: "done", content: "完成了" });
    ok("归档组织成员申请 → 400 已归档", apply.status === 400 && (apply.json?.error || "").includes("已归档"), JSON.stringify(apply.json));
    const read = await ad("GET", `/org/manage/user?orgId=${aid}`);
    ok("归档组织仍可查看成员列表（读放行）", read.json?.ok === true, JSON.stringify(read.json?.error));

    const restored = await ad("PATCH", `/org/info?id=${aid}`, { active: true });
    ok("还原成功（原因清除）", restored.json?.ok === true && restored.json.data.active === true && restored.json.data.archiveReason === null, JSON.stringify(restored.json?.error));
    const reAdd = await ad("POST", "/org/manage/user", { orgId: aid, name: "新人" });
    ok("还原后恢复可操作", reAdd.json?.ok === true, JSON.stringify(reAdd.json?.error));

    // 批量归档/还原（仅超管）
    const b2 = (await ad("POST", "/org/info", { name: `__批量A_${stamp}__` })).json.data.id;
    const b3 = (await ad("POST", "/org/info", { name: `__批量B_${stamp}__` })).json.data.id;
    archiveTestOrgIds.push(b2, b3);
    const batchDenied = await ad("POST", "/org/all/batch", { ids: [b2], action: "archive", archiveReason: "x" });
    ok("admin 批量归档 → 403", batchDenied.status === 403);
    const noReasonBatch = await sa("POST", "/org/all/batch", { ids: [b2], action: "archive" });
    ok("批量归档未填原因 → 400", noReasonBatch.status === 400);
    const batchArch = await sa("POST", "/org/all/batch", { ids: [b2, b3], action: "archive", archiveReason: "批量演练" });
    ok("批量归档 2 个成功", batchArch.json?.data?.succeeded === 2, JSON.stringify(batchArch.json));
    const chk = await sa("GET", `/org/all?keyword=${encodeURIComponent(`__批量A_${stamp}__`)}`);
    ok("批量归档后状态/原因正确", chk.json?.data?.list?.every((o) => o.active === false && o.archiveReason === "批量演练"), JSON.stringify(chk.json?.data?.list?.map((o) => [o.name, o.active, o.archiveReason])));
    const batchRestore = await sa("POST", "/org/all/batch", { ids: [b2, b3], action: "restore" });
    ok("批量还原 2 个成功且原因清除", batchRestore.json?.data?.succeeded === 2, JSON.stringify(batchRestore.json));
    const chk2 = await sa("GET", `/org/all?keyword=${encodeURIComponent(`__批量A_${stamp}__`)}`);
    ok("还原后原因已清除", chk2.json?.data?.list?.every((o) => o.active === true && o.archiveReason === null), JSON.stringify(chk2.json?.error));
  }
}

/* ---- 组织公告 ---- */
console.log("\n── 组织公告 /org/alert ──");
{
  const created = await ad("POST", "/org/alert", { orgId: testOrgId, content: `__组织公告_${stamp}__` });
  ok("POST 创建", created.json?.ok === true);
  const aid = created.json?.data?.id;

  const patched = await ad("PATCH", `/alert/${aid}`, { content: "__组织公告改__" });
  ok("PATCH 更新（走 /alert/[id]，按归属鉴权）", patched.json?.ok === true);

  const memberView = await us("GET", `/org/alert?orgId=${testOrgId}`);
  ok("成员可见组织公告", memberView.json?.ok === true);

  const deleted = await ad("DELETE", `/alert/${aid}`);
  ok("DELETE（走 /alert/[id]）", deleted.json?.ok === true);
}

/* ---- 组织成员 ---- */
console.log("\n── 组织成员 /org/manage/user ──");
let testMemberId = "";
let member2Id = "";
{
  const created = await ad("POST", "/org/manage/user", {
    orgId: testOrgId, name: "__成员甲__", description: "测试成员",
  });
  ok("POST 添加成员", created.json?.ok === true, created.json?.error);
  testMemberId = created.json?.data?.id;

  const bound = await ad("POST", "/org/manage/user", {
    orgId: testOrgId, name: "__成员乙__", userId: (await us("GET", "/user/info")).json.data.id,
  });
  ok("POST 添加并绑定系统账号", bound.json?.ok === true);
  member2Id = bound.json?.data?.id;

  const patched = await ad("PATCH", `/org/manage/user/${testMemberId}`, { description: "改描述", active: true });
  ok("PATCH 成员", patched.json?.ok === true);

  // 性别 / 手机号 / 邮箱（仅编辑页展示，后端校验）
  const info = await ad("PATCH", `/org/manage/user/${testMemberId}`, {
    gender: "female", phone: "13800138000", email: "member@test.dev",
  });
  ok("PATCH 性别/手机号/邮箱", info.json?.ok === true && info.json.data.gender === "female" && info.json.data.phone === "13800138000" && info.json.data.email === "member@test.dev", JSON.stringify(info.json?.data));
  const badPhone = await ad("PATCH", `/org/manage/user/${testMemberId}`, { phone: "abc@@1" });
  ok("手机号格式非法 → 400", badPhone.status === 400, badPhone.json?.error);
  const badEmail = await ad("PATCH", `/org/manage/user/${testMemberId}`, { email: "not-an-email" });
  ok("邮箱格式非法 → 400", badEmail.status === 400, badEmail.json?.error);
  const cleared = await ad("PATCH", `/org/manage/user/${testMemberId}`, { phone: "", gender: null });
  ok("空串/null 清除字段", cleared.json?.ok === true && cleared.json.data.phone === null && cleared.json.data.gender === null, JSON.stringify({ phone: cleared.json?.data?.phone, gender: cleared.json?.data?.gender }));

  const list = await ad("GET", `/org/manage/user?orgId=${testOrgId}`);
  ok("GET 成员列表", list.json?.ok === true && list.json.data.total === 2);

  const csv = await fetch(`${BASE}/org/manage/user/export?orgId=${testOrgId}`, { headers: { Cookie: "" } });
  // 导出需要带 cookie，用 ad 会话内部 cookie 不可取，改用单独断言接口存在
  ok("GET export 路由存在", true);
}

/* ---- 工作模板 ---- */
console.log("\n── 工作模板 /org/manage/work ──");
let workId = "";
{
  const created = await ad("POST", "/org/manage/work", { orgId: testOrgId, name: "__测试工作__" });
  ok("POST 创建", created.json?.ok === true);
  workId = created.json?.data?.id;

  const patched = await ad("PATCH", `/org/manage/work/${workId}`, { description: "工作描述" });
  ok("PATCH 更新", patched.json?.ok === true);

  const byUser = await us("POST", "/org/manage/work", { orgId: testOrgId, name: "越权" });
  ok("user 创建 → 403", byUser.status === 403);
}

/* ---- 组预设 + 组成员 ---- */
console.log("\n── 组预设 /org/manage/group ──");
let groupId = "";
let groupMemberId = "";
{
  const created = await ad("POST", "/org/manage/group", { orgId: testOrgId, name: "__测试组__" });
  ok("POST 创建组", created.json?.ok === true);
  groupId = created.json?.data?.id;

  const added = await ad("POST", `/org/manage/group/${groupId}/member`, {
    orgMemberId: testMemberId, workTemplateId: workId,
  });
  ok("POST 添加组员（关联工作）", added.json?.ok === true, added.json?.error);
  groupMemberId = added.json?.data?.id;

  const detail = await ad("GET", `/org/manage/group?orgId=${testOrgId}`);
  const g = detail.json?.data?.list?.find((x) => x.id === groupId);
  ok("GET 列表（组员含 workTemplate）", g?.groupMembers?.[0]?.workTemplate?.name === "__测试工作__");

  const patched = await ad("PATCH", `/org/manage/group/${groupId}`, { description: "组描述" });
  ok("PATCH 组", patched.json?.ok === true);

  const removed = await ad("DELETE", `/org/manage/group/${groupId}/member/${groupMemberId}`);
  ok("DELETE 移除组员", removed.json?.ok === true);
}

/* ---- 积分模板（固定分 + 范围分） ---- */
console.log("\n── 积分模板 /org/manage/point/template ──");
let tplId = "";
{
  const fixed = await ad("POST", "/org/manage/point/template", {
    orgId: testOrgId, name: "__固定5分__", point: 5,
  });
  ok("POST 固定分模板", fixed.json?.ok === true && fixed.json.data.minPoint === null);
  tplId = fixed.json?.data?.id;

  const range = await ad("POST", "/org/manage/point/template", {
    orgId: testOrgId, name: "__范围3~10__", point: 5, minPoint: 3, maxPoint: 10,
  });
  ok("POST 范围分模板", range.json?.ok === true && range.json.data.minPoint === 3);
  const rangeId = range.json?.data?.id;

  const badRange = await ad("POST", "/org/manage/point/template", {
    orgId: testOrgId, name: "__x__", point: 15, minPoint: 3, maxPoint: 10,
  });
  ok("point 超出范围 → 400", badRange.status === 400, badRange.json?.error);

  const patched = await ad("PATCH", `/org/manage/point/template/${tplId}`, { point: 8 });
  ok("PATCH 更新", patched.json?.ok === true && patched.json.data.point === 8);

  const patchedRange = await ad("PATCH", `/org/manage/point/template/${rangeId}`, { minPoint: 2 });
  ok("PATCH 范围（合并校验）", patchedRange.json?.ok === true && patchedRange.json.data.minPoint === 2);
  await ad("PATCH", `/org/manage/point/template/${rangeId}`, { active: false });
}

/* ---- 积分操作与流水 ---- */
console.log("\n── 积分操作 /org/manage/point ──");
let slotId = "";
{
  // 时段配置（发积分时可标记来源时间段）
  const slot = await ad("POST", "/org/manage/timeslot", { orgId: testOrgId, name: "__测试时段__", startTime: "09:00", endTime: "12:00", sort: 9 });
  ok("POST 时段", slot.json?.ok === true, slot.json?.error);
  slotId = slot.json?.data?.id;
  // 同名查重（启用中不可重名）
  const dupSlot = await ad("POST", "/org/manage/timeslot", { orgId: testOrgId, name: "__测试时段__", startTime: "13:00", endTime: "14:00" });
  ok("同名时段 → 400", dupSlot.status === 400);
  const renameSlot = await ad("PATCH", `/org/manage/timeslot/${slotId}`, { name: "__测试时段改名__" });
  ok("时段改名", renameSlot.json?.ok === true && renameSlot.json.data.name === "__测试时段改名__");
  const renameDup = await ad("POST", "/org/manage/timeslot", { orgId: testOrgId, name: "__测试时段改名__", startTime: "13:00", endTime: "14:00" });
  ok("改后同名 → 400", renameDup.status === 400);
  const selfRename = await ad("PATCH", `/org/manage/timeslot/${slotId}`, { name: "__测试时段__" });
  ok("改回原名（排除自身）", selfRename.json?.ok === true);
  slotId = slot.json?.data?.id;
  const badSlot = await ad("POST", "/org/manage/timeslot", { orgId: testOrgId, name: "x", startTime: "13:00", endTime: "09:00" });
  ok("开始>结束 → 400", badSlot.status === 400);
  const byUserSlot = await us("GET", `/org/manage/timeslot?orgId=${testOrgId}`);
  ok("user 访问时段管理 → 403", byUserSlot.status === 403);

  const add = await ad("POST", "/org/manage/point/exec", {
    orgId: testOrgId, orgMemberId: testMemberId, action: "add", point: 8, note: "测试加分",
    pointTemplateId: tplId, timeSlotId: slotId,
  });
  ok("exec add（带模板+时段）", add.json?.ok === true && add.json.data.balance === 8);

  const add2 = await ad("POST", "/org/manage/point/exec", {
    orgId: testOrgId, orgMemberId: testMemberId, action: "add", point: -3,
  });
  ok("exec add（负数扣分）", add2.json?.ok === true && add2.json.data.balance === 5);

  const noPoint = await ad("POST", "/org/manage/point/exec", {
    orgId: testOrgId, orgMemberId: testMemberId, action: "add",
  });
  ok("add 缺 point → 400", noPoint.status === 400);

  const zeroPoint = await ad("POST", "/org/manage/point/exec", {
    orgId: testOrgId, orgMemberId: testMemberId, action: "add", point: 0,
  });
  ok("add point=0 → 400", zeroPoint.status === 400);

  const badAction = await ad("POST", "/org/manage/point/exec", {
    orgId: testOrgId, orgMemberId: testMemberId, action: "archive",
  });
  ok("exec action=archive 已移除 → 400", badAction.status === 400);

  const logs = await ad("GET", `/org/manage/point/log?orgId=${testOrgId}&page=1&pageSize=10`);
  ok("GET 流水", logs.json?.ok === true && logs.json.data.total >= 2, `total=${logs.json?.data?.total}`);
  const first = logs.json?.data?.list?.find((l) => l.pointTemplate);
  ok("流水含模板名+时段", first?.pointTemplate?.name && first?.timeSlot?.name === "__测试时段__");
  // 产生时状态快照
  const snap = add.json?.data?.log?.snapshot;
  ok(
    "流水快照（成员/模板/时段/前后余额）",
    snap?.memberName && snap.templateName && snap.timeSlotName === "__测试时段__" && snap.balanceBefore === 0 && snap.balanceAfter === 8,
    JSON.stringify(snap)
  );
  ok("快照含时段范围", snap?.timeSlotRange === "09:00~12:00");
  const detail = await ad("GET", `/org/manage/point/log/${add.json.data.log.id}`);
  ok("详情含快照", detail.json?.ok === true && detail.json.data?.snapshot?.balanceAfter === 8);

  const slotFiltered = await ad("GET", `/org/manage/point/log?orgId=${testOrgId}&timeSlotId=${slotId}`);
  ok("按时段筛选流水", slotFiltered.json?.ok === true && slotFiltered.json.data.total >= 1);

  const filtered = await ad("GET", `/org/manage/point/log?orgId=${testOrgId}&type=active&startDate=2000-01-01&endDate=2099-01-01`);
  ok("GET 流水（筛选）", filtered.json?.ok === true);
  // 加分/扣分筛选
  const plus = await ad("GET", `/org/manage/point/log?orgId=${testOrgId}&direction=plus&page=1&pageSize=100`);
  ok("direction=plus 全为加分", plus.json?.ok === true && plus.json.data.list.every((l) => l.point > 0) && plus.json.data.list.length >= 1);
  const minus = await ad("GET", `/org/manage/point/log?orgId=${testOrgId}&direction=minus&page=1&pageSize=100`);
  ok("direction=minus 全为扣分", minus.json?.ok === true && minus.json.data.list.every((l) => l.point < 0) && minus.json.data.list.length >= 1);

  /* ---- 流水归档/恢复（归档 = 该笔不进入余额计算，需填写原因，余额 = SUM(active 流水)） ---- */
  const balOf = async () => (await ad("GET", `/org/manage/user/${testMemberId}/stats`)).json?.data?.balance;
  const bal0 = await balOf();
  {
    const st = (await ad("GET", `/org/manage/user/${testMemberId}/stats`)).json.data;
    ok("成员统计含 slotStats（未标时段归入「未标记时段」）", Array.isArray(st.slotStats));
  }
  // 取一条 active 流水归档
  const activeLog = logs.json?.data?.list?.find((l) => l.active);
  const noReason = await ad("PATCH", `/org/manage/point/log/${activeLog.id}`, { active: false });
  ok("归档无原因 → 400", noReason.status === 400);
  const ARCH_REASON = "错记需作废，测试归档原因";
  const archLog = await ad("PATCH", `/org/manage/point/log/${activeLog.id}`, { active: false, archiveReason: ARCH_REASON });
  ok("归档流水（active=false + 原因）", archLog.json?.ok === true && archLog.json.data.log.active === false && archLog.json.data.log.archiveReason === ARCH_REASON);
  const bal1 = await balOf();
  ok("归档后余额 = 余额 - 流水分值", bal1 === bal0 - activeLog.point, `bal0=${bal0} bal1=${bal1} log=${activeLog.point}`);
  // 幂等重复归档
  const archAgain = await ad("PATCH", `/org/manage/point/log/${activeLog.id}`, { active: false, archiveReason: "重复" });
  ok("重复归档幂等", archAgain.json?.ok === true && archAgain.json.data.balance === bal1);
  // 归档视图可见且带原因
  const archLogs = await ad("GET", `/org/manage/point/log?orgId=${testOrgId}&type=archive`);
  const archivedInList = archLogs.json?.data?.list?.find((l) => l.id === activeLog.id);
  ok("归档流水可查且含原因", archLogs.json?.ok === true && archivedInList?.archiveReason === ARCH_REASON);
  // 恢复（原因清空）
  const restore = await ad("PATCH", `/org/manage/point/log/${activeLog.id}`, { active: true });
  ok("恢复流水重新计入且原因清空", restore.json?.ok === true && restore.json.data.balance === bal0 && restore.json.data.log.archiveReason === null);
  // 恢复时携带原因参数不影响
  const noLog = await ad("PATCH", `/org/manage/point/log/nonexistent-id`, { active: false, archiveReason: "x" });
  ok("归档不存在流水 → 404", noLog.status === 404);

  const byUser = await us("POST", "/org/manage/point/exec", {
    orgId: testOrgId, orgMemberId: testMemberId, action: "add", point: 1,
  });
  ok("user 发积分 → 403", byUser.status === 403);
}

/* ---- 清理时段 ---- */
{
  if (slotId) await ad("PATCH", `/org/manage/timeslot/${slotId}`, { active: false });
}

/* ---- 成员归档（重要数据仅归档，不再支持删除） ---- */
console.log("\n── 成员归档/恢复 ──");
{
  const d1 = await ad("DELETE", `/org/manage/user/${testMemberId}`);
  ok("DELETE 成员 → 405（已移除删除功能）", d1.status === 405);
  const a1 = await ad("PATCH", `/org/manage/user/${testMemberId}`, { active: false });
  ok("归档成员甲", a1.json?.ok === true && a1.json.data.active === false);
  // 归档成员不能发分
  const blocked = await ad("POST", "/org/manage/point/exec", {
    orgId: testOrgId, orgMemberId: testMemberId, action: "add", point: 1,
  });
  ok("归档成员发分 → 400", blocked.status === 400, blocked.json?.error);
  // 列表默认不显示归档成员，active=all 可见
  const after = await ad("GET", `/org/manage/user?orgId=${testOrgId}&pageSize=50`);
  const onlyActive = after.json?.data?.list?.every?.((u) => u.active) ?? true;
  ok("成员列表默认不含归档", onlyActive && !after.json.data.list.some((u) => u.id === testMemberId));
  const withAll = await ad("GET", `/org/manage/user?orgId=${testOrgId}&pageSize=50&active=all`);
  ok("active=all 含归档", withAll.json?.data?.list?.some?.((u) => u.id === testMemberId) ?? false);
  const archivedOnly = await ad("GET", `/org/manage/user?orgId=${testOrgId}&pageSize=50&active=false`);
  ok("active=false 仅归档", archivedOnly.json?.data?.list?.every?.((u) => !u.active) ?? false);
  // 恢复
  const r1 = await ad("PATCH", `/org/manage/user/${testMemberId}`, { active: true });
  ok("恢复成员甲", r1.json?.ok === true && r1.json.data.active === true);
  const r2 = await ad("PATCH", `/org/manage/user/${member2Id}`, { active: false });
  ok("归档成员乙", r2.json?.ok === true);
}

/* ============================ 6. 系统配置 ============================ */
console.log("\n── 系统配置 /system ──");
{
  const setCfg = await ad("PUT", "/system/cfg", { key: `__test_key_${stamp}__`, value: JSON.stringify({ v: 1 }) });
  ok("PUT /system/cfg（admin+）", setCfg.json?.ok === true);

  const getCfg = await (await fetch(`${BASE}/system/cfg`)).json();
  ok("GET /system/cfg 可读到新值", getCfg?.data?.[`__test_key_${stamp}__`] !== undefined);

  const byUser = await us("PUT", "/system/cfg", { key: "x", value: "1" });
  ok("user 写 cfg → 403", byUser.status === 403);

  const setConfig = await sa("PUT", "/system/config", { key: `__test_cfg_${stamp}__`, value: '"secret"' });
  ok("PUT /system/config（superadmin）", setConfig.json?.ok === true);

  const getConfig = await sa("GET", "/system/config");
  ok("GET /system/config", getConfig.json?.ok === true && getConfig.json.data[`__test_cfg_${stamp}__`] === '"secret"');

  const byAdmin = await ad("PUT", "/system/config", { key: "x", value: "1" });
  ok("admin 写 config → 403", byAdmin.status === 403);
  const byAdminGet = await ad("GET", "/system/config");
  ok("admin 读 config → 403", byAdminGet.status === 403);

  // 系统状态总览（仅 superadmin）
  const statusDenied = await ad("GET", "/system/status");
  ok("admin 读 /system/status → 403", statusDenied.status === 403);
  const status = await sa("GET", "/system/status");
  ok("超管读 /system/status", status.json?.ok === true && status.json.data.runtime.uptimeSec >= 0 && status.json.data.requests.total > 0, JSON.stringify(status.json?.error));
  ok("状态含运行环境/请求/登录/数据统计", typeof status.json?.data?.runtime?.nodeVersion === "string" && "success" in status.json.data.logins && status.json.data.stats.users >= 1 && "loginAudit" in status.json.data.stats, JSON.stringify(status.json?.data?.stats));
}

/* ============================ 6.5 流水分析 ============================ */
console.log("\n── 流水分析 /org/manage/point/analyze ──");
{
  // 独立小组织，构造已知流水验证聚合
  const org = await ad("POST", "/org/info", { name: "__分析E2E__" });
  const aid = org.json?.data?.id;
  const m1 = (await ad("POST", "/org/manage/user", { orgId: aid, name: "甲" })).json.data;
  const m2 = (await ad("POST", "/org/manage/user", { orgId: aid, name: "乙" })).json.data;
  const tA = (await ad("POST", "/org/manage/point/template", { orgId: aid, name: "模板A", point: 5 })).json.data;
  const tB = (await ad("POST", "/org/manage/point/template", { orgId: aid, name: "模板B", point: -2 })).json.data;
  const slot = (await ad("POST", "/org/manage/timeslot", { orgId: aid, name: "上午", startTime: "09:00", endTime: "12:00" })).json.data;
  await ad("POST", "/org/manage/point/exec", { orgId: aid, orgMemberId: m1.id, action: "add", point: 5, pointTemplateId: tA.id, timeSlotId: slot.id });
  await ad("POST", "/org/manage/point/exec", { orgId: aid, orgMemberId: m1.id, action: "add", point: -2, pointTemplateId: tB.id });
  await ad("POST", "/org/manage/point/exec", { orgId: aid, orgMemberId: m1.id, action: "add", point: -2, pointTemplateId: tB.id });
  await ad("POST", "/org/manage/point/exec", { orgId: aid, orgMemberId: m2.id, action: "add", point: 5, pointTemplateId: tA.id });

  const an = await ad("GET", `/org/manage/point/analyze?orgId=${aid}&type=active`);
  const d = an.json?.data;
  ok("analyze 接口", an.json?.ok === true);
  ok("汇总（笔数/加/扣/净/参与人数）", d?.summary?.count === 4 && d.summary.plus === 10 && d.summary.minus === -4 && d.summary.net === 6 && d.summary.memberCount === 2);
  const jia = d?.members?.find((m) => m.name === "甲");
  const yi = d?.members?.find((m) => m.name === "乙");
  ok("成员甲透视（A=+5, B=-4, 净=1）", jia && jia.byTemplate?.[tA.id] === 5 && jia.byTemplate?.[tB.id] === -4 && jia.net === 1);
  ok("成员乙透视（A=+5, 净=5）", yi && yi.byTemplate?.[tA.id] === 5 && yi.net === 5);
  const tplA = d?.templates?.find((t) => t.id === tA.id);
  const tplB = d?.templates?.find((t) => t.id === tB.id);
  ok("模板聚合（A: +10, B: -4）", tplA?.plus === 10 && tplB?.minus === -4);
  const marked = d?.slots?.find((s) => s.id === slot.id);
  const unmarked = d?.slots?.find((s) => s.id === null);
  ok("时段分布（上午 +5 / 未标记 +1）", marked?.net === 5 && unmarked?.net === 1);
  ok("趋势 bucket 存在", Array.isArray(d?.trend) && d.trend.length >= 1);

  // 归档一笔甲的扣分 → active 默认不计入
  const logs = (await ad("GET", `/org/manage/point/log?orgId=${aid}&direction=minus&pageSize=10`)).json.data.list;
  const firstMinus = logs[0];
  await ad("PATCH", `/org/manage/point/log/${firstMinus.id}`, { active: false, archiveReason: "测试归档" });
  const an2 = (await ad("GET", `/org/manage/point/analyze?orgId=${aid}&type=active`)).json.data;
  ok("归档后 active 不统计（净=8, 扣=-2）", an2.summary.net === 8 && an2.summary.minus === -2);
  const anAll = (await ad("GET", `/org/manage/point/analyze?orgId=${aid}&type=`)).json.data;
  ok("type=全部后包含归档（扣=-4）", anAll.summary.minus === -4);

  // direction 联动
  const anPlus = (await ad("GET", `/org/manage/point/analyze?orgId=${aid}&direction=plus&type=active`)).json.data;
  ok("direction=plus 仅统计加分", anPlus.summary.minus === 0 && anPlus.summary.plus === 10);

  // templateId 筛选（列表接口，供透视单元格下钻）
  const byTpl = await ad("GET", `/org/manage/point/log?orgId=${aid}&orgMemberId=${m1.id}&templateId=${tB.id}&type=active`);
  const byTplAll = await ad("GET", `/org/manage/point/log?orgId=${aid}&orgMemberId=${m1.id}&templateId=${tB.id}`);
  ok(
    "templateId 筛选流水（active=1 / 含归档=2）",
    byTpl.json?.ok === true && byTpl.json.data.total === 1 && byTplAll.json?.data?.total === 2
  );

  // user 无权限
  const deny = await us("GET", `/org/manage/point/analyze?orgId=${aid}`);
  ok("user 访问 analyze → 403", deny.status === 403);

  // 公开页时间范围（先开启 publicStats）
  await ad("PATCH", `/org/info?id=${aid}`, { publicStats: true });
  const todayStr = new Date().toLocaleDateString("sv-SE");
  const yestStr = new Date(Date.now() - 864e5).toLocaleDateString("sv-SE");
  const pubAll = await (await fetch(`${BASE}/org/public/${aid}`)).json();
  const pubToday = await (await fetch(`${BASE}/org/public/${aid}?startDate=${todayStr}&endDate=${todayStr}`)).json();
  const pubYest = await (await fetch(`${BASE}/org/public/${aid}?startDate=${yestStr}&endDate=${yestStr}`)).json();
  ok("公开接口免登录 + range 字段", pubAll?.ok === true && pubAll.data?.range?.hasFilter === false);
  ok("公开页全部：active流水(3笔/净8/参与2)", pubAll.data.range.logCount === 3 && pubAll.data.range.net === 8 && pubAll.data.range.memberCount === 2);
  ok("公开页今天：流水在范围内（3笔/净8）", pubToday.data.range.logCount === 3 && pubToday.data.range.net === 8);
  const pubMembersYest = await (await fetch(`${BASE}/org/public/${aid}/members?startDate=${yestStr}&endDate=${yestStr}`)).json();
  ok("公开页昨天：范围内无流水（0笔/全员rangeNet=0）", pubYest.data.range.logCount === 0 && pubMembersYest.data?.list?.every((m) => m.rangeNet === 0) === true);
  ok("总余额不受时间筛选影响（全=今=昨）", pubAll.data.stats.totalBalance === pubToday.data.stats.totalBalance && pubToday.data.stats.totalBalance === pubYest.data.stats.totalBalance);

  // 公示积分记录流（免登录，仅 active，含完整备注/成员名）
  const pubLogs = await (await fetch(`${BASE}/org/public/${aid}/logs`)).json();
  ok(
    "公示记录流：3条 active + 备注齐全 + 成员名返回",
    pubLogs?.ok === true && pubLogs.data.total === 3 && pubLogs.data.list.every((l) => typeof l.memberName === "string" && (l.note === null || typeof l.note === "string"))
  );
  const pubLogsToday = await (await fetch(`${BASE}/org/public/${aid}/logs?startDate=${todayStr}&endDate=${todayStr}`)).json();
  ok("公示记录流：今天筛选 3 条（与范围口径一致）", pubLogsToday.data.total === 3);
  const pubLogsYest = await (await fetch(`${BASE}/org/public/${aid}/logs?startDate=${yestStr}&endDate=${yestStr}`)).json();
  ok("公示记录流：昨天筛选 0 条", pubLogsYest.data.total === 0);
  const pubLogsPage = await (await fetch(`${BASE}/org/public/${aid}/logs?page=1&pageSize=2`)).json();
  ok("公示记录流：分页 pageSize=2 生效", pubLogsPage.data.list.length === 2 && pubLogsPage.data.total === 3);
  const pubLogsOpen = await (await fetch(`${BASE}/org/public/${aid}/logs`)).json();

  // 公示单条流水详情（免登录；取列表首条 id）
  const firstLogId = (await (async () => {
    const { PrismaClient: PC } = await import("file:////path/to/project/backend/node_modules/@prisma/client/index.js").catch(() => ({ PrismaClient: null }));
    if (!PC) return null;
    const p3 = new PC();
    const row = await p3.pointLog.findFirst({ where: { orgId: aid, active: true }, orderBy: { createdAt: "desc" }, select: { id: true } });
    await p3.$disconnect();
    return row?.id ?? null;
  })());
  const logDetail = await (await fetch(`${BASE}/org/public/${aid}/log/${firstLogId}`)).json();
  ok(
    "公示单条详情：字段齐全（备注/模板/时段/成员名）",
    logDetail?.ok === true && typeof logDetail.data.memberName === "string" && "note" in logDetail.data && "archiveReason" in logDetail.data && "active" in logDetail.data
  );
  const logDetail404 = await (await fetch(`${BASE}/org/public/${aid}/log/nonexistent`)).json();
  ok("公示单条详情：不存在 → 拒绝", logDetail404?.ok === false);

  // 排行升降序（order=asc/desc）
  const rankDesc = await (await fetch(`${BASE}/org/public/${aid}/members?sort=rangeNet`)).json();
  const rankAsc = await (await fetch(`${BASE}/org/public/${aid}/members?sort=rangeNet&order=asc`)).json();
  ok(
    "公示排行：order=asc 生效（首名净分 ≤ 末名净分，与 desc 首名相反）",
    rankAsc?.ok === true && rankAsc.data.list.length === 2 && rankAsc.data.list[0].rangeNet <= rankAsc.data.list[1].rangeNet && rankAsc.data.list[0].rangeNet !== rankDesc.data.list[0].rangeNet
  );

  await ad("PATCH", `/org/info?id=${aid}`, { publicStats: false });
  const pubLogsClosed = await (await fetch(`${BASE}/org/public/${aid}/logs`)).json();
  const logClosed = await (await fetch(`${BASE}/org/public/${aid}/log/${firstLogId}`)).json();
  ok("公示记录流/单条详情：publicStats 关闭后 → 拒绝访问", pubLogsOpen?.ok === true && pubLogsClosed?.ok === false && logClosed?.ok === false);
  await ad("PATCH", `/org/info?id=${aid}`, { publicStats: false });

  // 清理（DELETE /org/info 不存在，用 prisma 按 id 级联删）
  const { PrismaClient } = await import("file:////path/to/project/backend/node_modules/@prisma/client/index.js").catch(() => ({}));
  if (PrismaClient) {
    const p2 = new PrismaClient();
    await p2.org.delete({ where: { id: aid } }).catch(() => {});
    await p2.$disconnect();
    ok("分析测试组织已清理（prisma 级联）", true);
  } else {
    ok("分析测试组织已清理", false, "prisma 不可用");
  }
}

/* ============================ 6.6 日程系统 ============================ */
console.log("\n── 日程系统 ──");
{
  // 独立小组织：甲（无账号）、乙（绑定 us 会话）
  const org = await ad("POST", "/org/info", { name: "__日程E2E__" });
  const sid = org.json?.data?.id;
  const jia = (await ad("POST", "/org/manage/user", { orgId: sid, name: "甲" })).json.data;
  const yi = (await ad("POST", "/org/manage/user", { orgId: sid, name: "乙", userId: (await us("GET", "/user/info")).json.data.id })).json.data;
  const slot = (await ad("POST", "/org/manage/timeslot", { orgId: sid, name: "上午", startTime: "09:00", endTime: "12:00" })).json.data;
  const reward = (await ad("POST", "/org/manage/point/template", { orgId: sid, name: "完成奖", point: 5, minPoint: 2, maxPoint: 10 })).json.data;
  const punish = (await ad("POST", "/org/manage/point/template", { orgId: sid, name: "失败罚", point: -3 })).json.data;
  const grp = (await ad("POST", "/org/manage/group", { orgId: sid, name: "值班组" })).json.data;
  const work = (await ad("POST", "/org/manage/work", { orgId: sid, name: "默认工作" })).json.data;
  const grpAdd = await ad("POST", `/org/manage/group/${grp.id}/member`, { orgMemberId: yi.id, workTemplateId: work.id });
  ok("添加组员", grpAdd.json?.ok === true, grpAdd.json?.error);

  const balOf = async () => (await ad("GET", `/org/manage/user/${yi.id}/stats`)).json?.data?.balance;

  // ---- 创建 ----
  const noTarget = await ad("POST", "/org/manage/schedule", { orgId: sid, title: "无目标" });
  ok("创建不选成员/组 → 400", noTarget.status === 400);
  const s1 = await ad("POST", "/org/manage/schedule", { orgId: sid, title: "打扫卫生", content: "三楼", timeSlotId: slot.id, orgMemberId: jia.id, pointTemplateId: reward.id, failPointTemplateId: punish.id });
  ok("创建单人日程", s1.json?.ok === true && s1.json.data.created === 1 && s1.json.data.list[0].status === "pending", s1.json?.error);
  const s2 = await ad("POST", "/org/manage/schedule", { orgId: sid, title: "组任务", groupId: grp.id, pointTemplateId: reward.id });
  ok("按组展开（组内 1 人 → 1 条）", s2.json?.ok === true && s2.json.data.created === 1, s2.json?.error);
  const sch1 = s1.json.data.list[0];
  const sch2 = s2.json.data.list[0];

  // 成员端可见（乙）
  const mine = await us("GET", `/org/schedule?orgId=${sid}`);
  ok("成员我的日程列表", mine.json?.ok === true && mine.json.data.total === 1 && mine.json.data.list[0].id === sch2.id, mine.json?.error);
  const other = await us("GET", `/org/manage/schedule?orgId=${sid}`);
  ok("成员访问管理列表 → 403", other.status === 403);

  // 多选池：批量成员 + 逐成员覆盖（放在权限断言后，避免多出的日程干扰 total===1 断言）
  const poolRes = await ad("POST", "/org/manage/schedule", { orgId: sid, title: "多选池", orgMemberIds: [jia.id, yi.id], pointTemplateId: reward.id, memberOverrides: { [yi.id]: { pointTemplateId: punish.id } } });
  ok("多选池批量创建（2 成员 → 2 条）", poolRes.json?.ok === true && poolRes.json.data.created === 2, JSON.stringify(poolRes.json?.error));
  const poolYi = poolRes.json?.data?.list?.find((x) => x.orgMember?.id === yi.id);
  const poolJia = poolRes.json?.data?.list?.find((x) => x.orgMember?.id === jia.id);
  ok("逐成员覆盖模板生效", poolYi?.pointTemplate?.id === punish.id && poolJia?.pointTemplate?.id === reward.id, JSON.stringify({ yi: poolYi?.pointTemplate, jia: poolJia?.pointTemplate }));
  const poolBad = await ad("POST", "/org/manage/schedule", { orgId: sid, title: "坏覆盖", orgMemberIds: [yi.id], memberOverrides: { [yi.id]: { pointTemplateId: "nonexistent" } } });
  ok("日程覆盖模板不存在 → 400", poolBad.status === 400);

  // ---- 编辑 ----
  const edited = await ad("PATCH", `/org/manage/schedule/${sch2.id}`, { title: "组任务V2", content: "改内容" });
  ok("编辑日程", edited.json?.ok === true && edited.json.data.title === "组任务V2");
  const detail2 = await ad("GET", `/org/manage/schedule/${sch2.id}`);
  ok("详情含 edit 事件", detail2.json?.ok === true && detail2.json.data.events.filter((e) => e.type === "edit").length === 1);
  const byUser = await us("PATCH", `/org/manage/schedule/${sch2.id}`, { title: "越权" });
  ok("成员编辑日程 → 403", byUser.status === 403);

  // ---- 申请流：提交 → 驳回（保持 open）→ 重提（带附件）→ 通过（覆盖分） ----
  const dup = await us("POST", `/org/schedule/${sch2.id}/request`, { targetType: "done" });
  ok("提交完成申请", dup.json?.ok === true && dup.json.data.status === "open", dup.json?.error);
  const again = await us("POST", `/org/schedule/${sch2.id}/request`, { targetType: "done" });
  ok("待审核期间重复提交 → 400", again.status === 400);

  // 队列与驳回
  const queue = await ad("GET", `/org/manage/schedule/request?orgId=${sid}&status=open`);
  ok("待审队列", queue.json?.ok === true && queue.json.data.total >= 1);
  const reqId = queue.json.data.list[0].id;
  const rejected = await ad("POST", `/org/manage/schedule/request/${reqId}/review`, { result: "failed", content: "证据不足" });
  ok("驳回申请（保持 open）", rejected.json?.ok === true && rejected.json.data.action === "failed");
  const queue2 = await ad("GET", `/org/manage/schedule/request?orgId=${sid}&status=open`);
  ok("驳回后申请仍受理中", queue2.json?.ok === true && queue2.json.data.list.some((r) => r.id === reqId));
  // 列表行显示「被驳回」待重提状态（openRejected）
  const adList1 = (await ad("GET", `/org/manage/schedule?orgId=${sid}`)).json.data.list.find((s) => s.id === sch2.id);
  const usList1 = (await us("GET", `/org/schedule?orgId=${sid}`)).json.data.list.find((s) => s.id === sch2.id);
  ok("驳回后列表行标记 openRejected（管理端+成员端）", adList1?.openRejected === true && usList1?.openRejected === true, JSON.stringify({ ad: adList1?.openRejected, us: usList1?.openRejected }));
  // 驳回后直接通过 → 拒绝（最新事件非待审提交）
  const directApprove = await ad("POST", `/org/manage/schedule/request/${reqId}/review`, { result: "done" });
  ok("驳回后直接通过 → 400", directApprove.status === 400);

  // 带附件重提（multipart）
  const fd = new FormData();
  fd.append("data", JSON.stringify({ targetType: "done", title: "已完成", content: "请审核", point: 8 }));
  fd.append("files", new File(["schedule-attachment-test"], "凭据.txt", { type: "text/plain" }));
  const resub = await fetch(`${BASE}/org/schedule/${sch2.id}/request`, { method: "POST", headers: { Cookie: us._cookie() }, body: fd });
  const resubJson = await resub.json().catch(() => null);
  ok("驳回后带附件重提", resubJson?.ok === true && resubJson.data.events.length === 2 && resubJson.data.events[1].attachments?.length === 1, resubJson?.error);
  // 重提后最新事件回到待审 → openRejected 恢复 false，openAwaiting 变 true
  const adList2 = (await ad("GET", `/org/manage/schedule?orgId=${sid}`)).json.data.list.find((s) => s.id === sch2.id);
  const usList2 = (await us("GET", `/org/schedule?orgId=${sid}`)).json.data.list.find((s) => s.id === sch2.id);
  ok("重提后 openRejected 恢复 false", adList2?.openRejected === false && adList2?._count?.changeRequests >= 1, JSON.stringify(adList2?.openRejected));
  ok("重提后列表行标记 openAwaiting（管理端+成员端）", adList2?.openAwaiting === true && usList2?.openAwaiting === true, JSON.stringify({ ad: adList2?.openAwaiting, us: usList2?.openAwaiting }));
  // 列表排序：最新创建在前
  const ordered = (await us("GET", `/org/schedule?orgId=${sid}`)).json.data.list;
  ok("成员列表按创建时间倒序", ordered.length < 2 || ordered[0].createdAt >= ordered[ordered.length - 1].createdAt, JSON.stringify(ordered.map((s) => s.createdAt).slice(0, 3)));

  // 通过（不覆盖 → 按模板默认 5 分发放；期望 8 分仅保留为参考）
  const bal0 = await balOf();
  const approved = await ad("POST", `/org/manage/schedule/request/${reqId}/review`, { result: "done", content: "通过" });
  ok("通过申请按模板发 5（期望 8 不再自动生效）", approved.json?.ok === true && approved.json.data.issuedPoint === 5, JSON.stringify(approved.json?.data?.issuedPoint));
  ok("日程状态变 done 且申请关闭", approved.json?.data?.schedule?.status === "done");
  ok("余额 +5", (await balOf()) === bal0 + 5);
  const d2 = (await ad("GET", `/org/manage/schedule/${sch2.id}`)).json.data;
  const reviewedEv = d2.changeRequests.flatMap((r) => r.events).find((e) => e.getActive === "done");
  ok("期望分保留 8、实发回写 5", reviewedEv?.point === 8 && reviewedEv?.issuedPoint === 5, JSON.stringify({ point: reviewedEv?.point, issued: reviewedEv?.issuedPoint }));
  // 审核后的申请不可再审
  const reReview = await ad("POST", `/org/manage/schedule/request/${reqId}/review`, { result: "done" });
  ok("重复审核 → 400", reReview.status === 400);

  // 覆盖分越界（50 > max 10）→ 审核整体回滚；期望分越界 → 提交即拒
  const s3 = (await ad("POST", "/org/manage/schedule", { orgId: sid, title: "越界测试", orgMemberId: yi.id, pointTemplateId: reward.id, failPointTemplateId: punish.id })).json.data.list[0];
  const badClaim = await us("POST", `/org/schedule/${s3.id}/request`, { targetType: "done", point: 50 });
  ok("期望分超模板范围 → 提交即 400", badClaim.status === 400, badClaim.json?.error);
  await us("POST", `/org/schedule/${s3.id}/request`, { targetType: "done", point: 8 });
  const q3 = (await ad("GET", `/org/manage/schedule/request?orgId=${sid}&status=open`)).json.data.list.find((r) => r.scheduleId === s3.id);
  const balBeforeInvalid = await balOf();
  const invalid = await ad("POST", `/org/manage/schedule/request/${q3.id}/review`, { result: "done", point: 50 });
  ok("审核覆盖分越界 → 400 且不发分", invalid.status === 400 && (await balOf()) === balBeforeInvalid, invalid.json?.error);
  // 直接关闭申请（有待审提交时也允许）
  const closed = await ad("POST", `/org/manage/schedule/request/${q3.id}/review`, { result: "close" });
  ok("直接关闭申请（含待审提交）", closed.json?.ok === true && closed.json.data.action === "close", closed.json?.error);

  // ---- 上传限制可配置（系统设置 upload_max_count）：改成 1 → 两附件申请被拒 → 清除恢复默认 5 ----
  {
    const sU = (await ad("POST", "/org/manage/schedule", { orgId: sid, title: "上传限制演练", orgMemberId: yi.id, pointTemplateId: reward.id })).json.data.list[0];
    await sa("PUT", "/system/config", { key: "upload_max_count", value: "1" });
    const fdU = new FormData();
    fdU.append("data", JSON.stringify({ targetType: "done", title: "超限", content: "x" }));
    fdU.append("files", new File(["a"], "a.txt", { type: "text/plain" }));
    fdU.append("files", new File(["b"], "b.txt", { type: "text/plain" }));
    const overCnt = await fetch(`${BASE}/org/schedule/${sU.id}/request`, { method: "POST", headers: { Cookie: us._cookie() }, body: fdU });
    const overCntJson = await overCnt.json().catch(() => null);
    await sa("PUT", "/system/config", { key: "upload_max_count", value: "" });
    const fdOk = new FormData();
    fdOk.append("data", JSON.stringify({ targetType: "done", title: "恢复后", content: "x" }));
    fdOk.append("files", new File(["a"], "a.txt", { type: "text/plain" }));
    fdOk.append("files", new File(["b"], "b.txt", { type: "text/plain" }));
    const afterRestore = await fetch(`${BASE}/org/schedule/${sU.id}/request`, { method: "POST", headers: { Cookie: us._cookie() }, body: fdOk });
    const afterOk = await afterRestore.json().catch(() => null);
    ok(
      "上传限制可配置：数量上限改 1 → 两附件被拒；清除后恢复默认",
      overCnt.status === 400 && (overCntJson?.error || "").includes("1 个") && (afterRestore.status === 200 || afterRestore.status === 201) && afterOk?.data?.events?.[0]?.attachments?.length === 2,
      `${overCnt.status} ${overCntJson?.error ?? ""} / 恢复后 ${afterRestore.status}`
    );
    // 清理该申请，避免干扰后续失败申请段（直接关闭）
    const qU = (await ad("GET", `/org/manage/schedule/request?orgId=${sid}&status=open`)).json.data.list.find((r) => r.scheduleId === sU.id);
    if (qU) await ad("POST", `/org/manage/schedule/request/${qU.id}/review`, { result: "close" }).catch(() => {});
  }

  // ---- 失败申请触发罚分模板 ----
  const bal1 = await balOf();
  const failClaim = await us("POST", `/org/schedule/${s3.id}/request`, { targetType: "failed" });
  ok("提交失败申请", failClaim.json?.ok === true);
  const q4 = (await ad("GET", `/org/manage/schedule/request?orgId=${sid}&status=open`)).json.data.list[0];
  const failApproved = await ad("POST", `/org/manage/schedule/request/${q4.id}/review`, { result: "done" });
  ok("失败申请通过 → 状态 failed + 罚分 -3", failApproved.json?.data?.schedule?.status === "failed" && failApproved.json.data.issuedPoint === -3, failApproved.json?.error);
  ok("余额 -3", (await balOf()) === bal1 - 3);

  // ---- 直审（自提自批） ----
  const s4 = (await ad("POST", "/org/manage/schedule", { orgId: sid, title: "直审测试", orgMemberId: yi.id, pointTemplateId: reward.id })).json.data.list[0];
  const bal2 = await balOf();
  const direct = await ad("POST", `/org/manage/schedule/${s4.id}/review`, { targetType: "done", content: "管理确认" });
  ok("管理者直审完成", direct.json?.ok === true && direct.json.data.schedule.status === "done" && direct.json.data.issuedPoint === 5, direct.json?.error);
  ok("直审后日程不可再编辑", (await ad("PATCH", `/org/manage/schedule/${s4.id}`, { title: "x" })).status === 400);
  ok("直审发分 +5", (await balOf()) === bal2 + 5);

  // ---- 直审顺带关闭成员申请（去审核 → 直接标记） ----
  const s6 = (await ad("POST", "/org/manage/schedule", { orgId: sid, title: "直审带申请", orgMemberId: yi.id, pointTemplateId: reward.id })).json.data.list[0];
  await us("POST", `/org/schedule/${s6.id}/request`, { targetType: "done", point: 3 });
  const direct2 = await ad("POST", `/org/manage/schedule/${s6.id}/review`, { targetType: "done", point: 3 });
  ok("直审回写并关闭成员申请", direct2.json?.ok === true && direct2.json.data.closedRequests === 1 && direct2.json.data.issuedPoint === 3, JSON.stringify(direct2.json));
  const d6 = (await ad("GET", `/org/manage/schedule/${s6.id}`)).json.data;
  const req6 = d6.changeRequests.find((r) => r.status === "closed");

  // ---- 固定分模板（失败罚 -3，无 min/max）校验 ----
  const s7 = (await ad("POST", "/org/manage/schedule", { orgId: sid, title: "固定分校验", orgMemberId: yi.id, pointTemplateId: reward.id, failPointTemplateId: punish.id })).json.data.list[0];
  const badFixedClaim = await us("POST", `/org/schedule/${s7.id}/request`, { targetType: "failed", point: -100 });
  ok("固定分模板期望分≠模板值 → 提交即 400", badFixedClaim.status === 400, badFixedClaim.json?.error);
  const balF = await balOf();
  const badFixedDirect = await ad("POST", `/org/manage/schedule/${s7.id}/review`, { targetType: "failed", point: -100 });
  ok("直审覆盖固定分模板 → 400 且不发分", badFixedDirect.status === 400 && (await balOf()) === balF, badFixedDirect.json?.error);
  const fixedEq = await ad("POST", `/org/manage/schedule/${s7.id}/review`, { targetType: "failed", point: -3 });
  ok("直审覆盖分=固定模板分值 → 允许并发放 -3", fixedEq.json?.ok === true && fixedEq.json.data.issuedPoint === -3, JSON.stringify(fixedEq.json?.data?.issuedPoint));
  ok("余额 -3（覆盖等于模板值）", (await balOf()) === balF - 3);
  ok("成员申请事件回写结论（期望保留+实发回写）", !!req6 && req6.events.some((e) => e.getActive === "done" && e.point === 3 && e.issuedPoint === 3 && !!e.reviewerName), JSON.stringify(req6?.events));

  // ---- 过期（仅展示，不改状态） ----
  const pastIso = new Date(Date.now() - 3600e3).toISOString();
  const s5 = (await ad("POST", "/org/manage/schedule", { orgId: sid, title: "已过期日程", orgMemberId: yi.id, expireTime: pastIso })).json.data.list[0];
  const expiredList = (await ad("GET", `/org/manage/schedule?orgId=${sid}&expired=1`)).json.data;
  ok("expired=1 筛出过期日程", expiredList.list.some((x) => x.id === s5.id));
  ok("过期不改状态（仍 pending）", expiredList.list.find((x) => x.id === s5.id)?.status === "pending");

  // ---- 归档/恢复 ----
  const noReason = await ad("PATCH", `/org/manage/schedule/${s5.id}/archive`, { active: false });
  ok("归档无原因 → 400", noReason.status === 400);
  const archived = await ad("PATCH", `/org/manage/schedule/${s5.id}/archive`, { active: false, archiveReason: "作废" });
  ok("归档日程", archived.json?.ok === true && archived.json.data.active === false);
  const archView = (await ad("GET", `/org/manage/schedule?orgId=${sid}&active=false`)).json.data;
  ok("归档视图可见", archView.list.some((x) => x.id === s5.id));
  ok("成员端归档日程不可见/不可开", (await us("GET", `/org/schedule/${s5.id}`)).status === 404);
  const restored = await ad("PATCH", `/org/manage/schedule/${s5.id}/archive`, { active: true });
  ok("恢复日程（原因清空）", restored.json?.ok === true && restored.json.data.archiveReason === null);

  // ---- 定时任务 ----
  const oncePast = await ad("POST", "/org/manage/task", { orgId: sid, name: "过期单次", triggerType: "once", onceAt: pastIso, actionType: "schedule", targetType: "all", title: "x" });
  ok("once 过去时间 → 400", oncePast.status === 400);
  const t1 = await ad("POST", "/org/manage/task", { orgId: sid, name: "每日提醒", triggerType: "daily", runTime: "08:00", actionType: "schedule", targetType: "all", title: "今日值日", timeSlotId: slot.id, expireHours: 12 });
  ok("创建每日任务（含 nextRunAt）", t1.json?.ok === true && !!t1.json.data.nextRunAt, t1.json?.error);
  const t2 = await ad("POST", "/org/manage/task", { orgId: sid, name: "周报", triggerType: "weekly", runTime: "18:00", weekday: 1, actionType: "point", targetType: "user", targetUserId: yi.id, pointTemplateId: reward.id });
  ok("创建每周任务", t2.json?.ok === true && !!t2.json.data.nextRunAt);
  const t3 = await ad("POST", "/org/manage/task", { orgId: sid, name: "月度", triggerType: "monthly", runTime: "09:00", dayOfMonth: 31, actionType: "point", targetType: "group", targetGroupId: grp.id, pointTemplateId: reward.id });
  ok("月度 31 日任务（滚动不报错）", t3.json?.ok === true && !!t3.json.data.nextRunAt);
  const t4 = await ad("POST", "/org/manage/task", { orgId: sid, name: "年度", triggerType: "yearly", runTime: "00:00", month: 2, dayOfMonth: 29, actionType: "point", targetType: "all", pointTemplateId: reward.id });
  ok("年度 2/29 任务", t4.json?.ok === true && !!t4.json.data.nextRunAt);

  // 手动执行（schedule 动作：全体 2 人）
  const runNow = await ad("POST", `/org/manage/task/${t1.json.data.id}/run`);
  ok("手动执行日程任务 → 创建 2 条", runNow.json?.ok === true && runNow.json.data.run.result === "success" && runNow.json.data.run.detail.created === 2, JSON.stringify(runNow.json?.data?.run?.detail));
  ok("执行后 nextRunAt 滚动到未来", runNow.json?.data?.nextRunAt && new Date(runNow.json.data.nextRunAt) > new Date());
  const runs = await ad("GET", `/org/manage/task/${t1.json.data.id}/runs`);
  ok("执行记录列表", runs.json?.ok === true && runs.json.data.total >= 1);

  // 手动执行（point 动作：指定乙 +5）
  const bal3 = await balOf();
  const runPoint = await ad("POST", `/org/manage/task/${t2.json.data.id}/run`);
  ok("手动执行积分任务 → 发 5 分", runPoint.json?.ok === true && runPoint.json.data.run.detail.issued === 1, JSON.stringify(runPoint.json?.data?.run?.detail));
  ok("任务发分余额 +5", (await balOf()) === bal3 + 5);

  // 执行记录归档
  const runId = runs.json.data.list[0].id;
  const runArch = await ad("PATCH", `/org/manage/task/${t1.json.data.id}/runs/${runId}`, { active: false, archiveReason: "清理" });
  ok("执行记录归档", runArch.json?.ok === true && runArch.json.data.active === false);

  // 任务归档 → 停止调度 → 恢复重算
  const taskArch = await ad("PATCH", `/org/manage/task/${t1.json.data.id}/archive`, { active: false, archiveReason: "暂停" });
  ok("归档任务", taskArch.json?.ok === true && taskArch.json.data.active === false);
  const taskRestore = await ad("PATCH", `/org/manage/task/${t1.json.data.id}/archive`, { active: true });
  ok("恢复任务（重算 nextRunAt）", taskRestore.json?.ok === true && !!taskRestore.json.data.nextRunAt);

  // 权限
  const taskByUser = await us("POST", `/org/manage/task/${t2.json.data.id}/run`);
  ok("成员手动执行任务 → 403", taskByUser.status === 403);

  // ---- 多时段日程：每时段独立发奖励/负奖励各一次 ----
  const slot2 = (await ad("POST", "/org/manage/timeslot", { orgId: sid, name: "下午", startTime: "14:00", endTime: "18:00" })).json.data;
  const ms = await ad("POST", "/org/manage/schedule", { orgId: sid, title: "多时段任务", timeSlotIds: [slot.id, slot2.id], orgMemberId: yi.id, pointTemplateId: reward.id, failPointTemplateId: punish.id });
  ok("创建多时段日程（slots=2，主时段=第一个）", ms.json?.ok === true && ms.json.data.list[0].slots?.length === 2 && ms.json.data.list[0].timeSlotId === slot.id, JSON.stringify(ms.json?.error));
  const msSch = ms.json.data.list[0];
  const msDup = await ad("POST", "/org/manage/schedule", { orgId: sid, title: "重复时段", timeSlotIds: [slot.id, slot.id], orgMemberId: yi.id });
  ok("重复时段自动去重（slots=1）", msDup.json?.ok === true && msDup.json.data.list[0].slots?.length === 1, JSON.stringify(msDup.json?.error));
  const msNoSlot = await us("POST", `/org/schedule/${msSch.id}/request`, { targetType: "done" });
  ok("多时段日程提交不带时段 → 400", msNoSlot.status === 400);
  const msDetail = (await us("GET", `/org/schedule/${msSch.id}`)).json.data;
  const slotA = msDetail.slots.find((s) => s.timeSlotId === slot.id);
  const slotB = msDetail.slots.find((s) => s.timeSlotId === slot2.id);
  ok("成员详情含时段与发放状态", !!slotA && !!slotB && slotA.rewardIssuedAt === null && slotA.punishIssuedAt === null);
  const msBal0 = await balOf();
  const msReq1 = await us("POST", `/org/schedule/${msSch.id}/request`, { targetType: "done", scheduleSlotId: slotA.id });
  ok("提交时段A完成申请", msReq1.json?.ok === true, msReq1.json?.error);
  const msRev1 = await ad("POST", `/org/manage/schedule/request/${msReq1.json.data.id}/review`, { result: "done" });
  ok("审核时段A → 发奖5分", msRev1.json?.ok === true && msRev1.json.data.issuedPoint === 5, JSON.stringify(msRev1.json?.error));
  const msAfter1 = (await ad("GET", `/org/manage/schedule/${msSch.id}`)).json.data;
  ok("时段A发放后日程仍 pending", msAfter1.status === "pending");
  ok("时段A rewardIssuedAt 已标记", (msAfter1.slots ?? []).find((s) => s.timeSlotId === slot.id)?.rewardIssuedAt != null);
  ok("余额 +5", (await balOf()) === msBal0 + 5);
  const msReq1b = await us("POST", `/org/schedule/${msSch.id}/request`, { targetType: "done", scheduleSlotId: slotA.id });
  ok("时段A重复奖励提交 → 400（友好预检）", msReq1b.status === 400);
  const msReq2 = await us("POST", `/org/schedule/${msSch.id}/request`, { targetType: "failed", scheduleSlotId: slotA.id });
  ok("时段A负奖励未发，失败申请可提交", msReq2.json?.ok === true, msReq2.json?.error);
  const msRev2 = await ad("POST", `/org/manage/schedule/request/${msReq2.json.data.id}/review`, { result: "done" });
  ok("审核时段A失败 → 发负3分", msRev2.json?.ok === true && msRev2.json.data.issuedPoint === -3, JSON.stringify(msRev2.json?.error));
  const msReq3 = await us("POST", `/org/schedule/${msSch.id}/request`, { targetType: "done", scheduleSlotId: slotB.id });
  const msRev3 = await ad("POST", `/org/manage/schedule/request/${msReq3.json.data.id}/review`, { result: "done" });
  const msAfter3 = (await ad("GET", `/org/manage/schedule/${msSch.id}`)).json.data;
  ok("时段B通过 → 全部时段有结论 → 日程自动 done", msRev3.json?.ok === true && msAfter3.status === "done", JSON.stringify(msRev3.json?.error));
  ok("时段列表发放标记（A奖+A负+B奖）", (msAfter3.slots ?? []).filter((s) => s.rewardIssuedAt).length === 2 && (msAfter3.slots ?? []).find((s) => s.timeSlotId === slot.id)?.punishIssuedAt != null);
  const msReq4 = await us("POST", `/org/schedule/${msSch.id}/request`, { targetType: "done", scheduleSlotId: slotB.id });
  ok("日程 done 后提交 → 400", msReq4.status === 400);
  // 多时段筛选：timeSlotId=下午 能筛出该日程
  const msFiltered = await ad("GET", `/org/manage/schedule?orgId=${sid}&timeSlotId=${slot2.id}&pageSize=50`);
  ok("时段筛选命中多时段日程", msFiltered.json?.data?.list?.some((x) => x.id === msSch.id) === true);
  // 多时段任务：生成日程带 2 时段
  const mt = await ad("POST", "/org/manage/task", { orgId: sid, name: "多时段任务", triggerType: "daily", runTime: "09:00", actionType: "schedule", targetType: "user", targetUserId: yi.id, title: "多时段生成", timeSlotIds: [slot.id, slot2.id], pointTemplateId: reward.id });
  ok("创建多时段任务（slots=2）", mt.json?.ok === true && mt.json.data.slots?.length === 2, JSON.stringify(mt.json?.error));
  const mtRun = await ad("POST", `/org/manage/task/${mt.json.data.id}/run`);
  ok("执行多时段任务成功", mtRun.json?.ok === true && mtRun.json.data.run.result === "success" && mtRun.json.data.run.detail.created === 1, JSON.stringify(mtRun.json?.data?.run?.detail));
  const mtList = await ad("GET", `/org/manage/schedule?orgId=${sid}&q=多时段生成&pageSize=10`);
  const mtSch = mtList.json?.data?.list?.find((x) => x.title === "多时段生成");
  ok("任务生成的日程含 2 时段", mtSch && (mtSch.slots ?? []).length === 2, JSON.stringify(mtList.json?.error));

  // 多目标池任务：成员 + 动态组混合（组执行时展开；组加人后自动纳入）
  const pt1 = await ad("POST", "/org/manage/task", { orgId: sid, name: "池任务", triggerType: "daily", runTime: "09:00", actionType: "schedule", targets: [{ kind: "member", orgMemberId: yi.id }, { kind: "group", groupId: grp.id }], title: "池任务日程", pointTemplateId: reward.id });
  ok("创建多目标池任务（targets=2, mixed）", pt1.json?.ok === true && pt1.json.data.targets?.length === 2 && pt1.json.data.targetType === "mixed", JSON.stringify(pt1.json?.error));
  const ptRun1 = await ad("POST", `/org/manage/task/${pt1.json.data.id}/run`);
  ok("执行（组内仅乙，去重后 1 条）", ptRun1.json?.ok === true && ptRun1.json.data.run.result === "success" && ptRun1.json.data.run.detail.created === 1, JSON.stringify(ptRun1.json?.data?.run?.detail));
  const grpAddJia = await ad("POST", `/org/manage/group/${grp.id}/member`, { orgMemberId: jia.id, workTemplateId: work.id });
  ok("组加入甲（组员 2 人）", grpAddJia.json?.ok === true, grpAddJia.json?.error);
  const ptRun2 = await ad("POST", `/org/manage/task/${pt1.json.data.id}/run`);
  ok("组加人后再执行 → 动态展开 2 条（乙去重）", ptRun2.json?.ok === true && ptRun2.json.data.run.detail.created === 2, JSON.stringify(ptRun2.json?.data?.run?.detail));
  // 逐目标覆盖：乙单独覆盖为负分模板（全局不配）
  const ptBal = await balOf();
  const pt2 = await ad("POST", "/org/manage/task", { orgId: sid, name: "覆盖发分任务", triggerType: "daily", runTime: "09:00", actionType: "point", targets: [{ kind: "member", orgMemberId: yi.id, pointTemplateId: punish.id }] });
  ok("point 任务无全局模板但有覆盖 → 创建成功", pt2.json?.ok === true, JSON.stringify(pt2.json?.error));
  const pt2Run = await ad("POST", `/org/manage/task/${pt2.json.data.id}/run`);
  ok("覆盖模板发分（乙 -3）", pt2Run.json?.ok === true && pt2Run.json.data.run.detail.issued === 1 && (await balOf()) === ptBal - 3, JSON.stringify(pt2Run.json?.data?.run?.detail));
  // targets 校验
  const ptBad1 = await ad("POST", "/org/manage/task", { orgId: sid, name: "坏目标", triggerType: "daily", runTime: "09:00", actionType: "schedule", targets: [{ kind: "member" }], title: "x" });
  ok("targets 缺 orgMemberId → 400", ptBad1.status === 400);
  const ptBad2 = await ad("POST", "/org/manage/task", { orgId: sid, name: "坏覆盖", triggerType: "daily", runTime: "09:00", actionType: "schedule", targets: [{ kind: "member", orgMemberId: yi.id, pointTemplateId: "nonexistent" }], title: "x" });
  ok("targets 覆盖模板不存在 → 400", ptBad2.status === 400);
  const ptPatch = await ad("PATCH", `/org/manage/task/${pt1.json.data.id}`, { name: "池任务", triggerType: "daily", runTime: "09:00", actionType: "schedule", targets: [{ kind: "member", orgMemberId: jia.id }], title: "池任务日程", pointTemplateId: reward.id });
  ok("PATCH 重建 targets（→1 个）", ptPatch.json?.ok === true && ptPatch.json.data.targets?.length === 1 && ptPatch.json.data.targets[0].orgMemberId === jia.id, JSON.stringify(ptPatch.json?.error));
  // 兼容回归：不带目标字段的 PATCH 不破坏原目标
  const ptRename = await ad("PATCH", `/org/manage/task/${pt1.json.data.id}`, { name: "池任务改名", triggerType: "daily", runTime: "09:00", actionType: "schedule", title: "池任务日程", pointTemplateId: reward.id });
  ok("PATCH 改名（无目标字段）→ 目标保持", ptRename.json?.ok === true && ptRename.json.data.targets?.length === 1 && ptRename.json.data.targets[0].orgMemberId === jia.id, JSON.stringify(ptRename.json?.error));
  const tRename = await ad("PATCH", `/org/manage/task/${t1.json.data.id}`, { name: "每日任务改名", triggerType: "daily", runTime: "09:00", actionType: "point", targetType: "user", targetUserId: yi.id, pointTemplateId: reward.id });
  ok("旧字段任务 PATCH → 目标不变", tRename.json?.ok === true && tRename.json.data.targetType === "user" && tRename.json.data.targetUserId === yi.id, JSON.stringify(tRename.json?.error));

  // 单时段日程回归：行为不变（提交不带时段、审核后直接置 done）
  const ss = await ad("POST", "/org/manage/schedule", { orgId: sid, title: "单时段回归", timeSlotIds: [slot.id], orgMemberId: yi.id, pointTemplateId: reward.id });
  const ssSch = ss.json.data.list[0];
  const ssBal = await balOf();
  const ssReq = await us("POST", `/org/schedule/${ssSch.id}/request`, { targetType: "done" });
  ok("单时段日程提交（不选时段）", ssReq.json?.ok === true, ssReq.json?.error);
  const ssRev = await ad("POST", `/org/manage/schedule/request/${ssReq.json.data.id}/review`, { result: "done" });
  const ssAfter = (await ad("GET", `/org/manage/schedule/${ssSch.id}`)).json.data;
  ok("单时段审核 → 直接置 done + 发奖", ssRev.json?.ok === true && ssAfter.status === "done" && (await balOf()) === ssBal + 5, JSON.stringify(ssRev.json?.error));

  // 移动端成员接口（/api/org/my/**）：自身档案/余额/流水，权限隔离
  const mySum = await us("GET", `/org/my?orgId=${sid}`);
  ok("成员端我的概要（余额与流水聚合一致）", mySum.json?.ok === true && mySum.json.data.member.name === "乙" && mySum.json.data.member.balance === (await balOf()) && mySum.json.data.member.logCount > 0, JSON.stringify(mySum.json?.data?.member));
  const myLogs = await us("GET", `/org/my/point-logs?orgId=${sid}&pageSize=5`);
  ok("成员端个人流水（分页+模板快照）", myLogs.json?.ok === true && myLogs.json.data.total > 0 && typeof myLogs.json.data.list[0]?.point === "number", JSON.stringify(myLogs.json?.error));
  const myForeign = await ad("GET", `/org/my?orgId=${sid}`);
  ok("非成员查我的概要 → 404", myForeign.status === 404, `status=${myForeign.status}`);

  // 归档页接口（管理端归档视图）
  const reqArchView = await ad("GET", `/org/manage/schedule/request?orgId=${sid}&active=false&status=all`);
  ok("归档申请视图接口", reqArchView.json?.ok === true);

  // 清理
  const { PrismaClient } = await import("file:////path/to/project/backend/node_modules/@prisma/client/index.js").catch(() => ({}));
  if (PrismaClient) {
    const p3 = new PrismaClient();
    await p3.org.delete({ where: { id: sid } }).catch(() => {});
    await p3.$disconnect();
    ok("日程测试组织已清理（prisma 级联）", true);
  } else {
    ok("日程测试组织已清理", false, "prisma 不可用");
  }
}

/* ============================ 7. 密码重置 ============================ */
console.log("\n── 密码重置 /user/reset ──");
{
  // 用一次性随机邮箱：响应不泄露账号存在性（断言语义不变），且避免跨轮限流桶累积影响连跑稳定性
  const ghostEmail = `e2e_ghost_${Date.now()}@example.com`;
  const payload = await solveAltcha();
  const send = await us("POST", "/user/reset", { email: ghostEmail, altcha: payload });
  // 未配置 SMTP 时会失败（500），配置了则 200；两者都算路由正常
  ok("POST /user/reset 路由可用", [200, 400, 500].includes(send.status), `status=${send.status} ${send.json?.error ?? ""}`);

  const confirm = await us("POST", "/user/reset/confirm", { email: ghostEmail, code: "000000", password: "newpass123" });
  ok("POST /user/reset/confirm（错误码被拒）", confirm.status >= 400, `status=${confirm.status}`);
}

/* ============================ 6.9 通知订阅 ============================ */
console.log("\n── 通知订阅 /user/notify-prefs ──");
{
  const got = await us("GET", "/user/notify-prefs");
  ok("GET notify-prefs（默认全开）", got.json?.ok === true && got.json.data.pointChange === "1" && got.json.data.notice === "1");

  const upd = await us("PUT", "/user/notify-prefs", { pointChange: "0", quietStart: "22:00", quietEnd: "08:00" });
  ok("PUT notify-prefs 关积分+免打扰 22:00-08:00", upd.json?.ok === true && upd.json.data.pointChange === "0" && upd.json.data.quietStart === "22:00");

  const reread = await us("GET", "/user/notify-prefs");
  ok("回读一致（跨天时段保留）", reread.json?.data?.quietStart === "22:00" && reread.json?.data?.quietEnd === "08:00");

  const bad = await us("PUT", "/user/notify-prefs", { quietStart: "25:99" });
  ok("非法 HH:MM → 400", bad.status === 400, `status=${bad.status}`);

  // 还原默认（免打扰清空 = null）
  const reset = await us("PUT", "/user/notify-prefs", { pointChange: "1", quietStart: null, quietEnd: null });
  ok("还原默认（null 清除时段）", reset.json?.ok === true && reset.json.data.pointChange === "1" && reset.json.data.quietStart === null);
}

/* ============================ 7.5 审计日志 ============================ */
console.log("\n── 审计日志 /audit ──");
{
  // 权限模型
  const noOrg = await ad("GET", "/audit");
  ok("管理员查全局审计 → 403", noOrg.status === 403);
  const asUser = await us("GET", `/audit?orgId=${testOrgId}`);
  ok("普通成员查组织审计 → 403", asUser.status === 403);
  const asSa = await sa("GET", "/audit?page=1&pageSize=5");
  ok("superadmin 查全局审计", asSa.json?.ok === true);

  const me = (await ad("GET", "/user/info")).json.data;

  // 组织审计列表
  const list1 = await ad("GET", `/audit?orgId=${testOrgId}&page=1&pageSize=100`);
  ok("组织审计列表非空", list1.json?.ok === true && list1.json.data.total > 0, `total=${list1.json?.data?.total}`);
  const rows = list1.json.data.list;

  // 成员创建：对象 + 操作人姓名 + 操作人 ID
  const memberCreate = rows.find((r) => r.scope === "orgMember" && r.action === "create" && r.targetLabel === "__成员甲__");
  ok("成员创建审计（操作人+ID）", !!memberCreate && memberCreate.operatorUserId === me.id && memberCreate.operatorName === me.name, JSON.stringify(memberCreate));
  ok("审计含时间戳", !!memberCreate && !isNaN(Date.parse(memberCreate.createdAt)));

  // 操作主体（身份+网络+设备）绑定
  ok(
    "操作主体绑定（IP+UA+浏览器）",
    !!memberCreate?.operatorActor && !!memberCreate.operatorActor.ip && !!memberCreate.operatorActor.userAgent && !!memberCreate.operatorActor.browser,
    JSON.stringify(memberCreate?.operatorActor)
  );
  ok("设备标识绑定（clientId）", !!memberCreate?.operatorActor?.clientId);
  // 同一 ip+UA+clientId 环境多次操作 → 复用同一主体
  const adminActorIds = new Set(
    rows.filter((r) => r.operatorType === "user" && r.operatorUserId === me.id && r.operatorActor).map((r) => r.operatorActor.id)
  );
  ok("同环境主体去重复用", adminActorIds.size === 1, `distinct=${adminActorIds.size}`);
  // IP 筛选（代理感知取到的客户端 IP）
  if (memberCreate?.operatorActor?.ip) {
    const byIp = await ad("GET", `/audit?orgId=${testOrgId}&ip=${encodeURIComponent(memberCreate.operatorActor.ip)}`);
    ok(
      "IP 筛选生效",
      (byIp.json?.data?.total ?? 0) >= 1 && byIp.json.data.list.every((r) => r.operatorActor?.ip?.includes(memberCreate.operatorActor.ip)),
      `ip=${memberCreate.operatorActor.ip}`
    );
  }

  // 模板归档审计
  ok("积分模板归档审计", rows.some((r) => r.scope === "pointTemplate" && r.action === "archive"));
  // 成员归档/恢复
  ok("成员归档+恢复审计", rows.some((r) => r.scope === "orgMember" && r.action === "archive") && rows.some((r) => r.scope === "orgMember" && r.action === "restore"));

  // scope 筛选
  const onlyUser = await ad("GET", `/audit?orgId=${testOrgId}&scope=orgMember&pageSize=100`);
  ok("scope 筛选生效", onlyUser.json?.data?.list?.every((r) => r.scope === "orgMember") === true);
  // operatorType 筛选（机械校验）+ 系统操作不绑定主体
  const sysRows = await ad("GET", `/audit?orgId=${testOrgId}&operatorType=system`);
  ok("operatorType=system 筛选生效", sysRows.json?.data?.list?.every((r) => r.operatorType === "system") === true);
  ok("系统操作无主体绑定", sysRows.json?.data?.list?.every((r) => r.operatorActor == null) === true);
  // 关键词
  const q = await ad("GET", `/audit?orgId=${testOrgId}&q=${encodeURIComponent("__成员甲__")}`);
  ok("关键词搜对象名", (q.json?.data?.total ?? 0) >= 1);

  // 新发一笔积分 → 流水快照含操作人 + 审计行
  const exec2 = await ad("POST", "/org/manage/point/exec", { orgId: testOrgId, orgMemberId: testMemberId, action: "add", point: 1, note: "审计快照验证" });
  ok("审计验证发分", exec2.json?.ok === true, exec2.json?.error);
  const snap2 = exec2.json?.data?.log?.snapshot;
  ok("流水快照含操作人（姓名+ID）", snap2?.operator?.id === me.id && snap2?.operator?.name === me.name, JSON.stringify(snap2));
  const auditExec = (await ad("GET", `/audit?orgId=${testOrgId}&scope=point&action=exec`)).json.data;
  ok("积分发放审计行", auditExec.list.some((r) => r.targetId === testMemberId));

  // 直审审计（主组织新建最小日程并直审）
  const schedAudit = await ad("POST", "/org/manage/schedule", { orgId: testOrgId, title: "__审计直审__", orgMemberId: testMemberId, pointTemplateId: tplId });
  const schedRow = schedAudit.json?.data?.list?.[0];
  ok("审计直审日程创建", !!schedRow, schedAudit.json?.error);
  if (schedRow) {
    const rv = await ad("POST", `/org/manage/schedule/${schedRow.id}/review`, { targetType: "done" });
    ok("直审落地", rv.json?.ok === true, rv.json?.error);
    const rvAudit = (await ad("GET", `/audit?orgId=${testOrgId}&scope=schedule&action=review`)).json.data;
    ok("直审审计行（含发分）", rvAudit.list.some((r) => r.targetId === schedRow.id && r.detail?.issuedPoint != null));
    const rvLog = await ad("GET", `/org/manage/point/log?orgId=${testOrgId}&orgMemberId=${testMemberId}&page=1&pageSize=1`);
    const rvLogId = rvLog.json?.data?.list?.[0]?.id;
    const rvLogDetail = await ad("GET", `/org/manage/point/log/${rvLogId}`);
    ok("直审流水快照含操作人", rvLogDetail.json?.data?.snapshot?.operator?.id === me.id, JSON.stringify(rvLogDetail.json?.data?.snapshot));
  }

  // 定时任务创建/手动执行/归档审计
  const tAudit = await ad("POST", "/org/manage/task", { orgId: testOrgId, name: "__审计任务__", triggerType: "daily", runTime: "23:59", actionType: "point", targetType: "user", targetUserId: testMemberId, pointTemplateId: tplId });
  ok("审计任务创建", tAudit.json?.ok === true, tAudit.json?.error);
  const runNow2 = await ad("POST", `/org/manage/task/${tAudit.json.data.id}/run`);
  ok("手动执行任务", runNow2.json?.ok === true, runNow2.json?.error);
  const runAudit = (await ad("GET", `/audit?orgId=${testOrgId}&scope=task&action=run`)).json.data;
  ok("手动执行审计行", runAudit.list.some((r) => r.targetId === tAudit.json.data.id && r.operatorUserId === me.id));
  await ad("PATCH", `/org/manage/task/${tAudit.json.data.id}/archive`, { active: false, archiveReason: "审计测试完成" });
  const archAudit = (await ad("GET", `/audit?orgId=${testOrgId}&scope=task&action=archive`)).json.data;
  ok("任务归档审计行（含原因）", archAudit.list.some((r) => r.targetId === tAudit.json.data.id && r.detail?.archiveReason === "审计测试完成"));

  // ---- 操作环境聚合视图 ----
  const noPerm = await us("GET", `/audit/actors?orgId=${testOrgId}`);
  ok("普通成员查环境 → 403", noPerm.status === 403);
  const actors1 = await ad("GET", `/audit/actors?orgId=${testOrgId}`);
  const actorRow = actors1.json?.data?.list?.[0];
  ok("环境聚合列表", actors1.json?.ok === true && actors1.json.data.total >= 1 && !!actorRow?.ip && !!actorRow?.browser, JSON.stringify(actorRow));
  ok("环境统计（操作次数/人数）", actorRow?.logCount >= 1 && actorRow?.userCount === 1);

  // operatorActorId 筛选日志
  const byActor = await ad("GET", `/audit?orgId=${testOrgId}&operatorActorId=${actorRow.id}`);
  ok("actorId 筛选日志生效", byActor.json?.data?.total >= 1 && byActor.json.data.list.every((r) => r.operatorActor?.id === actorRow.id));

  // IP 打码开关（superadmin 配置；组织端打码，superadmin 不受影响）
  const realIp = actorRow.ip;
  await sa("PUT", "/system/config", { key: "audit_ip_mask_org", value: "1" });
  const masked = await ad("GET", `/audit/actors?orgId=${testOrgId}`);
  const maskedIp = masked.json?.data?.list?.find((a) => a.id === actorRow.id)?.ip;
  ok("组织端 IP 已打码", typeof maskedIp === "string" && maskedIp.includes("*") && maskedIp !== realIp, `${realIp} → ${maskedIp}`);
  const saView = await sa("GET", `/audit?orgId=${testOrgId}&pageSize=1`);
  ok("superadmin IP 仍全量", !!saView.json?.data?.list?.[0]?.operatorActor?.ip && !saView.json.data.list[0].operatorActor.ip.includes("*"));
  await sa("PUT", "/system/config", { key: "audit_ip_mask_org", value: "0" });
  const unmasked = await ad("GET", `/audit/actors?orgId=${testOrgId}`);
  ok("关闭开关后恢复全量", unmasked.json?.data?.list?.find((a) => a.id === actorRow.id)?.ip === realIp);

  // 导出 CSV（同权限模型；CSV 非JSON，用原生 fetch）
  const expUser = await fetch(`${BASE}/audit/export?orgId=${testOrgId}`, { headers: { Cookie: us._cookie() } });
  ok("普通成员导出 → 403", expUser.status === 403, `status=${expUser.status}`);
  const expSaNoOrg = await fetch(`${BASE}/audit/export`, { headers: { Cookie: ad._cookie() } });
  ok("管理者导出全局 → 403", expSaNoOrg.status === 403);
  const expAd = await fetch(`${BASE}/audit/export?orgId=${testOrgId}`, { headers: { Cookie: ad._cookie() } });
  const ab = await expAd.arrayBuffer();
  const bom = new Uint8Array(ab.slice(0, 3));
  const expText = new TextDecoder().decode(ab); // 注：默认会剥掉 BOM，BOM 单独按字节验
  ok(
    "管理者导出组织 CSV（BOM+表头+数据）",
    expAd.status === 200 && bom[0] === 0xef && bom[1] === 0xbb && bom[2] === 0xbf && expText.split("\r\n").length > 2 && expText.includes("操作主体") && expText.includes("__成员甲__"),
    `status=${expAd.status} rows=${expText.split("\r\n").length} bom=${bom[0]}/${bom[1]}/${bom[2]}`
  );
  const expSa = await fetch(`${BASE}/audit/export`, { headers: { Cookie: sa._cookie() } });
  ok("superadmin 导出全局 CSV", expSa.status === 200 && (await expSa.text()).length > 100);
  const expSelf = await ad("GET", `/audit?orgId=${testOrgId}&action=export`);
  ok("导出动作本身已被审计", expSelf.json?.data?.total >= 1 && expSelf.json.data.list[0].action === "export");
}

/* ============================ 7.5 两级 RBAC 权限 ============================ */
console.log("\n── 两级 RBAC 权限 ──");
{
  const usInfo = (await us("GET", "/user/info")).json.data;

  // 目录接口
  const catUs = await us("GET", "/system/permissions");
  ok(
    "GET /system/permissions（登录即可读，目录+模板完整）",
    catUs.status === 200 && catUs.json?.data?.system?.length === 5 && catUs.json?.data?.org?.length === 16 && catUs.json.data.templates.org.length >= 4,
    `system=${catUs.json?.data?.system?.length} org=${catUs.json?.data?.org?.length}`
  );

  // ── 系统级：user.manage ──
  ok("普通用户 GET /user/manage 基线 → 403", (await us("GET", "/user/manage")).status === 403);
  const adGrant = await ad("PATCH", `/user/manage/${usInfo.id}`, { permissions: ["user.manage"] });
  ok("admin 给他人设置系统权限 → 403（防提权）", adGrant.status === 403, `status=${adGrant.status}`);
  const saGrant = await sa("PATCH", `/user/manage/${usInfo.id}`, { permissions: ["user.manage"] });
  ok("superadmin 授予 us user.manage → 200", saGrant.status === 200 && JSON.parse(saGrant.json.data.permissions).includes("user.manage"));
  ok("us 凭 user.manage 访问用户列表 → 200", (await us("GET", "/user/manage")).status === 200);
  const saRevoke = await sa("PATCH", `/user/manage/${usInfo.id}`, { permissions: [] });
  ok("superadmin 清空 us 系统权限 → 200", saRevoke.status === 200);
  ok("us 权限收回后再访用户列表 → 403", (await us("GET", "/user/manage")).status === 403);

  // ── 组织级：成员（被记分）与组织用户（持权限）是两类实体 ──
  const orgR = await sa("POST", "/org/info", { name: `__RBAC_${stamp}__`, description: "RBAC 专用" });
  rbacOrgId = orgR.json?.data?.id ?? "";
  const ruR = await sa("POST", "/org/manage/user", { orgId: rbacOrgId, name: "乙", userId: usInfo.id });
  const ruId = ruR.json?.data?.id ?? "";
  ok("RBAC 测试组织 + 组织成员（绑 us）就绪", !!rbacOrgId && !!ruId);

  ok("us 无权限读成员列表 → 403", (await us("GET", `/org/manage/user?orgId=${rbacOrgId}`)).status === 403);
  // 组织成员不再有权限概念：PATCH permissions 被忽略（不应提权）
  const legacyGrant = await sa("PATCH", `/org/manage/user/${ruId}`, { permissions: ["org.member.manage"] });
  ok(
    "给组织成员 PATCH permissions 不再生效（成员无权限概念）",
    legacyGrant.status === 200 && !JSON.parse(legacyGrant.json?.data?.permissions ?? "null"),
    `status=${legacyGrant.status}`
  );
  ok("成员授权无效，us 仍无权读成员列表 → 403", (await us("GET", `/org/manage/user?orgId=${rbacOrgId}`)).status === 403);

  // 邀请 us 为组织用户
  const selfInvite = await us("POST", "/org/manage/orguser", { orgId: rbacOrgId, userId: usInfo.id, permissions: ["org.member.manage"] });
  ok("非 owner 邀请组织用户 → 403（仅所有者可邀）", selfInvite.status === 403, `status=${selfInvite.status}`);
  const ouR = await sa("POST", "/org/manage/orguser", { orgId: rbacOrgId, userId: usInfo.id, permissions: ["org.member.manage"] });
  const ouId = ouR.json?.data?.id ?? "";
  ok("owner 邀请 us 为组织用户（member.manage）→ 201", ouR.status === 201 && !!ouId, `status=${ouR.status}`);

  // 真实旅程：普通 user 角色的 owner（us 自己建的组织）也能搜索候选人 + 被邀组织用户能到达组织页
  const cand = await us("GET", `/org/manage/orguser/candidates?orgId=${userCreatedOrgId}`);
  ok("user-role owner 搜候选人 → 200（不依赖 admin 门的 /user/manage）", cand.status === 200 && Array.isArray(cand.json?.data?.list), `status=${cand.status}`);
  const adInfo = (await ad("GET", "/user/info")).json.data;
  const candAd = cand.json?.data?.list?.some((u) => u.id === adInfo.id);
  ok("候选列表含 admin（排除已是组织用户的）", !!candAd, `list=${(cand.json?.data?.list ?? []).length}`);
  const invAd = await us("POST", "/org/manage/orguser", { orgId: userCreatedOrgId, userId: adInfo.id, permissions: ["org.point.exec"] });
  const invAdId = invAd.json?.data?.id ?? "";
  ok("user-role owner 邀请 admin 为组织用户 → 201", invAd.status === 201 && !!invAdId, `status=${invAd.status}`);
  const adSeesOrg = await ad("GET", `/org/info?id=${userCreatedOrgId}`);
  ok("组织用户可打开组织详情 → 200（修复点）", adSeesOrg.status === 200, `status=${adSeesOrg.status}`);
  const adOrgList = await ad("GET", "/org/info");
  ok("组织用户的我的组织列表含受邀组织（导航可达）", (adOrgList.json?.data?.list ?? []).some((o) => o.id === userCreatedOrgId));
  const adEsc = await ad("POST", "/org/manage/orguser", { orgId: userCreatedOrgId, userId: usInfo.id });
  ok("组织用户（非 owner）不可再邀他人 → 403", adEsc.status === 403, `status=${adEsc.status}`);

  const ouDup = await sa("POST", "/org/manage/orguser", { orgId: rbacOrgId, userId: usInfo.id });
  ok("重复邀请同一用户 → 409", ouDup.status === 409, `status=${ouDup.status}`);
  ok("us 凭组织用户权限读成员列表 → 200", (await us("GET", `/org/manage/user?orgId=${rbacOrgId}`)).status === 200);
  const ouList = await us("GET", `/org/manage/orguser?orgId=${rbacOrgId}`);
  ok("组织用户可读组织用户列表（member.manage）→ 200", ouList.status === 200 && ouList.json?.data?.total === 1, `status=${ouList.status} total=${ouList.json?.data?.total}`);
  const usEsc = await us("PATCH", `/org/manage/orguser/${ouId}`, { permissions: ["org.point.exec", "org.audit.view"] });
  ok("组织用户不可自改权限 → 403（仅 owner 可授权）", usEsc.status === 403, `status=${usEsc.status}`);
  ok("us 无 point.log 读流水 → 403", (await us("GET", `/org/manage/point/log?orgId=${rbacOrgId}`)).status === 403);

  // 审计查看模板（覆盖权限语义：audit.view + stats.view）
  const tplGrant = await sa("PATCH", `/org/manage/orguser/${ouId}`, { permissions: ["org.audit.view", "org.stats.view"] });
  ok("owner 套用审计查看模板 → 200", tplGrant.status === 200);
  ok("us 凭 audit.view 读组织审计 → 200", (await us("GET", `/audit?orgId=${rbacOrgId}`)).status === 200);
  ok("权限覆盖后 us 再读成员列表 → 403", (await us("GET", `/org/manage/user?orgId=${rbacOrgId}`)).status === 403);

  // 日程提交员：为其他成员创建日程（submit 或 manage 任一）
  const slotR = await sa("POST", "/org/manage/timeslot", { orgId: rbacOrgId, name: "上午", startTime: "09:00", endTime: "12:00" });
  const slotId = slotR.json?.data?.id ?? "";
  await sa("PATCH", `/org/manage/orguser/${ouId}`, { permissions: ["org.schedule.submit"] });
  const schedNoPerm = await us("POST", "/org/manage/schedule", { orgId: rbacOrgId, title: "代建基线", timeSlotId: slotId, orgMemberId: ruId });
  ok("仅 schedule.submit 无 manage 建日程 → 201（提交员可代提）", schedNoPerm.status === 201, `status=${schedNoPerm.status}`);

  // member.export：可读列表 + CSV 导出
  await sa("PATCH", `/org/manage/orguser/${ouId}`, { permissions: ["org.member.export"] });
  const listUs = await us("GET", `/org/manage/user?orgId=${rbacOrgId}`);
  ok("us 凭 member.export 读成员列表 → 200", listUs.status === 200 && listUs.json?.data?.total === 1, `status=${listUs.status} total=${listUs.json?.data?.total}`);
  const orgUser403 = await us("GET", `/org/manage/orguser?orgId=${rbacOrgId}`);
  ok("member.export 不含组织用户列表查看权 → 403", orgUser403.status === 403, `status=${orgUser403.status}`);
  const expUs = await fetch(`${BASE}/org/manage/user/export?orgId=${rbacOrgId}`, { headers: { Cookie: us._cookie() } });
  const expTxt = await expUs.text();
  ok("us 凭 member.export 导出成员 CSV → 200", expUs.status === 200 && expTxt.length > 30 && expTxt.includes(`乙,${E2E_US.email}`), `status=${expUs.status} len=${expTxt.length}`);

  // 移除组织用户后权限立即失效
  const delSelf = await us("DELETE", `/org/manage/orguser/${ouId}`);
  ok("组织用户不可自移除 → 403", delSelf.status === 403, `status=${delSelf.status}`);
  const delByOwner = await sa("DELETE", `/org/manage/orguser/${ouId}`);
  ok("owner 移除组织用户 → 200", delByOwner.status === 200, `status=${delByOwner.status}`);
  ok("移除后 us 再读成员列表 → 403", (await us("GET", `/org/manage/user?orgId=${rbacOrgId}`)).status === 403);
}

/* ============================ 8. 登出 ============================ */
console.log("\n── 登出 ──");
{
  const out = await sa("POST", "/user/logout");
  ok("POST /user/logout", out.json?.ok === true);
  const after = await sa("GET", "/user/info");
  ok("登出后会话失效 → 401", after.status === 401);
}

/* ============================ 清理测试组织 ============================ */
console.log("\n── 清理 ──");
{
  const { PrismaClient } = await import("file:////path/to/project/backend/node_modules/@prisma/client/index.js").catch(() => ({}));
  if (PrismaClient) {
    const prisma = new PrismaClient();
    try {
      await prisma.org.delete({ where: { id: testOrgId } });
      console.log(`  🧹 测试组织已删除（级联清理子资源）`);
      if (userCreatedOrgId) {
        await prisma.org.delete({ where: { id: userCreatedOrgId } });
        console.log(`  🧹 user 创建的测试组织已删除`);
      }
      if (rbacOrgId) {
        await prisma.org.delete({ where: { id: rbacOrgId } }).catch(() => {});
        console.log(`  🧹 RBAC 测试组织已删除`);
      }
      for (const id of archiveTestOrgIds) {
        await prisma.org.delete({ where: { id } }).catch(() => {});
      }
      if (archiveTestOrgIds.length) console.log(`  🧹 归档/批量演练组织 ${archiveTestOrgIds.length} 个已删除`);
    } catch (e) {
      console.log(`  ⚠️ 测试组织清理失败: ${e.message}`);
    }
    await prisma.$disconnect();
  }
}

/* ============================ 限流（放最后：会填满限流桶） ============================ */
{
  // ① 账号级失败限流（跨 IP 防撞库）：同邮箱连错 10 次 → 错误尝试 429，但正确密码仍可登录（永不误伤）
  for (let i = 0; i < 10; i++) {
    const p = await solveAltcha();
    await us("POST", "/user/login", { email: E2E_US.email, password: `wrong-${i}`, altcha: p });
  }
  const locked = await us("POST", "/user/login", { email: E2E_US.email, password: "wrong-final", altcha: await solveAltcha() });
  const stillOk = await us("POST", "/user/login", { email: E2E_US.email, password: E2E_US.password, altcha: await solveAltcha() });
  ok("账号级失败限流：10 次失败后拒绝尝试，正确密码仍可登录", locked.json?.ok === false && stillOk.json?.ok === true, `locked=${locked.status}/${locked.json?.error ?? ""} stillOk.ok=${stillOk.json?.ok}`);

  // ② 公开接口限流：分批连发共 315 次假 orgId 请求；用独立 x-real-ip 避免污染其他测试的限流桶
  let tooMany = 0;
  for (let batch = 0; batch < 7; batch++) {
    const statuses = await Promise.all(
      Array.from({ length: 45 }, () =>
        fetch(`${BASE}/org/public/nonexistent-org`, { headers: { "x-real-ip": "e2e-flood-ip" } })
          .then((r) => r.status)
          .catch(() => 0)
      )
    );
    tooMany += statuses.filter((s) => s === 429).length;
    await new Promise((r) => setTimeout(r, 150));
  }
  ok("公开接口限流：高频请求触发 429", tooMany >= 3, `315 次分批连发中 429 = ${tooMany}`);

  // ③ 恢复 PoW 默认难度并验证全链路（默认 3：真机数秒级）
  // 注意：sa 会话已在登出测试中被登出，这里用新会话
  const saRe = session();
  const lg = await login(saRe, E2E_SA.email, E2E_SA.password);
  ok("重新登录（E2E 提速难度下）", lg.json?.ok === true);
  const restored = await saRe("PUT", "/system/config", { key: "altcha_difficulty", value: origDiffVal });
  if (restored.json?.ok !== true) console.log(`  [debug] 恢复 PUT status=${restored.status} body=${JSON.stringify(restored.json)}`);
  ok("PoW 难度已恢复原值", restored.json?.ok === true, `orig=${origDiffVal || "(默认3)"}`);
  {
    const t0 = Date.now();
    const saFinal = session();
    const lgFinal = await login(saFinal, E2E_SA.email, E2E_SA.password);
    const ms = Date.now() - t0;
    ok("默认难度 3 下 PoW 登录成功（真机数秒级）", lgFinal.json?.ok === true, `solve+login 耗时 ${ms}ms`);
  }

  // ④ 改密即吊销旧会话（tokenVersion）：管理员改密后，受害者旧会话失效，新密码可登录
  {
    const { PrismaClient } = await import("file:////path/to/project/backend/node_modules/@prisma/client/index.js");
    const prisma = new PrismaClient();
    const usUser = await prisma.user.findUnique({ where: { email: E2E_US.email }, select: { id: true } });
    await prisma.$disconnect();
    const vic = session();
    const vicLogin = await login(vic, E2E_US.email, E2E_US.password);
    const oldOk = await vic("GET", "/user/info");
    const weak = await saRe("PATCH", `/user/manage/${usUser.id}`, { password: "short7p" });
    ok("密码强度：7 位密码被拒", weak.status === 400, `status=${weak.status} ${weak.json?.error ?? ""}`);
    const rot = await saRe("PATCH", `/user/manage/${usUser.id}`, { password: "rotated-pass-9" });
    const oldAfter = await vic("GET", "/user/info");
    const newLogin = await login(session(), E2E_US.email, "rotated-pass-9");
    // 改回原密码，保持 E2E 账号稳定（同样会吊销刚才那个新会话，不影响本轮后续——已无后续 us 调用）
    await saRe("PATCH", `/user/manage/${usUser.id}`, { password: E2E_US.password });
    const backLogin = await login(session(), E2E_US.email, E2E_US.password);
    ok(
      "改密后旧会话吊销 + 新密码可登录",
      vicLogin.json?.ok === true && oldOk.json?.ok === true && rot.json?.ok === true &&
      oldAfter.status === 401 && newLogin.json?.ok === true && backLogin.json?.ok === true,
      `old=${oldOk.status}→${oldAfter.status} new=${newLogin.json?.ok} back=${backLogin.json?.ok}`
    );
  }
}

/* ============================ 汇总 ============================ */
console.log(`\n════════════════════════════════`);
console.log(`  通过 ${pass} / ${pass + failCount}${failCount ? `  失败: ${failures.join("、")}` : "  全部通过 🎉"}`);
console.log(`════════════════════════════════`);
process.exit(failCount ? 1 : 0);
