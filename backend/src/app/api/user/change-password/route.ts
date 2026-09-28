import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { verifyPassword, hashPassword } from "@/lib/password";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { hit } from "@/lib/ratelimit";

const schema = z.object({
  oldPassword: z.string().min(1, "请输入当前密码"),
  newPassword: z.string().min(8, "新密码至少 8 位").max(64),
});

/** 登录用户修改自己的密码（校验旧密码；桌面/移动端个人设置共用） */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    // 限流：单账号 10 分钟 10 次（防暴力试旧密码）
    if (!(await hit(`chpwd:${auth.user.id}`, 10, 10 * 60_000))) return fail("操作过于频繁，请稍后再试", 429);

    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const user = await prisma.user.findUnique({ where: { id: auth.user.id } });
    if (!user) return fail("账号不存在", 404);
    if (!(await verifyPassword(parsed.data.oldPassword, user.passwordHash))) return fail("当前密码不正确", 400);
    if (parsed.data.oldPassword === parsed.data.newPassword) return fail("新密码不能与当前密码相同", 400);

    await prisma.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(parsed.data.newPassword) } });
    await recordAudit({
      ...userOperator(auth.user),
      scope: "auth",
      action: "update",
      targetType: "账号密码",
      targetId: user.id,
      targetLabel: user.email,
      detail: briefDetail({ action: "change-password" }),
    });
    return ok({ changed: true });
  } catch (e) {
    return handleError(e, "user/change-password");
  }
}
