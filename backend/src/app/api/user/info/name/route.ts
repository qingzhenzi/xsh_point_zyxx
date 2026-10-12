import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser, hasRole, ROLES } from "@/lib/auth";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator } from "@/lib/audit";

const schema = z.object({
  /** 姓名 1~20 字（与用户管理表单 maxlength 一致） */
  name: z.string().trim().min(1, "请输入姓名").max(20, "姓名最多 20 字"),
});

/**
 * 修改自己的姓名（个人页）：
 * - 管理员/超管可自改；普通用户不可自改（设计：姓名由管理员在系统用户管理中维护）
 */
export async function PATCH(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    if (!hasRole(auth.user.prems, ROLES.admin)) return fail("普通用户不能修改姓名，请联系管理员", 403);

    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const name = parsed.data.name;
    if (name === auth.user.name) return ok({ name, changed: false });

    const updated = await prisma.user.update({ where: { id: auth.user.id }, data: { name }, select: { id: true, name: true } });
    await recordAudit({
      ...userOperator(auth.user),
      scope: "user",
      action: "update",
      targetType: "用户",
      targetId: auth.user.id,
      targetLabel: name,
      detail: { email: auth.user.email, field: "name", before: auth.user.name, after: name },
    });
    return ok({ name: updated.name, changed: true });
  } catch (e) {
    return handleError(e, "user/info/name");
  }
}
