import assert from "node:assert/strict";
import { test } from "node:test";
import { expandSelfAliases, planFromModel } from "./modelPlan";
import type { AgentContext } from "./types";

const ctx: AgentContext = {
  orgId: "org_1",
  orgName: "测试组织",
  userName: "管理员",
  self: { id: "self_1", name: "管理员", balance: 12, logCount: 3, pendingSchedules: 1 },
  canExecPoint: true,
  canSubmitSchedule: true,
  canReadSchedule: true,
  perms: ["org.point.exec", "org.schedule.submit"],
  isOwner: true,
  isOwnerAnywhere: true,
  canManageUsers: false,
  isManager: true,
  members: [
    { id: "m1", name: "张三", balance: 10 },
    { id: "m2", name: "李四", balance: 3 },
  ],
  membersComplete: true,
  templates: [],
  slots: [],
  schedules: [
    { id: "sch1", title: "打扫卫生", status: "pending", slots: [{ id: "slot1", timeSlot: { id: "ts1", name: "上午" } }] },
  ],
  schedulesLoaded: true,
  now: new Date("2026-10-28T10:00:00+08:00"),
};

test("模型 entries → 待确认积分方案", () => {
  const d = planFromModel(
    {
      intent: "point.adjust",
      confidence: 0.9,
      entries: [
        { name: "张三", point: 5 },
        { name: "李四", point: -2 },
      ],
    },
    ctx,
    "测试"
  );
  assert.equal(d.plan?.kind, "point.adjust");
  if (d.plan?.kind !== "point.adjust") return;
  assert.equal(d.plan.entries.length, 2);
  assert.equal(d.engine, "builtin-ai");
});

test("模型 memberNames + point → 批量方案", () => {
  const d = planFromModel({ intent: "point.adjust", memberNames: ["张三", "李四"], point: 2 }, ctx, "测试");
  assert.equal(d.plan?.kind, "point.adjust");
  if (d.plan?.kind !== "point.adjust") return;
  assert.equal(d.plan.entries.length, 2);
});

test("模型不知道成员时不编造，走澄清/候选", () => {
  const d = planFromModel({ intent: "point.adjust", memberNames: ["赵六"], point: 5 }, ctx, "测试");
  assert.equal(d.plan?.kind, "clarify");
});

test("模型输出“已执行”会被改成待确认措辞", () => {
  const d = planFromModel({ intent: "unknown", reply: "已经为你执行了加分", confidence: 0.5 }, ctx, "测试");
  assert.doesNotMatch(d.reply, /已经?为你执行/);
  assert.doesNotMatch(d.reply, /已成功/);
});

test("模型导航只能命中站内白名单", () => {
  const ok = planFromModel({ intent: "navigate", route: "/points" }, ctx, "打开积分");
  assert.equal(ok.plan?.kind, "navigate");
  const bad = planFromModel({ intent: "navigate", route: "https://evil.example.com" }, ctx, "打开外站");
  assert.equal(bad.plan, undefined);
});

test("模型日程标题 → 待确认提交方案", () => {
  const d = planFromModel({ intent: "schedule.submit", scheduleTitle: "打扫卫生", targetType: "done" }, ctx, "完成打扫卫生");
  assert.equal(d.plan?.kind, "schedule.submit");
  if (d.plan?.kind !== "schedule.submit") return;
  assert.equal(d.plan.scheduleId, "sch1");
  assert.equal(d.plan.slot?.id, "slot1");
});

test("expandSelfAliases 把“我”替换为当前成员", () => {
  const raw = expandSelfAliases({ intent: "point.adjust", memberNames: ["我"], point: 1 }, ctx);
  assert.deepEqual(raw.memberNames, ["管理员"]);
});
