import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator } from "@/lib/audit";
import { computeNextRun } from "@/lib/scheduler";
import { getTaskTimezone } from "@/lib/settings";
import { taskInclude } from "@/lib/task";

const archiveSchema = z.object({
  active: z.boolean(),
  archiveReason: z.string().trim().max(100).optional(),
});

/** 归档/恢复任务（归档即停用；恢复时重算下一次触发时间，不补跑归档期间错过的触发） */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = archiveSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { active, archiveReason } = parsed.data;
    const { id } = await params;

    const task = await prisma.scheduledTask.findUnique({ where: { id } });
    if (!task) return fail("任务不存在", 404);
    if (!task.orgId) return fail("系统级任务请在「系统设置 → 系统任务」中管理", 403);
    const wr = await canWriteOrg(auth.user, task.orgId, "org.task.manage");
    const taskTz = await getTaskTimezone();
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织
    if (!active && !archiveReason) return fail("归档必须填写归档原因", 400);

    // once 任务 onceAt 已过则不再触发；恢复只重算周期任务的下次触发
    const nextRunAt =
      active && task.triggerType !== "once" ? computeNextRun(task, new Date(), taskTz) : task.nextRunAt;
    const updated = await prisma.scheduledTask.update({
      where: { id },
      data: { active, ...(active ? { archiveReason: null } : { archiveReason: archiveReason! }), nextRunAt },
      include: taskInclude,
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: updated.orgId,
      scope: "task",
      action: active ? "restore" : "archive",
      targetType: "定时任务",
      targetId: updated.id,
      targetLabel: updated.name,
      detail: { archiveReason: active ? null : archiveReason ?? null },
    });
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/task/[id]/archive");
  }
}
