import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveRoute } from "./routes";
import type { AgentContext } from "./types";

const ctx: AgentContext = {
  orgId: "o",
  orgName: "o",
  userName: "u",
  self: null,
  canExecPoint: true,
  canSubmitSchedule: true,
  canReadSchedule: true,
  perms: ["org.point.exec", "org.point.log", "org.member.manage"],
  isOwner: false,
  isOwnerAnywhere: false,
  canManageUsers: false,
  isManager: false,
  members: [],
  membersComplete: true,
  templates: [],
  slots: [],
  schedules: [],
  schedulesLoaded: true,
  now: new Date(),
};

test("路由包含匹配优先最长的关键词", () => {
  assert.equal(resolveRoute("打开积分流水", ctx)?.path, "/org-logs");
  assert.equal(resolveRoute("打开积分", ctx)?.path, "/points");
  assert.equal(resolveRoute("去成员管理", ctx)?.path, "/members");
});
