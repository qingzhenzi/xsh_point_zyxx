import { z } from "zod";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import { verifyAltcha } from "@/lib/altcha";
import { getSetting } from "@/lib/settings";
import { hit } from "@/lib/ratelimit";
import { sendMail } from "@/lib/mail";

/**
 * 发送「修改邮箱」验证码（POST /api/user/info/email/code）：
 * - 验证码发到新邮箱，验证新邮箱的所有权（与忘记密码同一套模式）
 * - altcha 人机验证防刷（与登录同一套 PoW）
 * - 每日请求次数由系统设置 email_change_daily_limit 控制（默认 3，0 = 关闭自助修改）
 */
const schema = z.object({
  email: z.string().trim().toLowerCase().email("邮箱格式不正确"),
  altcha: z.string().optional(),
});

export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = schema.safeParse(body);
    if (!parsed.success) return fail("请输入正确的新邮箱", 400);
    const { email, altcha } = parsed.data;

    // 人机验证（防脚本滥用）
    if (!(await verifyAltcha(altcha))) {
      return fail("人机验证失败，请重试", 400);
    }

    // 每日次数限制（0 = 关闭自助修改）
    const rawLimit = await getSetting("email_change_daily_limit");
    const limit = rawLimit === "" ? 3 : Math.max(0, Number(rawLimit) || 0);
    if (limit <= 0) {
      return fail("管理员已关闭邮箱自助修改，请联系管理员处理", 403);
    }

    if (email === auth.user.email.toLowerCase()) {
      return fail("新邮箱与当前邮箱相同", 400);
    }
    const dup = await prisma.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" }, id: { not: auth.user.id } },
      select: { id: true },
    });
    if (dup) return fail("该邮箱已被其他账号使用", 409);

    // 限流：单用户 10 分钟 5 次 + 同一新邮箱 10 分钟 3 次（防邮件轰炸）
    if (!(await hit(`emailchg-send:${auth.user.id}`, 5, 10 * 60_000)) || !(await hit(`emailchg-send-acct:${email}`, 3, 10 * 60_000))) {
      return fail("发送过于频繁，请稍后再试", 429);
    }

    // 每日配额：持久化计数（重启不丢失），按本地日期滚动
    const today = new Date();
    const dateStr = `${today.getFullYear()}-${today.getMonth() + 1}-${today.getDate()}`;
    const cntKey = `emailchg-cnt:${auth.user.id}`;
    const cntRow = await prisma.config.findUnique({ where: { key: cntKey } });
    let cnt: { date: string; count: number } = { date: dateStr, count: 0 };
    if (cntRow) {
      try {
        const p = JSON.parse(cntRow.value) as { date: string; count: number };
        if (p.date === dateStr) cnt = p;
      } catch {
        /* 损坏记录按 0 处理 */
      }
    }
    if (cnt.count >= limit) {
      return fail(`今日请求次数已达上限（${limit} 次/天），请明天再试或联系管理员`, 429);
    }
    await prisma.config.upsert({
      where: { key: cntKey },
      create: { key: cntKey, value: JSON.stringify({ date: dateStr, count: cnt.count + 1 }) },
      update: { value: JSON.stringify({ date: dateStr, count: cnt.count + 1 }) },
    });

    // 生成 6 位验证码，绑定「用户 + 新邮箱」，5 分钟有效
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
    const payload = JSON.stringify({ code, email, expiresAt: Date.now() + 5 * 60 * 1000 });
    await prisma.config.upsert({
      where: { key: `emailchg:${auth.user.id}` },
      create: { key: `emailchg:${auth.user.id}`, value: payload },
      update: { value: payload },
    });

    await sendMail(
      email,
      "修改邮箱验证码",
      `您的验证码是 ${code}，5 分钟内有效。验证码用于将账号（${auth.user.name}）的登录邮箱变更为本地址。若非本人操作请忽略。`
    );

    return ok(null);
  } catch (e) {
    return handleError(e, "user/info/email/code");
  }
}
