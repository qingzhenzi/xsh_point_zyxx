import assert from "node:assert/strict";
import { test } from "node:test";
import {
  chatEndpoint,
  defaultModelSettings,
  isExternalConfigured,
  isServerMode,
  maskedKey,
  normalizeBaseUrl,
  validateExternalConfig,
} from "./settings";

const base = { ...defaultModelSettings().external, apiKey: "sk-test" };

test("默认使用服务端大模型而不是本地规则", () => {
  const d = defaultModelSettings();
  assert.equal(d.mode, "server");
  assert.equal(isServerMode(d), true);
  assert.equal(d.external.enabled, true);
  assert.match(d.external.baseUrl, /deepseek/);
  assert.match(d.external.model, /deepseek/);
  assert.equal(d.speechProvider, "browser");
});

test("normalizeBaseUrl 去末尾斜杠", () => {
  assert.equal(normalizeBaseUrl(" https://api.example.com/v1/// "), "https://api.example.com/v1");
});

test("chatEndpoint 兼容 /v1 与完整路径", () => {
  assert.equal(chatEndpoint("https://api.deepseek.com/v1"), "https://api.deepseek.com/v1/chat/completions");
  assert.equal(
    chatEndpoint("https://api.example.com/v1/chat/completions"),
    "https://api.example.com/v1/chat/completions"
  );
});

test("允许 https 与本机 http，拒绝其他 http 和内嵌账号", () => {
  assert.deepEqual(validateExternalConfig({ ...base, baseUrl: "https://api.example.com/v1", model: "m" }), []);
  assert.deepEqual(validateExternalConfig({ ...base, baseUrl: "http://localhost:11434/v1", model: "m", apiKey: "" }), []);
  assert.deepEqual(validateExternalConfig({ ...base, baseUrl: "http://127.0.0.1:8000/v1", model: "m", apiKey: "" }), []);
  assert.ok(validateExternalConfig({ ...base, baseUrl: "http://evil.example.com/v1", model: "m" }).length > 0);
  assert.ok(validateExternalConfig({ ...base, baseUrl: "https://user:pass@api.example.com/v1", model: "m" }).length > 0);
  assert.ok(validateExternalConfig({ ...base, baseUrl: "file:///etc/passwd", model: "m" }).length > 0);
});

test("外部接口必须填模型名", () => {
  const errors = validateExternalConfig({ ...base, baseUrl: "https://api.example.com/v1", model: "" });
  assert.ok(errors.some((e) => e.includes("模型名")));
});

test("isExternalConfigured 同时要求开关、URL、模型；远程接口还要求 Key", () => {
  assert.equal(isExternalConfigured({ ...base, enabled: true, baseUrl: "https://x/v1", model: "m" }), true);
  assert.equal(isExternalConfigured({ ...base, enabled: false, baseUrl: "https://x/v1", model: "m" }), false);
  assert.equal(isExternalConfigured({ ...base, enabled: true, baseUrl: "", model: "m" }), false);
  assert.equal(isExternalConfigured({ ...base, enabled: true, baseUrl: "https://x/v1", model: "m", apiKey: "" }), false);
  assert.equal(
    isExternalConfigured({ ...base, enabled: true, baseUrl: "http://localhost:11434/v1", model: "m", apiKey: "" }),
    true
  );
});

test("maskedKey 不暴露完整 Key", () => {
  const key = "sk-1234567890abcdef";
  const masked = maskedKey(key);
  assert.ok(masked.includes("sk-1"));
  assert.ok(masked.includes("cdef"));
  assert.ok(!masked.includes("234567890"));
  assert.equal(maskedKey(""), "未填写");
});
