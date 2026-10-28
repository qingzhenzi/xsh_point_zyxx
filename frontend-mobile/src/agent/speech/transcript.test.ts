import assert from "node:assert/strict";
import { test } from "node:test";
import { composeSpeechText } from "./transcript";

test("空输入框直接使用语音文本", () => {
  assert.equal(composeSpeechText("", "", "给张三加5分"), "给张三加5分");
});

test("保留用户已输入内容，空格分隔", () => {
  assert.equal(composeSpeechText("备注：", "今天活动", ""), "备注： 今天活动");
  assert.equal(composeSpeechText("备注：   ", "", "明天"), "备注： 明天");
});

test("临时结果覆盖，已确定结果累计", () => {
  assert.equal(composeSpeechText("", "给张三", "加5分"), "给张三加5分");
  assert.equal(composeSpeechText("前缀", "给张三", ""), "前缀 给张三");
});

test("没有语音文本时保持原输入不变", () => {
  assert.equal(composeSpeechText("原内容", "", ""), "原内容");
});
