import test from "node:test";
import assert from "node:assert/strict";
import { buildPointLogWhere } from "./point";

function where(params: Record<string, string>) {
  const sp = new URLSearchParams({ orgId: "org-1", ...params });
  return buildPointLogWhere(sp) as Record<string, unknown> & {
    OR?: { logDate?: { gte?: Date; lte?: Date } | null; createdAt?: { gte?: Date; lte?: Date } }[];
    createdAt?: { gte?: Date; lte?: Date };
  };
}

test("buildPointLogWhere: 默认按入账时间（服务器本地自然日）筛选", () => {
  const w = where({ startDate: "2026-11-25", endDate: "2026-11-26" });
  assert.ok(w.createdAt);
  assert.equal(w.createdAt!.gte!.getTime(), new Date("2026-11-25T00:00:00.000").getTime());
  assert.equal(w.createdAt!.lte!.getTime(), new Date("2026-11-26T23:59:59.999").getTime());
  assert.equal(w.OR, undefined);
});

test("buildPointLogWhere: 传入 tz 时按用户设备时区切日（东八区零点=前一天 16:00Z）", () => {
  const w = where({ startDate: "2026-11-25", endDate: "2026-11-25", tz: "Asia/Shanghai" });
  assert.ok(w.createdAt);
  assert.equal(w.createdAt!.gte!.toISOString(), "2026-11-24T16:00:00.000Z");
  assert.equal(w.createdAt!.lte!.toISOString(), "2026-11-25T15:59:59.999Z");
});

test("buildPointLogWhere: 非法/空 tz 回退服务器本地，不抛错", () => {
  for (const tz of ["", "Not/AZone", "UTC"]) {
    const w = where({ startDate: "2026-11-25", tz });
    assert.equal(w.createdAt!.gte!.getTime(), new Date("2026-11-25T00:00:00.000").getTime());
  }
});

test("buildPointLogWhere: dateField=logDate 时按业务发生日筛选，并为旧数据回退入账日", () => {
  const w = where({ startDate: "2026-11-25", endDate: "2026-11-25", dateField: "logDate" });
  assert.equal(w.createdAt, undefined, "不应再直接按 createdAt 过滤");
  assert.ok(Array.isArray(w.OR));
  assert.equal(w.OR!.length, 2);

  const biz = w.OR![0] as { logDate: { gte: Date; lte: Date } };
  // logDate 以服务器本地零点入库，边界也用本地自然日
  assert.equal(biz.logDate.gte.getTime(), new Date("2026-11-25T00:00:00.000").getTime());
  assert.equal(biz.logDate.lte.getTime(), new Date("2026-11-25T23:59:59.999").getTime());

  const fallback = w.OR![1] as { logDate: null; createdAt: { gte: Date; lte: Date } };
  assert.equal(fallback.logDate, null);
  assert.equal(fallback.createdAt.gte.getTime(), new Date("2026-11-25T00:00:00.000").getTime());
});

test("buildPointLogWhere: 非法日期被忽略而不是抛出 Invalid Date", () => {
  const w = where({ startDate: "abc", endDate: "2026-02-31" });
  assert.equal(w.createdAt, undefined);
  assert.equal(w.OR, undefined);
});

test("buildPointLogWhere: 非法业务日期也不会生成空的 OR 条件", () => {
  const w = where({ startDate: "2026-13-01", dateField: "logDate" });
  assert.equal(w.OR, undefined);
});

test("buildPointLogWhere: 方向/模板/状态与业务日期条件同时生效", () => {
  const w = where({
    startDate: "2026-11-25",
    endDate: "2026-11-25",
    dateField: "logDate",
    direction: "minus",
    templateId: "tpl-1",
    type: "active",
  });
  assert.deepEqual(w.point, { lt: 0 });
  assert.equal(w.pointTemplateId, "tpl-1");
  assert.equal(w.active, true);
  assert.ok(Array.isArray(w.OR));
});

test("buildPointLogWhere: 不传日期不产生日期条件", () => {
  const w = where({ dateField: "logDate" });
  assert.equal(w.OR, undefined);
  assert.equal(w.createdAt, undefined);
});
