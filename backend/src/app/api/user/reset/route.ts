import { z } from "zod";
import crypto from "crypto";
import { prisma } from "@/lib/prisma";
import { verifyAltcha } from "@/lib/altcha";
import { sendMail } from "@/lib/mail";
import { ok, fail, handleError, zodMessage } from "@/lib/response";

const schema = z.object({
  email: z.string().email("邮箱格式不正确"),
  altcha: z.string().optional(),
});

/** 发送重置密码验证码（不暴露邮箱是否存在） */
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null);
    const parsed = schema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { email, altcha } = parsed.data;
    if (!(await verifyAltcha(altcha))) return fail("人机验证失败，请重试", 400);

    const user = await prisma.user.findUnique({ where: { email } });
    if (user && user.active) {
      const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
      const payload = JSON.stringify({ code, expiresAt: Date.now() + 5 * 60 * 1000 });

      await prisma.config.upsert({
        where: { key: `reset:${email}` },
        create: { key: `reset:${email}`, value: payload },
        update: { value: payload },
      });

      await sendMail(
        email,
        "重置密码验证码",
        `您的验证码是 ${code}，5 分钟内有效。若非本人操作请忽略。`
      );
    }

    return ok(null);
  } catch (e) {
    return handleError(e, "user/reset");
  }
}
