import assert from "node:assert/strict";
import { test } from "node:test";
import { formatSignedPoint, levenshtein, normalizeName, parseNumberToken, splitNameList } from "./normalize";

test("levenshtein 计算编辑距离", () => {
  assert.equal(levenshtein("张三", "张三"), 0);
  assert.equal(levenshtein("张三", "张山"), 1);
  assert.equal(levenshtein("", "abc"), 3);
});

test("normalizeName 去掉称谓与标点", () => {
  assert.equal(normalizeName(" 张三同学 "), "张三");
  assert.equal(normalizeName("李四（组长）"), "李四组长");
});

test("splitNameList 支持常见连接词", () => {
  assert.deepEqual(splitNameList("张三、李四和王五"), ["张三", "李四", "王五"]);
});

test("formatSignedPoint 展示符号", () => {
  assert.equal(formatSignedPoint(5), "+5");
  assert.equal(formatSignedPoint(-2), "-2");
  assert.equal(formatSignedPoint(0), "0");
});

test("parseNumberToken 边界", () => {
  assert.equal(parseNumberToken(5), 5);
  assert.equal(parseNumberToken("一百"), 100);
  assert.equal(parseNumberToken(""), null);
  assert.equal(parseNumberToken(null), null);
});
