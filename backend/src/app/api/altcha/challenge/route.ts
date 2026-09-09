import { createAltchaChallenge } from "@/lib/altcha";
import { fail, handleError } from "@/lib/response";
import { NextResponse } from "next/server";

/** 提供 altcha challenge（前端 widget 用 challengeurl 指向这里） */
export async function GET() {
  try {
    const challenge = await createAltchaChallenge();
    if (!challenge) {
      return fail("ALTCHA_HMAC_KEY 未配置", 500);
    }
    return NextResponse.json(challenge);
  } catch (e) {
    return handleError(e, "altcha/challenge");
  }
}
