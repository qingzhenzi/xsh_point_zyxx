import assert from "node:assert/strict";
import { test } from "node:test";
import { deniedToolResult, hasAnyPerm } from "./toolRegistry";

const PERM = ["org.point.log"];

test("普通成员：有对应权限键才放行", () => {
  const ok = hasAnyPerm({ perms: ["org.point.log"], isOwner: false, isOwnerAnywhere: false }, PERM);
  assert.equal(ok, true);
  const no = hasAnyPerm({ perms: ["org.schedule.submit"], isOwner: false, isOwnerAnywhere: false }, PERM);
  assert.equal(no, false);
});

test("owner / 超管：空 perms 也放行", () => {
  assert.equal(hasAnyPerm({ perms: [], isOwner: true, isOwnerAnywhere: false }, PERM), true);
  assert.equal(hasAnyPerm({ perms: [], isOwner: false, isOwnerAnywhere: true }, PERM), true);
});

test("任一满足即可：多键权限", () => {
  const keys = ["org.point.log", "org.stats.view"];
  assert.equal(hasAnyPerm({ perms: ["org.stats.view"], isOwner: false, isOwnerAnywhere: false }, keys), true);
  assert.equal(hasAnyPerm({ perms: [], isOwner: false, isOwnerAnywhere: false }, keys), false);
});

test("未声明 permission 的工具：登录即可", () => {
  assert.equal(hasAnyPerm({ perms: [], isOwner: false, isOwnerAnywhere: false }, []), true);
});

test("deniedToolResult 据实说明缺哪个权限键，不假装查到", () => {
  const r = deniedToolResult(PERM);
  assert.deepEqual(r.permission, PERM);
  assert.match(r.error, /org\.point\.log/);
  assert.match(r.error, /权限/);
});

/**
 * 工具下发按权限裁剪：这决定了模型能看到多少个 function 定义（token 成本），
 * 以及会不会被诱导去调一堆必然 403 的管理员工具。裁剪与 runAgentTool 预检同源。
 */
test("权限裁剪：owner 看到全量，普通成员只看到自己有权限的子集", () => {
  const defs = [
    { name: "public_tool", permission: undefined },
    { name: "log_tool", permission: ["org.point.log"] },
    { name: "review_tool", permission: ["org.point.review"] },
  ] as const;

  const filter = (ctx: Parameters<typeof hasAnyPerm>[0]) =>
    defs.filter((d) => hasAnyPerm(ctx, d.permission ? [...d.permission] : [])).map((d) => d.name);

  const owner = { perms: [], isOwner: true, isOwnerAnywhere: false };
  assert.deepEqual(filter(owner), ["public_tool", "log_tool", "review_tool"], "owner 应看到全量");

  const member = { perms: ["org.point.log"], isOwner: false, isOwnerAnywhere: false };
  assert.deepEqual(filter(member), ["public_tool", "log_tool"], "普通成员只应看到公开 + 自己有权限的");

  const noPerm = { perms: [], isOwner: false, isOwnerAnywhere: false };
  assert.deepEqual(filter(noPerm), ["public_tool"], "无任何权限仍应看到公开工具");

  assert.ok(
    filter(member).length < filter(owner).length,
    "裁剪必须真的缩小下发集合，否则省 token 无从谈起"
  );
});
