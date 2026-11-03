import assert from "node:assert/strict";
import { test } from "node:test";
import { enrichNote, extractDate, extractNote, localDateString } from "./meta";

/**
 * 备注识别：真实需求里的备注经常是一整段话（含逗号、句号、数字、日期），
 * 早期实现遇到第一个逗号就截断，导致“详细备注”只剩前半句。
 */
test("详细备注：保留整段说明，不因逗号/句号截断", () => {
  const t = "给张三加2分，备注：周三检查发现地面有垃圾，已提醒整改。";
  const r = extractNote(t);
  assert.equal(r.note, "周三检查发现地面有垃圾，已提醒整改");
});

test("备注带原因和日期：保留数字与标点", () => {
  const t = "给李四加5分 因为2026年10月12日迎新晚会表现突出，负责音响调试，全程无失误";
  const r = extractNote(t);
  assert.ok(r.note?.startsWith("2026年10月12日迎新晚会表现突出"));
  assert.ok(r.note?.includes("负责音响调试"));
  assert.ok(r.note?.includes("全程无失误"));
});

test("备注后还有下一个动作：只取备注段，后续动作留给模型", () => {
  const t = "给张三加2分，备注：周三值日缺勤，然后再给李四加3分";
  const r = extractNote(t);
  assert.equal(r.note, "周三值日缺勤");
  assert.ok(r.rest.includes("再给李四加3分"), r.rest);
});

test("无备注关键词：不产生 note", () => {
  const r = extractNote("给张三加2分");
  assert.equal(r.note, undefined);
  assert.equal(r.rest, "给张三加2分");
});

test("备注为空或只有标点：不生成 note", () => {
  assert.equal(extractNote("给张三加2分 备注：").note, undefined);
  assert.equal(extractNote("给张三加2分 备注：，。").note, undefined);
});

test("备注过长截断到 200 字", () => {
  const long = "说明：" + "很长的备注".repeat(80);
  const note = extractNote(long).note ?? "";
  assert.equal(note.length, 200);
});

test("日期抽取：今天/昨天/前天、M月D日、完整日期，无年份用当前年", () => {
  const now = new Date(2026, 10, 3); // 2026-11-03
  assert.equal(extractDate("今天值日", now), "2026-11-03");
  assert.equal(extractDate("昨天的补卡", now), "2026-11-02");
  assert.equal(extractDate("前天缺卡", now), "2026-11-01");
  assert.equal(extractDate("大前天", now), "2026-10-31");
  assert.equal(extractDate("10月16号那天的考勤", now), "2026-10-16");
  assert.equal(extractDate("2025-10-16 的记录", now), "2025-10-16");
  assert.equal(extractDate("2026年3月5日", now), "2026-03-05");
  assert.equal(extractDate("给张三加2分", now), undefined);
});

test("场景化备注：没给日期自动补日期，已有日期不重复", () => {
  const now = new Date(2026, 10, 3, 9, 0);
  assert.equal(enrichNote({ note: "迎新", now }), "2026-11-03 迎新");
  assert.equal(enrichNote({ note: "2026-11-02 迎新", now }), "2026-11-02 迎新");
  assert.equal(enrichNote({ note: "11月2日迎新", now }), "11月2日迎新");
});

test("场景化备注：没给备注时代打卡按日期+时段+动作合成", () => {
  const now = new Date(2026, 10, 3, 9, 0);
  assert.equal(enrichNote({ scenario: "clock", slotName: "上午", action: "in", now }), "2026-11-03 上午 上班代打卡");
  assert.equal(enrichNote({ scenario: "clock", action: "out", now }), "2026-11-03 下班代打卡");
});

test("场景化备注：积分按模板/时段合成", () => {
  const now = new Date(2026, 10, 3, 9, 0);
  assert.equal(enrichNote({ templateName: "活动分", slotName: "上午", now }), "2026-11-03 上午 活动分");
  assert.equal(enrichNote({ slotName: "上午", now }), "2026-11-03 上午");
  assert.equal(localDateString(now), "2026-11-03");
});

test("无任何依据也要补最基本备注（日常加分/扣分/积分调整）", () => {
  const now = new Date(2026, 10, 3, 9, 0);
  assert.equal(enrichNote({ scenario: "point", point: 2, now }), "2026-11-03 日常加分");
  assert.equal(enrichNote({ scenario: "point", point: -3, now }), "2026-11-03 日常扣分");
  assert.equal(enrichNote({ scenario: "point", point: 0, now }), "2026-11-03 积分记录");
  assert.equal(enrichNote({ now }), "2026-11-03 积分调整");
});

test("日程提交：没写说明也补日期 + 结果 + 标题", () => {
  const now = new Date(2026, 10, 3, 9, 0);
  assert.equal(
    enrichNote({ scenario: "schedule", action: "done", scheduleTitle: "打扫卫生", now }),
    "2026-11-03 提交完成申请：打扫卫生"
  );
  assert.equal(
    enrichNote({ scenario: "schedule", action: "failed", scheduleTitle: "安全巡查", now }),
    "2026-11-03 提交失败申请：安全巡查"
  );
});
