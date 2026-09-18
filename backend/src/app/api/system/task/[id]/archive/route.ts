import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAccess } from "@/lib/auth";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

const archiveSchema = z.object({
  active: z.boolean(),
  archiveReason: z.string().trim().max(100).nullish(),
});

/** 归档/恢复系统级任务 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAccess("system.config", "superadmin", "仅超级管理员可管理系统任务");
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = archiveSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { active, archiveReason } = parsed.data;
    const { id } = await params;

    const task = await prisma.scheduledTask.findUnique({ where: { id } });
    if (!task) return fail("任务不存在", 404);
    if (task.orgId) return fail("组织级任务请在组织「定时任务」中管理", 403);
    if (!active && !archiveReason) return fail("归档必须填写归档原因", 400);

    const updated = await prisma.scheduledTask.update({
      where: { id },
      data: { active, archiveReason: active ? null : archiveReason ?? null },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: null,
      scope: "task",
      action: active ? "restore" : "archive",
      targetType: "系统任务",
      targetId: updated.id,
      targetLabel: updated.name,
      detail: briefDetail({ archiveReason: active ? null : archiveReason }),
    });
    return ok(updated);
  } catch (e) {
    return handleError(e, "system/task/[id]/archive");
  }
}
