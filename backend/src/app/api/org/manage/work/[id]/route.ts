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

/** 更新工作模板 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const wt = await prisma.workTemplate.findUnique({ where: { id } });
    if (!wt) return fail("工作模板不存在", 404);
    if (!(await canManageOrg(auth.user, wt.orgId))) return fail("无权操作该组织", 403);

    const body = await req.json().catch(() => null);
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const updated = await prisma.workTemplate.update({
      where: { id },
      data: {
        ...(parsed.data.name !== undefined && { name: parsed.data.name }),
        ...(parsed.data.description !== undefined && { description: parsed.data.description }),
        ...(parsed.data.active !== undefined && { active: parsed.data.active }),
      },
    });
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/work/[id]");
  }
}

/** 删除工作模板 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const wt = await prisma.workTemplate.findUnique({ where: { id } });
    if (!wt) return fail("工作模板不存在", 404);
    if (!(await canManageOrg(auth.user, wt.orgId))) return fail("无权操作该组织", 403);

    await prisma.workTemplate.delete({ where: { id } });
    return ok(null);
  } catch (e) {
    return handleError(e, "org/manage/work/[id]");
  }
}
