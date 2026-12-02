import test from "node:test";
import assert from "node:assert/strict";
import { issuePublicToken, verifyPublicToken, normalizePublicBinding, publicBindingFromRequest } from "./publicToken";

process.env.SESSION_SECRET = "unit-test-public-token-secret";

test("token 绑定同一浏览器 nonce 才通过", () => {
  const { token, expiresAt } = issuePublicToken("org-1", 30, "nonce-0123456789abcdef");
  assert.equal(verifyPublicToken("org-1", token, "nonce-0123456789abcdef"), true);
  assert.equal(verifyPublicToken("org-1", token, "nonce-ffffffffffffffff"), false);
  assert.equal(verifyPublicToken("org-1", token, ""), false);
  assert.equal(verifyPublicToken("org-2", token, "nonce-0123456789abcdef"), false);
  assert.ok(new Date(expiresAt).getTime() > Date.now());
});

test("token 内只保存绑定值摘要，不保存原 nonce", () => {
  const nonce = "nonce-0123456789abcdef";
  const { token } = issuePublicToken("org-1", 30, nonce);
  const payload = JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString("utf8")) as { n?: string };
  assert.ok(payload.n);
  assert.notEqual(payload.n, nonce);
  assert.ok(!token.includes(nonce));
});

test("篡改签名被拒绝", () => {
  const { token } = issuePublicToken("org-1", 30, "nonce-0123456789abcdef");
  const forged = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
  assert.equal(verifyPublicToken("org-1", forged, "nonce-0123456789abcdef"), false);
});

test("绑定值格式校验与请求头优先级", () => {
  assert.equal(normalizePublicBinding("nonce-0123456789abcdef"), "nonce-0123456789abcdef");
  assert.equal(normalizePublicBinding("bad"), null);
  assert.equal(normalizePublicBinding(""), null);
  const req = new Request("http://localhost/", {
    headers: {
      "x-public-nonce": "session-nonce-012345",
      "x-client-id": "client-id-0123456789",
    },
  });
  assert.equal(publicBindingFromRequest(req), "session-nonce-012345");
  const legacy = new Request("http://localhost/", { headers: { "x-client-id": "client-id-0123456789" } });
  assert.equal(publicBindingFromRequest(legacy), "client-id-0123456789");
});

test("缺少/非法绑定值时签发失败", () => {
  assert.throws(() => issuePublicToken("org-1", 30, ""));
  assert.throws(() => issuePublicToken("org-1", 30, "bad"));
});
