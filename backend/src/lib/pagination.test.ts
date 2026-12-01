import test from "node:test";
import assert from "node:assert/strict";
import { getPagination } from "./pagination";

function paginate(params: Record<string, string> = {}) {
  return getPagination(new URLSearchParams(params));
}

test("getPagination: 默认 page=1、pageSize=20", () => {
  const p = paginate();
  assert.equal(p.page, 1);
  assert.equal(p.pageSize, 20);
  assert.equal(p.skip, 0);
  assert.equal(p.take, 20);
});

test("getPagination: pageSize=2.5 向下取整为 2（整数）", () => {
  const p = paginate({ pageSize: "2.5" });
  assert.equal(p.pageSize, 2);
  assert.ok(Number.isInteger(p.pageSize), "pageSize 必须是整数");
  assert.equal(p.take, 2);
});

test("getPagination: pageSize 上下限 1~100", () => {
  assert.equal(paginate({ pageSize: "999" }).pageSize, 100);
  assert.equal(paginate({ pageSize: "0" }).pageSize, 1);
  assert.equal(paginate({ pageSize: "-5" }).pageSize, 1);
});

test("getPagination: page 非法值回退 1，小数向下取整", () => {
  assert.equal(paginate({ page: "0" }).page, 1);
  assert.equal(paginate({ page: "NaN" }).page, 1);
  assert.equal(paginate({ page: "abc" }).page, 1);
  assert.equal(paginate({ page: "3.9" }).page, 3);
  assert.ok(Number.isInteger(paginate({ page: "3.9" }).page), "page 必须是整数");
});

test("getPagination: skip=(page-1)*pageSize", () => {
  assert.equal(paginate({ page: "3", pageSize: "10" }).skip, 20);
  assert.equal(paginate({ page: "3.9", pageSize: "2.5" }).skip, 4);
  assert.equal(paginate({ page: "999", pageSize: "999" }).skip, 99800);
});

test("getPagination: 空串按缺省处理", () => {
  const p = paginate({ page: "", pageSize: "" });
  assert.equal(p.page, 1);
  assert.equal(p.pageSize, 20);
  assert.equal(p.skip, 0);
});
