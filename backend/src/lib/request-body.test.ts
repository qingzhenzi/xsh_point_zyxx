import test from "node:test";
import assert from "node:assert/strict";
import { BodyTooLargeError, readJsonLimited } from "./request-body";

test("readJsonLimited: 正常 JSON", async () => {
  const req = new Request("http://localhost/test", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ok: true }),
  });
  assert.deepEqual(await readJsonLimited(req, 1024), { ok: true });
});

test("readJsonLimited: 超过上限时中止（无 Content-Length 的流式 body）", async () => {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(4096));
      controller.close();
    },
  });
  const req = new Request("http://localhost/test", {
    method: "POST",
    body,
    duplex: "half",
  } as RequestInit);
  await assert.rejects(() => readJsonLimited(req, 1024), BodyTooLargeError);
});

test("readJsonLimited: 非法 JSON 返回 null", async () => {
  const req = new Request("http://localhost/test", { method: "POST", body: "{not json" });
  assert.equal(await readJsonLimited(req, 1024), null);
});
