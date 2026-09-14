import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";
import { sanitizePerms, ORG_PERM_KEYS } from "@/lib/permissions";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

const updateSchema = z.object({
  /** 组织级 RBAC 权限（仅 owner / superadmin 可编辑，防提权） */
  permissions: z.array(z.string()).optional(),
  active: z.boolean().optional(),
});

/** 更新组织用户（权限/启停；仅 owner / superadmin） */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const orgUser = await prisma.orgUser.findUnique({ where: { id } });
    if (!orgUser) return fail("组织用户不存在", 404);
    if (!(await canManageOrg(auth.user, orgUser.orgId))) return fail("仅组织所有者可管理组织用户", 403);

    const body = await req.json().catch(() => null);
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const updated = await prisma.orgUser.update({
      where: { id },
      data: {
        ...(parsed.data.permissions !== undefined && {
          permissions: JSON.stringify(sanitizePerms(parsed.data.permissions, ORG_PERM_KEYS)),
        }),
        ...(parsed.data.active !== undefined && { active: parsed.data.active }),
      },
      include: { user: { select: { id: true, email: true, name: true, prems: true } } },
    });

    await recordAudit({
      ...userOperator(auth.user),
      orgId: updated.orgId,
      scope: "orgUser",
      action: parsed.data.active === false ? "archive" : parsed.data.active === true ? "restore" : "update",
      targetType: "组织用户",
      targetId: updated.id,
      targetLabel: updated.user.name,
      detail: briefDetail({
        ...(parsed.data.permissions !== undefined && { permissions: parsed.data.permissions }),
        ...(parsed.data.active !== undefined && { active: parsed.data.active }),
      }),
    });

    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/orguser/[id]");
  }
}

/** 移除组织用户（仅 owner / superadmin） */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const orgUser = await prisma.orgUser.findUnique({
      where: { id },
      include: { user: { select: { email: true, name: true } } },
    });
    if (!orgUser) return fail("组织用户不存在", 404);
    if (!(await canManageOrg(auth.user, orgUser.orgId))) return fail("仅组织所有者可管理组织用户", 403);

    await prisma.orgUser.delete({ where: { id } });

    await recordAudit({
      ...userOperator(auth.user),
      orgId: orgUser.orgId,
      scope: "orgUser",
      action: "delete",
      targetType: "组织用户",
      targetId: orgUser.id,
      targetLabel: orgUser.user.name,
      detail: briefDetail({ email: orgUser.user.email }),
    });

    return ok(null);
  } catch (e) {
    return handleError(e, "org/manage/orguser/[id]");
  }
}
