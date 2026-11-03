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
  slots: [{ id: "s1", name: "上午" }],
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
  assert.equal(d.engine, "external-api");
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

test("每成员独立备注：entries[].note 各自保留，不互相覆盖", () => {
  const d = planFromModel(
    {
      intent: "point.adjust",
      confidence: 0.95,
      entries: [
        { name: "张三", point: 2, note: "2026-11-02 迎新，负责签到" },
        { name: "李四", point: 3, note: "2026-11-02 值日，打扫卫生" },
      ],
    },
    ctx,
    "给张三加2分（迎新），李四加3分（值日）"
  );
  assert.equal(d.plan?.kind, "point.adjust");
  if (d.plan?.kind !== "point.adjust") return;
  assert.equal(d.plan.entries[0].note, "2026-11-02 迎新，负责签到");
  assert.equal(d.plan.entries[1].note, "2026-11-02 值日，打扫卫生");
});

test("同一成员不同备注 → 拆成两条方案项，不合并分值", () => {
  const d = planFromModel(
    {
      intent: "point.adjust",
      confidence: 0.9,
      entries: [
        { name: "张三", point: 2, note: "迎新" },
        { name: "张三", point: 3, note: "值日" },
      ],
    },
    ctx,
    "给张三加2分（迎新），再加3分（值日）"
  );
  assert.equal(d.plan?.kind, "point.adjust");
  if (d.plan?.kind !== "point.adjust") return;
  assert.equal(d.plan.entries.length, 2);
  assert.deepEqual(
    d.plan.entries.map((e) => e.note),
    ["迎新", "值日"]
  );
});

test("代打卡：走考勤方案而不是积分调整，并解析日期", () => {
  const d = planFromModel(
    { intent: "attendance.clock", confidence: 0.9, memberNames: ["李四"], clockAction: "out", slotName: "上午" },
    ctx,
    "昨天帮李四补卡下班，上午"
  );
  assert.equal(d.plan?.kind, "attendance.clock");
  if (d.plan?.kind !== "attendance.clock") return;
  assert.equal(d.plan.action, "out");
  assert.equal(d.plan.entries[0].memberName, "李四");
  assert.equal(d.plan.slot?.name, "上午");
  assert.ok(d.plan.date, "应从「昨天」解析出日期");
});

test("本人打卡：拒绝代打，提示去打卡页手动完成", () => {
  const d = planFromModel({ intent: "attendance.clock", confidence: 0.9, memberNames: ["我"], clockAction: "in" }, ctx, "帮我打卡上班");
  assert.equal(d.plan, undefined);
  assert.match(d.reply, /打卡页|手动/);
});

test("无代打卡权限：明确拒绝，不生成方案", () => {
  const noPerm: AgentContext = { ...ctx, isOwner: false, isOwnerAnywhere: false, perms: ["org.point.exec"] };
  const d = planFromModel({ intent: "attendance.clock", confidence: 0.9, memberNames: ["李四"], clockAction: "in" }, noPerm, "帮李四打卡上班");
  assert.equal(d.plan, undefined);
  assert.match(d.reply, /代打卡|权限/);
});

test("顶层备注与成员备注重复时去重，不重复展示", () => {
  const d = planFromModel(
    { intent: "point.adjust", confidence: 0.9, note: "2026-11-02 值日", entries: [{ name: "张三", point: 2, note: "2026-11-02 值日" }] },
    ctx,
    "给张三加2分，备注2026-11-02 值日"
  );
  assert.equal(d.plan?.kind, "point.adjust");
  if (d.plan?.kind !== "point.adjust") return;
  // 只展示一次：单成员时统一提升为顶层 note，成员行不再重复
  assert.equal(d.plan.note, "2026-11-02 值日");
  assert.equal(d.plan.entries[0].note, undefined);
});
