import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";

const updateSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().nullable().optional(),
  active: z.boolean().optional(),
});

/** 更新组预设 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const group = await prisma.groupPreset.findUnique({ where: { id } });
    if (!group) return fail("组不存在", 404);
    if (!(await canManageOrg(auth.user, group.orgId))) return fail("无权操作该组织", 403);

    const body = await req.json().catch(() => null);
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const updated = await prisma.groupPreset.update({
      where: { id },
      data: {
        ...(parsed.data.name !== undefined && { name: parsed.data.name }),
        ...(parsed.data.description !== undefined && { description: parsed.data.description }),
        ...(parsed.data.active !== undefined && { active: parsed.data.active }),
      },
    });
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/group/[id]");
  }
}

/** 删除组预设 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const group = await prisma.groupPreset.findUnique({ where: { id } });
    if (!group) return fail("组不存在", 404);
    if (!(await canManageOrg(auth.user, group.orgId))) return fail("无权操作该组织", 403);

    await prisma.groupPreset.delete({ where: { id } });
    return ok(null);
  } catch (e) {
    return handleError(e, "org/manage/group/[id]");
  }
}
