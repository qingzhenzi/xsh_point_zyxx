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

/** 更新组预设 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const group = await prisma.groupPreset.findUnique({ where: { id } });
    if (!group) return fail("组不存在", 404);
    const wr = await canWriteOrg(auth.user, group.orgId, "org.group.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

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
    await recordAudit({
      ...userOperator(auth.user),
      orgId: updated.orgId,
      scope: "group",
      action: parsed.data.active === false ? "archive" : parsed.data.active === true ? "restore" : "update",
      targetType: "组",
      targetId: updated.id,
      targetLabel: updated.name,
      detail: briefDetail({ ...parsed.data, archiveReason: (body as Record<string, unknown>)?.archiveReason }),
    });
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/group/[id]");
  }
}
