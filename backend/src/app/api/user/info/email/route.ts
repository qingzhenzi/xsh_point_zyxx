import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { metaFromHeaders } from "@/lib/request-context";
import { hit } from "@/lib/ratelimit";
import { sendMail } from "@/lib/mail";

/**
 * 确认修改邮箱（POST /api/user/info/email）：
 * - 校验发到新邮箱的验证码（与忘记密码同一套模式；altcha 防刷在「发送验证码」一步）
 * - 成功后清除验证码记录 + 审计 + 向旧邮箱发安全提醒（尽力而为）
 */
const schema = z.object({
  email: z.string().trim().toLowerCase().email("邮箱格式不正确"),
  code: z.string().length(6, "验证码为 6 位数字"),
});

export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = schema.safeParse(body);
    if (!parsed.success) return fail("请输入新邮箱和 6 位验证码", 400);
    const { email, code } = parsed.data;

    // 验证码尝试是针对单个账号的爆破 → 用户维度限流 10 次/10 分钟
    if (!(await hit(`emailchg-c:${auth.user.id}`, 10, 10 * 60_000))) {
      return fail("尝试过于频繁，请稍后再试", 429);
    }

    const record = await prisma.config.findUnique({ where: { key: `emailchg:${auth.user.id}` } });
    if (!record) return fail("验证码错误或已过期", 400);

    let data: { code: string; email: string; expiresAt: number };
    try {
      data = JSON.parse(record.value);
    } catch {
      return fail("验证码错误或已过期", 400);
    }
    if (data.code !== code || data.email.toLowerCase() !== email || Date.now() > data.expiresAt) {
      return fail("验证码错误或已过期", 400);
    }

    if (email === auth.user.email.toLowerCase()) {
      return fail("新邮箱与当前邮箱相同", 400);
    }
    // 竞态兜底：发送验证码后邮箱可能被他人占用
    const dup = await prisma.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" }, id: { not: auth.user.id } },
      select: { id: true },
    });
    if (dup) return fail("该邮箱已被其他账号使用", 409);

    const oldEmail = auth.user.email;
    await prisma.user.update({ where: { id: auth.user.id }, data: { email } });
    await prisma.config.delete({ where: { key: `emailchg:${auth.user.id}` } }).catch(() => {});

    await recordAudit({
      ...userOperator(auth.user),
      scope: "user",
      action: "email-change",
      targetType: "用户邮箱",
      targetId: auth.user.id,
      targetLabel: auth.user.name,
      detail: briefDetail({ from: oldEmail, to: email, via: "email-code" }),
      ctx: metaFromHeaders(req.headers),
    });

    // 安全提醒发到旧邮箱（尽力而为，未配置 SMTP 时静默跳过）
    sendMail(
      oldEmail,
      "【安全提醒】您的账号邮箱已变更",
      `您的账号（${auth.user.name}）的登录邮箱已由 ${oldEmail} 变更为 ${email}。\n如非您本人操作，请立即联系管理员。\n时间：${new Date().toLocaleString("zh-CN", { hour12: false })}`
    ).catch(() => {});

    return ok({ email });
  } catch (e) {
    return handleError(e, "user/info/email");
  }
}
