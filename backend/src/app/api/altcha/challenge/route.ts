import { createAltchaChallenge } from "@/lib/altcha";
import { fail, handleError } from "@/lib/response";
import { hit, clientIp } from "@/lib/ratelimit";
import { prisma } from "@/lib/prisma";
import { NextResponse } from "next/server";

/**
 * 提供 altcha challenge（前端 altcha-widget 用 challenge 属性指向这里）；同 IP 5 分钟 300 次上限。
 * 可选 ?org=<orgId>：公示页场景，目标组织开启公示时按其 altchaStrength 发题（null = 跟随系统设置），
 * 未指定或组织无效时按系统设置 altcha_difficulty 发题。
 */
export async function GET(req: Request) {
  try {
    if (!(await hit(`altcha-c:${clientIp(req)}`, 300, 5 * 60_000))) {
      return fail("请求过于频繁，请稍后再试", 429);
    }

    // 组织级难度覆盖：仅对「启用且开启公示」的组织生效（避免泄露组织状态之外的额外信息）
    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("org");
    let orgStrength: number | null | undefined;
    if (orgId) {
      const org = await prisma.org.findUnique({
        where: { id: orgId },
        select: { altchaStrength: true, active: true, publicStats: true },
      });
      if (org?.active && org.publicStats) orgStrength = org.altchaStrength;
    }

    const challenge = await createAltchaChallenge(orgStrength);
    if (!challenge) {
      return fail("ALTCHA_HMAC_KEY 未配置", 500);
    }
    return NextResponse.json(challenge);
  } catch (e) {
    return handleError(e, "altcha/challenge");
  }
}
