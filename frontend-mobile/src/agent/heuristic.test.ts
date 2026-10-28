import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeText, parseNumberToken, resolveMember } from "./normalize";
import { parseHeuristic, parseOcrText } from "./heuristic";
import type { AgentContext } from "./types";

const ctx: AgentContext = {
  orgId: "org_1",
  orgName: "测试组织",
  userName: "管理员",
  self: { id: "self_1", name: "管理员", balance: 12, logCount: 3, pendingSchedules: 1 },
  canExecPoint: true,
  canSubmitSchedule: true,
  canReadSchedule: true,
  perms: ["org.point.exec", "org.schedule.submit", "org.schedule.review"],
  isOwner: true,
  isOwnerAnywhere: true,
  canManageUsers: false,
  isManager: true,
  members: [
    { id: "m1", name: "张三", balance: 10 },
    { id: "m2", name: "李四", balance: 3 },
    { id: "m3", name: "王五", balance: 0 },
    { id: "m4", name: "张三", balance: 1 }, // 故意重名，验证歧义处理
  ],
  membersComplete: true,
  templates: [{ id: "t1", name: "活动分", point: 5, minPoint: 1, maxPoint: 10 }],
  slots: [{ id: "s1", name: "上午" }],
  schedules: [
    {
      id: "sch1",
      title: "打扫卫生",
      status: "pending",
      slots: [{ id: "slot1", timeSlot: { id: "ts1", name: "上午" } }],
    },
  ],
  schedulesLoaded: true,
  now: new Date("2026-10-28T10:00:00+08:00"),
};

test("parseNumberToken 支持阿拉伯数字与中文数字", () => {
  assert.equal(parseNumberToken("5"), 5);
  assert.equal(parseNumberToken("五"), 5);
  assert.equal(parseNumberToken("十五"), 15);
  assert.equal(parseNumberToken("负二"), -2);
  assert.equal(parseNumberToken("-3"), -3);
  assert.equal(parseNumberToken("两"), 2);
  assert.equal(parseNumberToken("abc"), null);
});

test("normalizeText 统一全角与中文标点", () => {
  assert.equal(normalizeText("给张三加５分，谢谢"), "给张三加5分,谢谢");
});

test("resolveMember 精确匹配与模糊匹配", () => {
  const exact = resolveMember("李四", ctx.members);
  assert.equal(exact.status, "ok");
  assert.equal(exact.member?.id, "m2");

  const fuzzy = resolveMember("李寺", ctx.members);
  assert.equal(fuzzy.status, "ok");
  assert.equal(fuzzy.member?.id, "m2");

  const missing = resolveMember("赵六", ctx.members);
  assert.equal(missing.status, "none");
});

test("resolveMember 重名时返回歧义，不擅自选择", () => {
  const r = resolveMember("张三", ctx.members);
  assert.equal(r.status, "ambiguous");
  assert.equal(r.candidates.length, 2);
});

test("单条加分指令生成待确认方案", () => {
  const d = parseHeuristic({ text: "给李四加5分" }, ctx);
  assert.equal(d.plan?.kind, "point.adjust");
  if (d.plan?.kind !== "point.adjust") return;
  assert.equal(d.plan.entries.length, 1);
  assert.equal(d.plan.entries[0].memberId, "m2");
  assert.equal(d.plan.entries[0].point, 5);
  assert.match(d.reply, /确认执行/);
});

test("多人同分值：每人各加 5 分", () => {
  const d = parseHeuristic({ text: "给李四、王五各加5分" }, ctx);
  assert.equal(d.plan?.kind, "point.adjust");
  if (d.plan?.kind !== "point.adjust") return;
  assert.deepEqual(
    d.plan.entries.map((e) => [e.memberName, e.point]).sort(),
    [
      ["李四", 5],
      ["王五", 5],
    ]
  );
});

test("一条消息里不同成员不同分值", () => {
  const d = parseHeuristic({ text: "李四加5分，王五扣2分" }, ctx);
  assert.equal(d.plan?.kind, "point.adjust");
  if (d.plan?.kind !== "point.adjust") return;
  assert.deepEqual(
    d.plan.entries.map((e) => [e.memberName, e.point]).sort(),
    [
      ["李四", 5],
      ["王五", -2],
    ]
  );
});

