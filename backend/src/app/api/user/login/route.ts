import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { verifyPassword } from "@/lib/password";
import { verifyAltcha } from "@/lib/altcha";
import { createSessionToken, setSessionCookie } from "@/lib/session";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { noteLogin } from "@/lib/metrics";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { hit, clientIp } from "@/lib/ratelimit";

const schema = z.object({
  email: z.string().email("邮箱格式不正确"),
  password: z.string().min(1, "请输入密码"),
  altcha: z.string().optional(), // altcha 客户端提交的 base64 payload
});

export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    const parsed = schema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { email, password, altcha } = parsed.data;

    // 限流：同 IP+邮箱 5 分钟内最多 10 次（防暴力破解）
    if (!hit(`login:${clientIp(req)}:${email.toLowerCase()}`, 10, 5 * 60_000)) {
      noteLogin(false);
      return fail("尝试过于频繁，请 5 分钟后再试", 429);
    }

    // 人机验证（altcha）
    if (!(await verifyAltcha(altcha))) {
      noteLogin(false);
      return fail("人机验证失败，请重试", 400);
    }

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !user.active) {
      noteLogin(false);
      return fail("邮箱或密码错误", 401);
    }
    if (!(await verifyPassword(password, user.passwordHash))) {
      noteLogin(false);
      return fail("邮箱或密码错误", 401);
    }

    const token = await createSessionToken({ userId: user.id, prems: user.prems });
    await setSessionCookie(token);
    noteLogin(true);

    // 登录成功写入审计（失败仅内存计数，避免审计表被暴刷）
    await recordAudit({
      ...userOperator(user),
      scope: "auth",
      action: "login",
      targetType: "系统登录",
      targetId: user.id,
      targetLabel: user.email,
      detail: briefDetail({ prems: user.prems }),
    });

    return ok({
      id: user.id,
      name: user.name,
      email: user.email,
      prems: user.prems,
    });
  } catch (e) {
    return handleError(e, "user/login");
  }
}
