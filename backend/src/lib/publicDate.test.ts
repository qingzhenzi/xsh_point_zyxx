import test from "node:test";
import assert from "node:assert/strict";
import { buildPublicDateFilter } from "./publicDate";

test("公示日期：默认按入账时间，不传范围则无日期条件", () => {
  const f = buildPublicDateFilter(new URLSearchParams());
  assert.ok(!("error" in f));
  if ("error" in f) return;
  assert.equal(f.dateField, "createdAt");
  assert.equal(f.inRange, false);
  assert.deepEqual(f.where, {});
});

test("公示日期：logDate 业务日 + 空值回退 createdAt", () => {
  const f = buildPublicDateFilter(new URLSearchParams({ dateField: "logDate", endDate: "2026-11-28" }));
  assert.ok(!("error" in f));
  if ("error" in f) return;
  assert.equal(f.dateField, "logDate");
  assert.equal(f.inRange, true);
  const or = (f.where as { OR?: Record<string, unknown>[] }).OR;
  assert.ok(Array.isArray(or));
  assert.ok(or?.some((x) => "logDate" in x));
  assert.ok(or?.some((x) => x.logDate === null && "createdAt" in x));
});

test("公示日期：createdAt 范围只生成 createdAt", () => {
  const f = buildPublicDateFilter(new URLSearchParams({ startDate: "2026-11-01", endDate: "2026-11-28" }));
  assert.ok(!("error" in f));
  if ("error" in f) return;
  assert.deepEqual(Object.keys(f.where), ["createdAt"]);
});

test("公示日期：非法日期返回错误", () => {
  const f = buildPublicDateFilter(new URLSearchParams({ endDate: "2026-02-31" }));
  assert.ok("error" in f);
});
