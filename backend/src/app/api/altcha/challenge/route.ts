import { createAltchaChallenge } from "@/lib/altcha";
import { fail, handleError } from "@/lib/response";
import { hit, clientIp } from "@/lib/ratelimit";
import { NextResponse } from "next/server";

/** 提供 altcha challenge（前端 widget 用 challengeurl 指向这里）；同 IP 5 分钟 300 次上限 */
export async function GET(req: Request) {
  try {
    if (!hit(`altcha-c:${clientIp(req)}`, 300, 5 * 60_000)) {
      return fail("请求过于频繁，请稍后再试", 429);
    }
    const challenge = await createAltchaChallenge();
    if (!challenge) {
      return fail("ALTCHA_HMAC_KEY 未配置", 500);
    }
    return NextResponse.json(challenge);
  } catch (e) {
    return handleError(e, "altcha/challenge");
  }
}
