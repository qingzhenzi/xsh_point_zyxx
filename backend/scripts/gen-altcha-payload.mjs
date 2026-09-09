// 生成测试用 altcha payload（模拟前端 widget 完成 PoW 后提交的内容）
import { createChallenge, solveChallenge, sha } from "altcha/lib";

const hmacKey = process.env.ALTCHA_HMAC_KEY || "dev-altcha-secret";
const cost = Number(process.env.COST) || 1;

const challenge = await createChallenge({
  algorithm: "SHA-256",
  cost,
  deriveKey: sha.deriveKey,
  hmacSignatureSecret: hmacKey,
});

console.error(`解决 challenge（cost=${cost}）...`);
const solution = await solveChallenge({ challenge, deriveKey: sha.deriveKey });

if (!solution) {
  console.error("求解失败");
  process.exit(1);
}

const payload = {
  challenge: { parameters: challenge.parameters, signature: challenge.signature },
  solution,
};

console.log(Buffer.from(JSON.stringify(payload)).toString("base64"));
