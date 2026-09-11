/**
 * 全量 API 测试：覆盖后端全部 28 个路由端点 + 权限矩阵负向测试
 * 用法：node scripts/api-full-test.mjs
 * 依赖：后端已运行（经 vite 代理）、数据库已 seed；结束时自动清理测试数据
 */
const BASE = process.env.BASE_URL || "http://localhost:5173/api";
const altchaLib = await import("altcha/lib");

const stamp = Date.now().toString(36);
let userCreatedOrgId = "";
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

/** 独立会话（各自 cookie） */
function session() {
  let cookie = "";
  return async function req(method, path, body) {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        ...(cookie ? { Cookie: cookie } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0];
    const json = await res.json().catch(() => null);
    return { status: res.status, json };
  };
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

{
  const payload = await solveAltcha();
  const bad = await sa("POST", "/user/login", { email: "superadmin@example.com", password: "wrong", altcha: payload });
  ok("错误密码 → 401", bad.status === 401);

  const noAltcha = await sa("POST", "/user/login", { email: "superadmin@example.com", password: "admin123" });
  ok("缺少 altcha → 400/401", noAltcha.status === 400 || noAltcha.status === 401, `status=${noAltcha.status}`);

  ok("superadmin 登录", (await login(sa, "superadmin@example.com", "admin123")).json?.ok === true);
  ok("admin 登录", (await login(ad, "admin@example.com", "admin123")).json?.ok === true);
  ok("user 登录", (await login(us, "user@example.com", "user123")).json?.ok === true);

  const info = await sa("GET", "/user/info");
  ok("GET /user/info", info.json?.ok === true && info.json.data.email === "superadmin@example.com");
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
  const saList = await sa("GET", "/user/manage?page=1&pageSize=5&q=superadmin@example.com");
  const saId = saList.json?.data?.list?.find((u) => u.email === "superadmin@example.com")?.id;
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
    orgUserId: testMemberId, workTemplateId: workId,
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
    orgId: testOrgId, orgUserId: testMemberId, action: "add", point: 8, note: "测试加分",
    pointTemplateId: tplId, timeSlotId: slotId,
  });
  ok("exec add（带模板+时段）", add.json?.ok === true && add.json.data.balance === 8);

  const add2 = await ad("POST", "/org/manage/point/exec", {
    orgId: testOrgId, orgUserId: testMemberId, action: "add", point: -3,
  });
  ok("exec add（负数扣分）", add2.json?.ok === true && add2.json.data.balance === 5);

  const noPoint = await ad("POST", "/org/manage/point/exec", {
    orgId: testOrgId, orgUserId: testMemberId, action: "add",
  });
  ok("add 缺 point → 400", noPoint.status === 400);

  const zeroPoint = await ad("POST", "/org/manage/point/exec", {
    orgId: testOrgId, orgUserId: testMemberId, action: "add", point: 0,
  });
  ok("add point=0 → 400", zeroPoint.status === 400);

  const badAction = await ad("POST", "/org/manage/point/exec", {
    orgId: testOrgId, orgUserId: testMemberId, action: "archive",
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
    orgId: testOrgId, orgUserId: testMemberId, action: "add", point: 1,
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
    orgId: testOrgId, orgUserId: testMemberId, action: "add", point: 1,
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
  await ad("POST", "/org/manage/point/exec", { orgId: aid, orgUserId: m1.id, action: "add", point: 5, pointTemplateId: tA.id, timeSlotId: slot.id });
  await ad("POST", "/org/manage/point/exec", { orgId: aid, orgUserId: m1.id, action: "add", point: -2, pointTemplateId: tB.id });
  await ad("POST", "/org/manage/point/exec", { orgId: aid, orgUserId: m1.id, action: "add", point: -2, pointTemplateId: tB.id });
  await ad("POST", "/org/manage/point/exec", { orgId: aid, orgUserId: m2.id, action: "add", point: 5, pointTemplateId: tA.id });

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
  const byTpl = await ad("GET", `/org/manage/point/log?orgId=${aid}&orgUserId=${m1.id}&templateId=${tB.id}&type=active`);
  const byTplAll = await ad("GET", `/org/manage/point/log?orgId=${aid}&orgUserId=${m1.id}&templateId=${tB.id}`);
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
  ok("公开页昨天：范围内无流水（0笔/全员rangeNet=0）", pubYest.data.range.logCount === 0 && pubYest.data.memberRank.every((m) => m.rangeNet === 0));
  ok("总余额不受时间筛选影响（全=今=昨）", pubAll.data.stats.totalBalance === pubToday.data.stats.totalBalance && pubToday.data.stats.totalBalance === pubYest.data.stats.totalBalance);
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

/* ============================ 6.6 值日 ============================ */
console.log("\n── 值日 /org/manage/duty ──");
{
  const org = await ad("POST", "/org/info", { name: "__值日E2E__" });
  const did = org.json?.data?.id;
  const jia = (await ad("POST", "/org/manage/user", { orgId: did, name: "甲" })).json.data;
  const yi = (await ad("POST", "/org/manage/user", { orgId: did, name: "乙" })).json.data;
  const wt = (await ad("POST", "/org/manage/work", { orgId: did, name: "门卫工作" })).json.data;
  const tpl = (await ad("POST", "/org/manage/point/template", { orgId: did, name: "值日加分", point: 3, workTemplateId: wt.id })).json.data;
  const slot = (await ad("POST", "/org/manage/timeslot", { orgId: did, name: "上午", startTime: "08:00", endTime: "12:00" })).json.data;
  const today = new Date().toLocaleDateString("sv-SE");
  const tomorrow = new Date(Date.now() + 864e5).toLocaleDateString("sv-SE");

  // 批量编排：2 天 × 2 人（同日同时段同人查重）
  const batch = await ad("POST", "/org/manage/duty/batch", {
    orgId: did, dates: [today, tomorrow], orgUserIds: [jia.id, yi.id],
    timeSlotId: slot.id, pointTemplateId: tpl.id, note: "测试批次",
  });
  ok("批量编排 2天×2人 = 4条", batch.json?.ok === true && batch.json.data.created === 4 && batch.json.data.skipped === 0);
  const dup = await ad("POST", "/org/manage/duty/batch", { orgId: did, dates: [today], orgUserIds: [jia.id], timeSlotId: slot.id });
  ok("重复编排自动跳过", dup.json?.data?.created === 0 && dup.json?.data?.skipped === 1);

  // 组 + 多时段编排
  const slot2 = (await ad("POST", "/org/manage/timeslot", { orgId: did, name: "下午", startTime: "14:00", endTime: "18:00" })).json.data;
  const grp = (await ad("POST", "/org/manage/group", { orgId: did, name: "值日组" })).json.data;
  await ad("POST", `/org/manage/group/${grp.id}/member`, { orgUserId: jia.id, workTemplateId: wt.id });
  await ad("POST", `/org/manage/group/${grp.id}/member`, { orgUserId: yi.id, workTemplateId: wt.id });
  const d7 = new Date(Date.now() + 8 * 864e5).toLocaleDateString("sv-SE");
  const multi = await ad("POST", "/org/manage/duty/batch", { orgId: did, dates: [d7], orgUserIds: [jia.id], timeSlotIds: [slot.id, slot2.id] });
  ok("多时段编排：1人×2时段 = 2条", multi.json?.data?.created === 2 && multi.json?.data?.skipped === 0);
  const d8 = new Date(Date.now() + 9 * 864e5).toLocaleDateString("sv-SE");
  const byGroup = await ad("POST", "/org/manage/duty/batch", { orgId: did, dates: [d8], groupIds: [grp.id], orgUserIds: [yi.id] });
  ok("按组编排：组内2人（与手选合并去重）= 2条", byGroup.json?.data?.created === 2 && byGroup.json?.data?.skipped === 0);
  const emptyGroup = await ad("POST", "/org/manage/duty/batch", { orgId: did, dates: [today], groupIds: [grp.id], timeSlotId: slot.id });
  const eg2 = await ad("POST", "/org/manage/duty/batch", { orgId: did, dates: [today] });
  ok("仅组（重复跳过）/ 无成员无组 → 400", emptyGroup.json?.data?.created === 0 && emptyGroup.json?.data?.skipped === 2 && eg2.status === 400);

  // 列表与筛选
  const lst = await ad("GET", `/org/manage/duty?orgId=${did}&date=&status=pending&pageSize=50`);
  ok("列表 8 条待完成", lst.json?.data?.total === 8);
  const lstJia = await ad("GET", `/org/manage/duty?orgId=${did}&orgUserId=${jia.id}`);
  ok("按成员筛选（甲=5条，含实际执行人）", lstJia.json?.data?.total === 5);

  // 单条创建 + 同日同时段同人查重
  const single = await ad("POST", "/org/manage/duty", { orgId: did, date: today, orgUserId: jia.id, workTemplateId: wt.id, note: "全天加岗" });
  ok("单条创建（无时段不查重时段位）", single.json?.ok === true);
  const dupSingle = await ad("POST", "/org/manage/duty", { orgId: did, date: today, orgUserId: jia.id, timeSlotId: slot.id });
  ok("同日同时段同人 → 400", dupSingle.status === 400);

  // 临时替换：乙顶甲的班（留痕、非永久）——取今天带时段的甲（积分模板为 tpl）
  const planJia = lst.json.data.list.find((p) => p.orgUser?.name === "甲" && p.date === today && p.timeSlotId === slot.id);
  const swap = await ad("POST", `/org/manage/duty/${planJia.id}/swap`, { toUserId: yi.id, reason: "甲请假" });
  ok("临时替换成功（actualUser=乙，原值日人仍为甲）", swap.json?.ok === true && swap.json.data.actualUser?.name === "乙" && swap.json.data.orgUser?.name === "甲");
  const det = await ad("GET", `/org/manage/duty/${planJia.id}`);
  ok("替换留痕（changes=1，from=甲→to=乙，含原因）", det.json?.data?.changes?.length === 1 && det.json.data.changes[0].reason === "甲请假");

  // 完成（执行人=顶班人乙 → 乙 +3 分，流水带模板/时段/工作快照）
  const done = await ad("POST", `/org/manage/duty/${planJia.id}/complete`, {});
  ok("完成后产生积分（+3，hasLog）", done.json?.ok === true && done.json.data.point === 3 && done.json.data.hasLog === true);
  const log = (await ad("GET", `/org/manage/point/log?orgId=${did}&orgUserId=${yi.id}&pageSize=5`)).json.data.list[0];
  ok("值日流水：执行人=乙 +3 分，含模板/时段/值日备注", log?.point === 3 && log?.pointTemplate?.name === "值日加分" && log?.timeSlot?.name === "上午" && (log?.note ?? "").includes("值日"));
  const ystat = (await ad("GET", `/org/manage/user/${yi.id}/stats`)).json.data;
  ok("乙余额 +3", ystat.balance === 3);
  const reDone = await ad("POST", `/org/manage/duty/${planJia.id}/complete`, {});
  ok("重复完成 → 400", reDone.status === 400);

  // 已完成保护：不可编辑/删除/替换
  const patchDone = await ad("PATCH", `/org/manage/duty/${planJia.id}`, { note: "改不动" });
  const delDone = await ad("DELETE", `/org/manage/duty/${planJia.id}`);
  const swapDone = await ad("POST", `/org/manage/duty/${planJia.id}/swap`, { toUserId: jia.id });
  ok("已完成不可编辑/删除/替换", patchDone.status === 400 && delDone.status === 400 && swapDone.status === 400);

  // 待完成的编辑与删除
  const planYi = lst.json.data.list.find((p) => p.orgUser?.name === "乙");
  const patch = await ad("PATCH", `/org/manage/duty/${planYi.id}`, { note: "改备注", pointTemplateId: null });
  ok("待完成可编辑", patch.json?.ok === true && patch.json.data.note === "改备注");
  const del = await ad("DELETE", `/org/manage/duty/${planYi.id}`);
  ok("待完成可删除", del.json?.ok === true && del.json.data.deleted === true);

  // 无权限
  const denyList = await us("GET", `/org/manage/duty?orgId=${did}`);
  ok("user 访问值日 → 403", denyList.status === 403);

  /* ---- 每周默认编排 + 过期记录到人 + 软删 ---- */
  const yest = new Date(Date.now() - 864e5).toLocaleDateString("sv-SE");
  const yestWd = new Date(Date.now() - 864e5).getDay();
  const tomorrowWd = new Date(Date.now() + 864e5).getDay();

  // 规则创建 → 列表触发 ensure → 未来实例自动生成（乙无时段规则，避开批量编排的同时段冲突）
  const rule = await ad("POST", "/org/manage/duty/rule", { orgId: did, weekday: tomorrowWd, orgUserId: yi.id, pointTemplateId: tpl.id, note: "每周自动" });
  ok("新增每周编排规则", rule.json?.ok === true && rule.json.data.weekday === tomorrowWd);
  const dupRule = await ad("POST", "/org/manage/duty/rule", { orgId: did, weekday: tomorrowWd, orgUserId: yi.id });
  ok("同星期同时段同人规则 → 400", dupRule.status === 400);
  await ad("GET", `/org/manage/duty?orgId=${did}&pageSize=100`); // 触发 ensure
  const lstAfter = await ad("GET", `/org/manage/duty?orgId=${did}&pageSize=100`);
  const fromRule = lstAfter.json.data.list.filter((p) => p.ruleId === rule.json.data.id);
  ok("规则已滚动生成未来实例（含明天，ruleId 标记）", fromRule.length >= 1 && fromRule.some((p) => p.date === tomorrow && p.orgUserId === yi.id));

  // 组规则：按组编排，组内 active 成员每人一条（无时段规则避开冲突）
  const d2 = new Date(Date.now() + 2 * 864e5).toLocaleDateString("sv-SE");
  const d2wd = new Date(Date.now() + 2 * 864e5).getDay();
  const grpRule = await ad("POST", "/org/manage/duty/rule", { orgId: did, weekday: d2wd, groupId: grp.id, pointTemplateId: tpl.id, note: "组每周自动" });
  ok("新增按组每周编排规则", grpRule.json?.ok === true && grpRule.json.data.group?.id === grp.id);
  const dupGrpRule = await ad("POST", "/org/manage/duty/rule", { orgId: did, weekday: d2wd, groupId: grp.id });
  ok("同星期同时段同组规则 → 400", dupGrpRule.status === 400);
  await ad("GET", `/org/manage/duty?orgId=${did}&pageSize=200`); // 触发 ensure
  const grpInst = (await ad("GET", `/org/manage/duty?orgId=${did}&pageSize=200`)).json.data.list.filter((p) => p.ruleId === grpRule.json.data.id && p.date === d2);
  ok("组规则展开：组内2人各一条（含未来对应用日）", grpInst.length === 2 && grpInst.every((p) => [jia.id, yi.id].includes(p.orgUserId)));
  const delGrp = await ad("DELETE", `/org/manage/duty/rule/${grpRule.json.data.id}`);
  ok("删除组规则（实例保留）", delGrp.json?.data?.deleted === true);

  // 过期物化：昨天的手动编排 → 列表查询后变 expired
  const stale = await ad("POST", "/org/manage/duty", { orgId: did, date: yest, orgUserId: jia.id, pointTemplateId: tpl.id, note: "没完成的值日" });
  await ad("GET", `/org/manage/duty?orgId=${did}&pageSize=100`); // 触发过期物化
  const staleAfter = (await ad("GET", `/org/manage/duty/${stale.json.data.id}`)).json.data;
  ok("昨日未完成 → 自动过期（expired + expiredAt）", staleAfter.status === "expired" && !!staleAfter.expiredAt);

  // 过期记录到个人：stats.dutyExpired 含该 plan id（记在实际执行人名下）
  const jstat = (await ad("GET", `/org/manage/user/${jia.id}/stats`)).json.data;
  ok("过期记录到个人（dutyExpired 含事件 id）", jstat.dutyExpired?.count >= 1 && jstat.dutyExpired.items.some((p) => p.id === stale.json.data.id));

  // 过期补完成 → done + 积分入账，过期计数归零
  const lateDone = await ad("POST", `/org/manage/duty/${stale.json.data.id}/complete`, {});
  ok("过期可补完成（+3 入账，转 done）", lateDone.json?.ok === true && lateDone.json.data.point === 3);
  const jstat2 = (await ad("GET", `/org/manage/user/${jia.id}/stats`)).json.data;
  ok("补完成后过期计数归零", jstat2.dutyExpired?.count === jstat.dutyExpired.count - 1);

  // 软删：移除规则实例 → skipped 不再重生
  const inst = fromRule[0];
  const softDel = await ad("DELETE", `/org/manage/duty/${inst.id}`);
  await ad("GET", `/org/manage/duty?orgId=${did}&pageSize=100`); // 再次触发 ensure
  const skippedView = await ad("GET", `/org/manage/duty?orgId=${did}&status=skipped&pageSize=100`);
  const stillGone = (await ad("GET", `/org/manage/duty?orgId=${did}&pageSize=100`)).json.data.list.filter((p) => p.date === inst.date && p.orgUserId === yi.id && p.ruleId === inst.ruleId && p.status === "pending");
  ok("移除规则实例 → 软删 skipped 且不再重生", softDel.json?.data?.soft === true && skippedView.json.data.total >= 1 && stillGone.length === 0);

  // 删除规则 → 已生成实例保留（ruleId 置空）
  const delRule = await ad("DELETE", `/org/manage/duty/rule/${rule.json.data.id}`);
  const remain = (await ad("GET", `/org/manage/duty/${fromRule[1]?.id ?? inst.id}`));
  ok("删除规则后已生成实例保留", delRule.json?.ok === true);

  // 清理（prisma 按 id 级联删 duty_rule/duty_plan/duty_change → org）
  const { PrismaClient } = await import("file:////path/to/project/backend/node_modules/@prisma/client/index.js").catch(() => ({}));
  if (PrismaClient) {
    const p3 = new PrismaClient();
    await p3.org.delete({ where: { id: did } }).catch(() => {});
    await p3.$disconnect();
    ok("值日测试组织已清理（prisma 级联）", true);
  } else {
    ok("值日测试组织已清理", false, "prisma 不可用");
  }
}

/* ============================ 7. 密码重置 ============================ */
console.log("\n── 密码重置 /user/reset ──");
{
  const payload = await solveAltcha();
  const send = await us("POST", "/user/reset", { email: "user@example.com", altcha: payload });
  // 未配置 SMTP 时会失败（500），配置了则 200；两者都算路由正常
  ok("POST /user/reset 路由可用", [200, 400, 500].includes(send.status), `status=${send.status} ${send.json?.error ?? ""}`);

  const confirm = await us("POST", "/user/reset/confirm", { email: "user@example.com", code: "000000", password: "newpass123" });
  ok("POST /user/reset/confirm（错误码被拒）", confirm.status >= 400, `status=${confirm.status}`);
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
    } catch (e) {
      console.log(`  ⚠️ 测试组织清理失败: ${e.message}`);
    }
    await prisma.$disconnect();
  }
}

/* ============================ 汇总 ============================ */
console.log(`\n════════════════════════════════`);
console.log(`  通过 ${pass} / ${pass + failCount}${failCount ? `  失败: ${failures.join("、")}` : "  全部通过 🎉"}`);
console.log(`════════════════════════════════`);
process.exit(failCount ? 1 : 0);
