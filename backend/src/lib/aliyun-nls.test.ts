import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalizeParams, percentEncode, signRpcRequest } from "./aliyun-nls";

test("percentEncode 符合阿里云 POP 规则", () => {
  assert.equal(percentEncode("a b"), "a%20b");
  assert.equal(percentEncode("a+b"), "a%2Bb");
  assert.equal(percentEncode("a*b"), "a%2Ab");
  assert.equal(percentEncode("a~b"), "a~b");
  assert.equal(percentEncode("a/b"), "a%2Fb");
});

test("canonicalizeParams 按参数名排序", () => {
  assert.equal(canonicalizeParams({ B: "2", A: "1" }), "A=1&B=2");
});

test("阿里云文档固定参数签名向量", () => {
  // https://help.aliyun.com/zh/isi/getting-started/use-http-or-https-to-obtain-an-access-token
  const params = {
    AccessKeyId: "my_access_key_id",
    Action: "CreateToken",
    Format: "JSON",
    RegionId: "cn-shanghai",
    SignatureMethod: "HMAC-SHA1",
    SignatureNonce: "b924c8c3-6d03-4c5d-ad36-d984d3116788",
    SignatureVersion: "1.0",
    Timestamp: "2019-04-18T08:32:31Z",
    Version: "2019-02-28",
  };
  assert.equal(signRpcRequest(params, "my_access_key_secret"), "hHq4yNsPitlfDJ2L0nQPdugdEzM=");
});
