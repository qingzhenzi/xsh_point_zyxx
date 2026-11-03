import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeDrafts } from "./compound";
import type { AgentDraft } from "./types";

test("同模板/时段的多个积分动作合并成一张卡", () => {
  const a: AgentDraft = {
    reply: "a",
    engine: "local-rules",
    confidence: 0.9,
    plan: { kind: "point.adjust", entries: [{ memberId: "m1", memberName: "张三", point: 5 }], instruction: "a" },
  };
  const b: AgentDraft = {
    reply: "b",
    engine: "local-rules",
    confidence: 0.9,
    plan: { kind: "point.adjust", entries: [{ memberId: "m2", memberName: "李四", point: 2 }], instruction: "b" },
  };
  const merged = mergeDrafts([a, b]);
  assert.equal(merged.plan?.kind, "point.adjust");
  if (merged.plan?.kind !== "point.adjust") return;
  assert.equal(merged.plan.entries.length, 2);
  assert.equal(merged.followups, undefined);
});

test("多个日程动作合并成批量日程卡", () => {
  const a: AgentDraft = {
    reply: "a",
    engine: "local-rules",
    confidence: 0.9,
    plan: {
      kind: "schedule.submit",
      scheduleId: "s1",
      scheduleTitle: "打扫卫生",
      targetType: "done",
      instruction: "a",
    },
  };
  const b: AgentDraft = {
    reply: "b",
    engine: "local-rules",
    confidence: 0.9,
    plan: {
      kind: "schedule.submit",
      scheduleId: "s2",
      scheduleTitle: "迎新晚会布置",
      targetType: "done",
      instruction: "b",
    },
  };
  const merged = mergeDrafts([a, b]);
  assert.equal(merged.plan?.kind, "schedule.batchSubmit");
  if (merged.plan?.kind !== "schedule.batchSubmit") return;
  assert.equal(merged.plan.items.length, 2);
});

test("不同类型的动作保留为 followups，分别确认", () => {
  const a: AgentDraft = {
    reply: "a",
    engine: "local-rules",
    confidence: 0.9,
    plan: { kind: "point.adjust", entries: [{ memberId: "m1", memberName: "张三", point: 5 }], instruction: "a" },
  };
  const b: AgentDraft = {
    reply: "b",
    engine: "local-rules",
    confidence: 0.9,
    plan: { kind: "navigate", path: "/org-logs", label: "积分流水" },
  };
  const merged = mergeDrafts([a, b]);
  assert.equal(merged.plan?.kind, "point.adjust");
  assert.equal(merged.followups?.length, 1);
  assert.equal(merged.followups?.[0].plan?.kind, "navigate");
});
