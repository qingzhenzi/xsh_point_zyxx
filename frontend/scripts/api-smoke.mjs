/**
 * 端到端 API 联调脚本：模拟 altcha widget 解题 → 登录 → 遍历所有前端会用到的接口
 * 用法：node scripts/api-smoke.mjs [email] [password]
 */
const BASE = process.env.BASE_URL || "http://localhost:5173/api";
const EMAIL = process.argv[2] || "superadmin@example.com";
const PASSWORD = process.argv[3] || "admin123";

let cookie = "";

async function req(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get("set-cookie");
  if (setCookie) cookie = setCookie.split(";")[0];
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* 非 JSON（CSV 等） */
  }
  return { status: res.status, json };
}

function assert(name, cond, extra = "") {
  console.log(`${cond ? "✅" : "❌"} ${name}${extra ? "  " + extra : ""}`);
  if (!cond) process.exitCode = 1;
}

async function solveAltcha() {
  const altchaLib = await import("altcha/lib");
  const res = await fetch(`${BASE}/altcha/challenge`);
  const challenge = await res.json();
  const result = await altchaLib.solveChallenge({
    challenge,
    deriveKey: altchaLib.sha.deriveKey,
  });
  if (!result) throw new Error("altcha 解题失败");
  // solveChallenge 返回值即 solution（{ counter, derivedKey, time }）
  return Buffer.from(
    JSON.stringify({ challenge, solution: result })
  ).toString("base64");
}

