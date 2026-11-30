import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { verifyPassword } from "@/lib/password";
import { verifyAltcha } from "@/lib/altcha";
import { createSessionToken, setSessionCookie } from "@/lib/session";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { noteLogin } from "@/lib/metrics";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { hit, hitUndo, bump, count, resetBucket, clientIp } from "@/lib/ratelimit";
import { BodyTooLargeError, readJsonLimited } from "@/lib/request-body";

const schema = z.object({
  email: z.string().email("邮箱格式不正确"),
  password: z.string().min(1, "请输入密码"),
  altcha: z.string().optional(), // altcha 客户端提交的 base64 payload
});

export async function POST(req: Request) {
  try {
    // 登录请求很小（<64KB）：先限长再解析，避免超大 body 在 zod 校验前就把内存吃满
    let body: unknown = null;
    try {
      body = await readJsonLimited(req, 64 * 1024);
    } catch (e) {
      if (e instanceof BodyTooLargeError) return fail("请求体过大", 413);
      throw e;
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { email, password, altcha } = parsed.data;
    const ip = clientIp(req);
    const emailKey = email.toLowerCase();

    // 限流①：IP 级防资源耗尽（成功登录后退还额度 → 公司/校园等同一出口 IP 后的多人正常登录不会被误伤）
    if (!(await hit(`login-ip:${ip}`, 60, 5 * 60_000))) {
      noteLogin(false);
      return fail("尝试过于频繁，请 5 分钟后再试", 429);
    }

    // 人机验证（altcha PoW：换 IP 也要付出计算成本，是针对代理池分布式撞库的核心防线）
    if (!(await verifyAltcha(altcha))) {
      noteLogin(false);
      return fail("人机验证失败，请重试", 400);
    }

    const user = await prisma.user.findUnique({ where: { email } });

    if (!user || !user.active || !(await verifyPassword(password, user.passwordHash))) {
      noteLogin(false);
      // 限流②：同 IP+邮箱失败 10 次/5 分钟（单点爆破）
      const burstBlocked = !(await hit(`login:${ip}:${emailKey}`, 10, 5 * 60_000));
      // 限流③：同邮箱全局失败 10 次/15 分钟（跨 IP 换代理池撞库也拦得住；只计失败，永不影响输对密码的人）
      // 失败导向限流③：同邮箱全局失败计数（原子自增并取窗口计数；跨 IP 换代理池撞库也拦得住）
      const failCount = await bump(`login-fail:${emailKey}`, 15 * 60_000);
      const acctLocked = failCount >= 10;
      if (burstBlocked || acctLocked) {
        return fail("尝试过于频繁，请 15 分钟后再试", 429);
      }
      return fail("邮箱或密码错误", 401);
    }

    // 成功：重置该账号失败计数 + 退还 IP 额度
    await resetBucket(`login-fail:${emailKey}`);
    await resetBucket(`login:${ip}:${emailKey}`);
    await hitUndo(`login-ip:${ip}`);

    const token = await createSessionToken({ userId: user.id, prems: user.prems, tokenVersion: user.tokenVersion });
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
