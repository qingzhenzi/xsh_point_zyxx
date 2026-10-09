import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import { sendAttendanceCode, SEND_COOLDOWN_SEC } from "@/lib/attendance-verify";

/**
 * 发送考勤打卡邮件验证码（POST /api/org/attendance/clock/code）：
 * - 验证码发到当前登录用户邮箱，10 分钟有效，一次性
 * - 发送冷却 2 分钟（DB 限流，超管/owner/持考勤权限者无需调用——打卡端免验证）
 */
const schema = z.object({ orgId: z.string().min(1) });

export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = schema.safeParse(body);
    if (!parsed.success) return fail("缺少 orgId", 400);
    const orgId = parsed.data.orgId;

    const org = await prisma.org.findUnique({ where: { id: orgId }, select: { id: true, active: true } });
    if (!org) return fail("组织不存在", 404);

    await sendAttendanceCode(auth.user, orgId);
    return ok({ cooldownSec: SEND_COOLDOWN_SEC });
  } catch (e) {
    return handleError(e, "org/attendance/clock/code");
  }
}
