import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { metaFromHeaders } from "@/lib/request-context";
import { hit, clientIp } from "@/lib/ratelimit";

const schema = z.object({
  email: z.string().email("邮箱格式不正确"),
  code: z.string().length(6, "验证码为 6 位数字"),
  newPassword: z.string().min(8, "新密码至少 8 位"),
});

/** 用验证码确认重置密码 */
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    const parsed = schema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { email, code, newPassword } = parsed.data;

    // 限流：验证码尝试是针对「单个邮箱」的爆破 → 账号维度 10 次/10 分钟（跨 IP 也拦得住）；
    // IP 维度放宽到 30 次/10 分钟（同一出口 IP 后多人同时找回密码不误伤）
    if (!(await hit(`reset-c:${clientIp(req)}`, 30, 10 * 60_000)) || !(await hit(`reset-c-acct:${email.toLowerCase()}`, 10, 10 * 60_000)))
      return fail("尝试过于频繁，请稍后再试", 429);

    const record = await prisma.config.findUnique({ where: { key: `reset:${email}` } });
    if (!record) return fail("验证码错误或已过期", 400);

    let data: { code: string; expiresAt: number };
    try {
      data = JSON.parse(record.value);
    } catch {
      return fail("验证码错误或已过期", 400);
    }

    if (data.code !== code || Date.now() > data.expiresAt) {
      return fail("验证码错误或已过期", 400);
    }

    await prisma.user.update({
      where: { email },
      data: {
        passwordHash: await hashPassword(newPassword),
        // 重置密码即吊销所有旧会话（含可能被盗的）
        tokenVersion: { increment: 1 },
      },
    });
    await prisma.config.delete({ where: { key: `reset:${email}` } });

    // 敏感操作：密码重置成功（操作人 = 用户本人）
    const resetTarget = await prisma.user.findUnique({ where: { email }, select: { id: true, name: true } });
    await recordAudit({
      ...userOperator(resetTarget ?? { id: email, name: email }),
      scope: "user",
      action: "password-reset",
      targetType: "用户密码",
      targetId: resetTarget?.id ?? email,
      targetLabel: resetTarget?.name ?? email,
      detail: briefDetail({ via: "email-code" }),
      ctx: metaFromHeaders(req.headers), // 未登录路由：显式传入请求上下文以绑定操作主体
    });

    return ok(null);
  } catch (e) {
    return handleError(e, "user/reset/confirm");
  }
}
