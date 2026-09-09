import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";

const updateSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
  userId: z.string().nullable().optional(),
  active: z.boolean().optional(),
});

/** 更新组织用户 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const orgUser = await prisma.orgUser.findUnique({ where: { id } });
    if (!orgUser) return fail("组织用户不存在", 404);

    if (!(await canManageOrg(auth.user, orgUser.orgId))) return fail("无权操作该组织", 403);

    const body = await req.json().catch(() => null);
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    // 绑定系统用户时校验存在 + 唯一
    if (parsed.data.userId) {
      const sysUser = await prisma.user.findUnique({ where: { id: parsed.data.userId } });
      if (!sysUser) return fail("系统用户不存在", 404);
      const dup = await prisma.orgUser.findUnique({
        where: { orgId_userId: { orgId: orgUser.orgId, userId: parsed.data.userId } },
      });
      if (dup && dup.id !== id) return fail("该系统用户已在此组织", 409);
    }

    const updated = await prisma.orgUser.update({
      where: { id },
      data: {
        ...(parsed.data.name !== undefined && { name: parsed.data.name }),
        ...(parsed.data.description !== undefined && { description: parsed.data.description }),
        ...(parsed.data.userId !== undefined && { userId: parsed.data.userId }),
        ...(parsed.data.active !== undefined && { active: parsed.data.active }),
      },
    });

    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/user/[id]");
  }
}

/** 删除组织用户（级联删除其积分、流水、组成员） */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const orgUser = await prisma.orgUser.findUnique({ where: { id } });
    if (!orgUser) return fail("组织用户不存在", 404);

    if (!(await canManageOrg(auth.user, orgUser.orgId))) return fail("无权操作该组织", 403);

    await prisma.orgUser.delete({ where: { id } });
    return ok(null);
  } catch (e) {
    return handleError(e, "org/manage/user/[id]");
  }
}
