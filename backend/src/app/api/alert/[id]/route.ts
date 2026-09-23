import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAccess, hasRole, ROLES } from "@/lib/auth";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

const updateSchema = z.object({
  content: z.string().min(1).optional(),
  active: z.boolean().optional(),
  isPopup: z.boolean().optional(),
});

/** 更新公告 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAccess("alert.manage", "admin", "无权管理系统公告");
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const alert = await prisma.alert.findUnique({ where: { id } });
    if (!alert) return fail("公告不存在", 404);

    // 组织公告需是 superadmin 或该组织 owner
    if (alert.orgId && !hasRole(auth.user.prems, ROLES.superadmin)) {
      const org = await prisma.org.findUnique({ where: { id: alert.orgId } });
      if (!org || org.ownerUserId !== auth.user.id) return fail("无权操作该公告", 403);
    }

    const body = await req.json().catch(() => null);
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const updated = await prisma.alert.update({
      where: { id },
      data: {
        ...(parsed.data.content !== undefined && { content: parsed.data.content }),
        ...(parsed.data.active !== undefined && { active: parsed.data.active }),
        ...(parsed.data.isPopup !== undefined && { isPopup: parsed.data.isPopup }),
      },
    });

    await recordAudit({
      ...userOperator(auth.user),
      orgId: updated.orgId,
      scope: "alert",
      action: "update",
      targetType: updated.orgId ? "组织公告" : "系统公告",
      targetId: updated.id,
      detail: briefDetail({ ...parsed.data }),
    });

    return ok(updated);
  } catch (e) {
    return handleError(e, "alert/[id]");
  }
}

/** 删除公告 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAccess("alert.manage", "admin", "无权管理系统公告");
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const alert = await prisma.alert.findUnique({ where: { id } });
    if (!alert) return fail("公告不存在", 404);

    if (alert.orgId && !hasRole(auth.user.prems, ROLES.superadmin)) {
      const org = await prisma.org.findUnique({ where: { id: alert.orgId } });
      if (!org || org.ownerUserId !== auth.user.id) return fail("无权操作该公告", 403);
    }

    await prisma.alert.delete({ where: { id } });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: alert.orgId,
      scope: "alert",
      action: "delete",
      targetType: alert.orgId ? "组织公告" : "系统公告",
      targetId: alert.id,
    });
    return ok(null);
  } catch (e) {
    return handleError(e, "alert/[id]");
  }
}