async function main() {
  console.log(`>>> 目标: ${BASE}  账号: ${EMAIL}\n`);

  // ===== 登录 =====
  const payload = await solveAltcha();
  const login = await req("POST", "/user/login", { email: EMAIL, password: PASSWORD, altcha: payload });
  assert("登录", login.json?.ok === true, `prems=${login.json?.data?.prems}`);

  // ===== 用户信息 =====
  const info = await req("GET", "/user/info");
  assert("GET /user/info", info.json?.ok === true, info.json?.data?.email);

  // ===== 用户管理 =====
  const users = await req("GET", "/user/manage?page=1&pageSize=5");
  assert("GET /user/manage", users.json?.ok === true, `total=${users.json?.data?.total}`);

  // ===== 系统公告 =====
  const alerts = await req("GET", "/alert?page=1&pageSize=5");
  assert("GET /alert（公开）", alerts.json?.ok === true, `total=${alerts.json?.data?.total}`);

  // ===== 组织 =====
  const orgs = await req("GET", "/org/info");
  assert("GET /org/info（我的组织）", orgs.json?.ok === true, `total=${orgs.json?.data?.total}`);
  const orgId = orgs.json?.data?.list?.[0]?.id;

  if (orgId) {
    const detail = await req("GET", `/org/info?id=${orgId}`);
    assert("GET /org/info?id=（详情）", detail.json?.ok === true,
      `成员=${detail.json?.data?._count?.orgUsers} 工作=${detail.json?.data?._count?.workTemplates}`);

    // ===== 组织公告 =====
    const orgAlerts = await req("GET", `/org/alert?orgId=${orgId}`);
    assert("GET /org/alert", orgAlerts.json?.ok === true, `total=${orgAlerts.json?.data?.total}`);

    // ===== 组织成员 =====
    const orgUsers = await req("GET", `/org/manage/user?orgId=${orgId}&page=1&pageSize=5`);
    assert("GET /org/manage/user", orgUsers.json?.ok === true,
      `total=${orgUsers.json?.data?.total} 首成员含余额=${"point" in (orgUsers.json?.data?.list?.[0] ?? {})} 绑定=${orgUsers.json?.data?.list?.[0]?.user?.email ?? "无"}`);
    const orgMemberId = orgUsers.json?.data?.list?.[0]?.id;

    // ===== 工作模板 =====
    const works = await req("GET", `/org/manage/work?orgId=${orgId}`);
    assert("GET /org/manage/work", works.json?.ok === true, `total=${works.json?.data?.total} 名称=${works.json?.data?.list?.[0]?.name ?? "-"}`);
    const workId = works.json?.data?.list?.[0]?.id;

    // ===== 创建工作模板 → 更新 → 删除 =====
    const wtNew = await req("POST", "/org/manage/work", { orgId, name: "__冒烟测试工作__" });
    assert("POST /org/manage/work", wtNew.json?.ok === true);
    if (wtNew.json?.ok) {
      const wtUp = await req("PATCH", `/org/manage/work/${wtNew.json.data.id}`, { description: "test" });
      assert("PATCH /org/manage/work/:id", wtUp.json?.ok === true);
      const wtDel = await req("DELETE", `/org/manage/work/${wtNew.json.data.id}`);
      assert("DELETE /org/manage/work/:id", wtDel.json?.ok === true);
    }

    // ===== 积分模板 =====
    const tpls = await req("GET", `/org/manage/point/template?orgId=${orgId}`);
    assert("GET /org/manage/point/template", tpls.json?.ok === true,
      `total=${tpls.json?.data?.total} workTemplate字段=${JSON.stringify(tpls.json?.data?.list?.[0]?.workTemplate ?? null)}`);

    // ===== 组预设（含成员关联 workTemplate）=====
    const groups = await req("GET", `/org/manage/group?orgId=${orgId}`);
    const g0 = groups.json?.data?.list?.[0];
    assert("GET /org/manage/group", groups.json?.ok === true,
      `total=${groups.json?.data?.total} 成员工作=${g0?.groupMembers?.[0] ? JSON.stringify(g0.groupMembers[0].workTemplate) : "无成员"}`);

    // ===== 积分流水 =====
    const logs = await req("GET", `/org/manage/point/log?orgId=${orgId}&page=1&pageSize=5`);
    assert("GET /org/manage/point/log", logs.json?.ok === true, `total=${logs.json?.data?.total}`);

    // ===== 积分操作 add → archive =====
    if (orgMemberId) {
      const add = await req("POST", "/org/manage/point/exec", {
        orgId, orgMemberId, action: "add", point: 5, note: "__冒烟测试__",
      });
      assert("POST /org/manage/point/exec add", add.json?.ok === true, `balance=${add.json?.data?.balance}`);
      const arch = await req("POST", "/org/manage/point/exec", {
        orgId, orgMemberId, action: "archive", note: "__冒烟归档__",
      });
      assert("POST /org/manage/point/exec archive", arch.json?.ok === true, `balance=${arch.json?.data?.balance}`);
      // 恢复余额
      await req("POST", "/org/manage/point/exec", { orgId, orgMemberId, action: "add", point: 5 });
    }

    // ===== CSV 导出 =====
    const csvRes = await fetch(`${BASE}/org/manage/user/export?orgId=${orgId}`, {
      headers: { Cookie: cookie },
    });
    const csvText = await csvRes.text();
    assert("GET /org/manage/user/export", csvRes.ok && csvText.includes("姓名"), `bytes=${csvText.length}`);

    const csvLogRes = await fetch(`${BASE}/org/manage/point/log/export?orgId=${orgId}`, {
      headers: { Cookie: cookie },
    });
    assert("GET /org/manage/point/log/export", csvLogRes.ok, `status=${csvLogRes.status}`);
  }

  // ===== 系统配置 =====
  const cfg = await req("GET", "/system/cfg");
  assert("GET /system/cfg（公开）", cfg.json?.ok === true);
  const config = await req("GET", "/system/config");
  if (login.json?.data?.prems === "superadmin") {
    assert("GET /system/config（superadmin）", config.json?.ok === true, `keys=${Object.keys(config.json?.data ?? {}).length}`);
  } else {
    assert("GET /system/config 对 admin 拦截", config.status === 403);
  }

  // ===== 退出登录 =====
  const out = await req("POST", "/user/logout");
  assert("POST /user/logout", out.json?.ok === true);
  const after = await req("GET", "/user/info");
  assert("退出后 /user/info 401", after.json?.ok === false && after.status === 401);
}

main().catch((e) => {
  console.error("脚本异常:", e);
  process.exit(1);
});
