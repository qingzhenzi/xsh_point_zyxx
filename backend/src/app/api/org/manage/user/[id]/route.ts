import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { MEMBER_PERM_KEYS, sanitizePerms } from "@/lib/permissions";

const updateSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().max(500).nullable().optional(),
  userId: z.string().nullable().optional(),
  active: z.boolean().optional(),
  /** 性别（male/female；null = 未设置） */
  gender: z.enum(["male", "female"]).nullable().optional(),
  /** 手机号（null 或空串 = 清除） */
  phone: z
    .string()
    .trim()
    .max(20)
    .refine((v) => v === "" || /^[+\-\d ]{5,20}$/.test(v), "手机号格式不正确")
    .nullable()
    .optional(),
  /** 邮箱（null 或空串 = 清除） */
  email: z
    .string()
    .trim()
    .max(50)
    .refine((v) => v === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "邮箱格式不正确")
    .nullable()
    .optional(),
  /** 成员级权限（白名单见 lib/permissions.ts；仅绑定账号的成员生效） */
  permissions: z.array(z.string()).nullable().optional(),
});

/** 更新组织用户 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const orgMember = await prisma.orgMember.findUnique({ where: { id } });
    if (!orgMember) return fail("组织用户不存在", 404);

    const wr = await canWriteOrg(auth.user, orgMember.orgId, "org.member.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

    const body = await req.json().catch(() => null);
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    // 绑定系统用户时校验存在 + 唯一
    if (parsed.data.userId) {
      const sysUser = await prisma.user.findUnique({ where: { id: parsed.data.userId } });
      if (!sysUser) return fail("系统用户不存在", 404);
      const dup = await prisma.orgMember.findUnique({
        where: { orgId_userId: { orgId: orgMember.orgId, userId: parsed.data.userId } },
      });
      if (dup && dup.id !== id) return fail("该系统用户已在此组织", 409);
    }

    const updated = await prisma.orgMember.update({
      where: { id },
      data: {
        ...(parsed.data.name !== undefined && { name: parsed.data.name }),
        ...(parsed.data.description !== undefined && { description: parsed.data.description }),
        ...(parsed.data.userId !== undefined && { userId: parsed.data.userId }),
        ...(parsed.data.active !== undefined && { active: parsed.data.active }),
        ...(parsed.data.gender !== undefined && { gender: parsed.data.gender }),
        ...(parsed.data.phone !== undefined && { phone: parsed.data.phone || null }),
        ...(parsed.data.email !== undefined && { email: parsed.data.email || null }),
        // 成员级权限：白名单过滤 + 去重（空数组/空串归一为 null）
        ...(parsed.data.permissions !== undefined && {
          permissions: (() => {
            const list = sanitizePerms(parsed.data.permissions, MEMBER_PERM_KEYS);
            return list.length ? JSON.stringify(list) : null;
          })(),
        }),
      },
    });

    await recordAudit({
      ...userOperator(auth.user),
      orgId: updated.orgId,
      scope: "orgMember",
      action: parsed.data.active === false ? "archive" : parsed.data.active === true ? "restore" : "update",
      targetType: "组织成员",
      targetId: updated.id,
      targetLabel: updated.name,
      detail: briefDetail({
        ...parsed.data,
        ...(parsed.data.phone !== undefined && { phone: parsed.data.phone || null }),
        ...(parsed.data.email !== undefined && { email: parsed.data.email || null }),
        archiveReason: (body as Record<string, unknown>)?.archiveReason,
      }),
    });

    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/user/[id]");
  }
}
