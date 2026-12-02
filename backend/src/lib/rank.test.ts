import test from "node:test";
import assert from "node:assert/strict";
import { competitionRankMap } from "./rank";

test("并列名次：同分同名次，下一名跳号", () => {
  const rows = [68, 67.5, 64, 63, 62, 60, 58.5, 58, 58, 56, 56, 56, 55];
  const map = competitionRankMap(rows, (v) => v);
  assert.equal(map.get(68), 1);
  assert.equal(map.get(58), 8);
  assert.equal(map.get(56), 10);
  assert.equal(map.get(55), 13);
});

test("并列名次：首尾连续同分", () => {
  const map = competitionRankMap([10, 10, 10, 8, 8, 7], (v) => v);
  assert.equal(map.get(10), 1);
  assert.equal(map.get(8), 4);
  assert.equal(map.get(7), 6);
});
