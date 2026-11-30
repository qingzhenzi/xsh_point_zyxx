import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

const updateSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().max(500).nullable().optional(),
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
    const wr = await canWriteOrg(auth.user, wt.orgId, "org.work.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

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
    await recordAudit({
      ...userOperator(auth.user),
      orgId: updated.orgId,
      scope: "work",
      action: parsed.data.active === false ? "archive" : parsed.data.active === true ? "restore" : "update",
      targetType: "工作模板",
      targetId: updated.id,
      targetLabel: updated.name,
      detail: briefDetail({ ...parsed.data, archiveReason: (body as Record<string, unknown>)?.archiveReason }),
    });
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/work/[id]");
  }
}
