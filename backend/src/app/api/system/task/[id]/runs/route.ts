import { prisma } from "@/lib/prisma";
import { requireAccess } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import { getPagination } from "@/lib/pagination";

/** 系统级任务执行记录列表 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAccess("system.config", "superadmin", "仅超级管理员可查看系统任务记录");
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const task = await prisma.scheduledTask.findUnique({ where: { id }, select: { id: true, orgId: true, name: true } });
    if (!task) return fail("任务不存在", 404);
    if (task.orgId) return fail("组织级任务请在组织「定时任务」中查看", 403);

    const { searchParams } = new URL(req.url);
    const archivedOnly = searchParams.get("active") === "false";
    const where = { taskId: id, ...(archivedOnly ? { active: false } : { active: true }) };
    const { page, pageSize, skip, take } = getPagination(searchParams);
    const [total, list] = await Promise.all([
      prisma.scheduledTaskRun.count({ where }),
      prisma.scheduledTaskRun.findMany({ where, orderBy: { executedAt: "desc" }, skip, take }),
    ]);
    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "system/task/[id]/runs");
  }
}
