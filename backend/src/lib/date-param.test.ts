import test from "node:test";
import assert from "node:assert/strict";
import { parseDayParam } from "./date-param";

test("parseDayParam: 非法输入返回 null", () => {
  for (const v of ["abc", "2026-02-31", "0000-01-01", "9999-99-99", "2026-13-01", "2026-1-1"]) {
    assert.equal(parseDayParam(v, false), null, `应拒绝 ${v}`);
  }
});

test("parseDayParam: 合法日期返回 Date", () => {
  const d = parseDayParam("2026-11-30", false);
  assert.ok(d instanceof Date);
  assert.equal(d.getFullYear(), 2026);
  assert.equal(d.getMonth(), 10);
  assert.equal(d.getDate(), 30);

  const end = parseDayParam("2026-11-30", true);
  assert.ok(end instanceof Date);
  assert.equal(end.getHours(), 23);
  assert.equal(end.getMinutes(), 59);
});

test("parseDayParam: 未传返回 undefined", () => {
  assert.equal(parseDayParam(null, false), undefined);
  assert.equal(parseDayParam("", true), undefined);
});