test("支持“我”作为当前成员", () => {
  const d = parseHeuristic({ text: "给我加3分" }, ctx);
  assert.equal(d.plan?.kind, "point.adjust");
  if (d.plan?.kind !== "point.adjust") return;
  assert.equal(d.plan.entries[0].memberId, "self_1");
});

test("重名时返回候选而不是执行", () => {
  const d = parseHeuristic({ text: "给张三加5分" }, ctx);
  assert.equal(d.plan?.kind, "clarify");
  if (d.plan?.kind !== "clarify") return;
  assert.ok(d.plan.options.length >= 2);
  assert.ok(d.plan.options.every((o) => /加5分/.test(o.value)));
});

test("查询我的积分不产生写操作", () => {
  const d = parseHeuristic({ text: "我还有多少分" }, ctx);
  assert.equal(d.plan, undefined);
  assert.match(d.reply, /12 分/);
});

test("查询成员积分", () => {
  const d = parseHeuristic({ text: "李四有多少分" }, ctx);
  assert.equal(d.plan, undefined);
  assert.match(d.reply, /李四.*3 分/);
});

test("提交日程完成申请", () => {
  const d = parseHeuristic({ text: "把「打扫卫生」提交完成" }, ctx);
  assert.equal(d.plan?.kind, "schedule.submit");
  if (d.plan?.kind !== "schedule.submit") return;
  assert.equal(d.plan.scheduleId, "sch1");
  assert.equal(d.plan.targetType, "done");
  assert.equal(d.plan.slot?.id, "slot1");
});

test("导航只允许白名单页面", () => {
  const d = parseHeuristic({ text: "打开快速发分" }, ctx);
  assert.equal(d.plan?.kind, "navigate");
  if (d.plan?.kind !== "navigate") return;
  assert.equal(d.plan.path, "/quick-points");

  const bad = parseHeuristic({ text: "打开 https://evil.example.com" }, ctx);
  assert.equal(bad.plan, undefined, "站外地址不能生成导航方案");
  assert.match(bad.reply, /没有找到这个页面/);
});

test("没有发分权限时给出说明而不是方案", () => {
  const noPerm: AgentContext = { ...ctx, canExecPoint: false, isOwner: false, perms: [] };
  const d = parseHeuristic({ text: "给李四加5分" }, noPerm);
  assert.equal(d.plan?.kind, undefined);
  assert.match(d.reply, /没有.*权限/);
});

test("OCR 文本中的姓名与分值可生成方案", () => {
  const ocr = parseOcrText("签到表\n李四 +5\n王五 -2\n合计 +3", ctx);
  assert.deepEqual(ocr.pairs, [
    { name: "李四", point: 5 },
    { name: "王五", point: -2 },
  ]);
  assert.ok(ocr.names.includes("李四"));
  assert.ok(ocr.names.includes("王五"));

  const d = parseHeuristic({ text: "按这张表记分", ocrText: "李四 +5\n王五 -2", hasImages: true }, ctx);
  assert.equal(d.plan?.kind, "point.adjust");
  if (d.plan?.kind !== "point.adjust") return;
  assert.equal(d.plan.entries.length, 2);
  assert.equal(d.visionSource, "local-ocr");
  assert.match(d.warning ?? "", /图片识别/);
});

test("OCR 不会把日期/时间当成积分", () => {
  const d = parseOcrText("李四 +2 2026-10-28 08:30\n张三 -1 10:15", ctx);
  assert.deepEqual(d.pairs, [
    { name: "李四", point: 2 },
    { name: "张三", point: -1 },
  ]);
});

test("图片只有姓名、文字给出统一分值时合并", () => {
  const d = parseHeuristic({ text: "这张表每人加2分", ocrText: "签到表\n李四\n王五", hasImages: true }, ctx);
  assert.equal(d.plan?.kind, "point.adjust");
  if (d.plan?.kind !== "point.adjust") return;
  assert.deepEqual(
    d.plan.entries.map((e) => [e.memberName, e.point]).sort(),
    [
      ["李四", 2],
      ["王五", 2],
    ]
  );
});

test("无法识别时明确提示，不编造", () => {
  const d = parseHeuristic({ text: "今天天气怎么样" }, ctx);
  assert.equal(d.plan, undefined);
  assert.match(d.reply, /还没理解/);
});
