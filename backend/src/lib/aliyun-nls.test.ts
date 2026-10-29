import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalizeParams, getNlsProfiles, getPublicNlsProfiles, percentEncode, signRpcRequest } from "./aliyun-nls";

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

test("模型项目：默认 APP_KEY 与多项目 JSON", () => {
  const oldProfiles = process.env.ALIYUN_ASR_PROFILES;
  const oldKey = process.env.ALIYUN_ASR_APP_KEY;
  const oldLabel = process.env.ALIYUN_ASR_MODEL_LABEL;
  try {
    delete process.env.ALIYUN_ASR_PROFILES;
    process.env.ALIYUN_ASR_APP_KEY = "default-key";
    process.env.ALIYUN_ASR_MODEL_LABEL = "Paraformer 实时";
    assert.deepEqual(getNlsProfiles(), [{ id: "default", label: "Paraformer 实时", appKey: "default-key" }]);

    process.env.ALIYUN_ASR_PROFILES = JSON.stringify([
      { id: "paraformer", label: "Paraformer 实时", appKey: "k1" },
      { id: "funasr", label: "Fun-ASR 实时", appKey: "k2" },
    ]);
    assert.deepEqual(getNlsProfiles().map((p) => p.id), ["paraformer", "funasr"]);
    assert.equal(getPublicNlsProfiles().defaultId, "paraformer");
  } finally {
    if (oldProfiles === undefined) delete process.env.ALIYUN_ASR_PROFILES;
    else process.env.ALIYUN_ASR_PROFILES = oldProfiles;
    if (oldKey === undefined) delete process.env.ALIYUN_ASR_APP_KEY;
    else process.env.ALIYUN_ASR_APP_KEY = oldKey;
    if (oldLabel === undefined) delete process.env.ALIYUN_ASR_MODEL_LABEL;
    else process.env.ALIYUN_ASR_MODEL_LABEL = oldLabel;
  }
});
