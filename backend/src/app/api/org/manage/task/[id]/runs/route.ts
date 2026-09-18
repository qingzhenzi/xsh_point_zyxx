import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError } from "@/lib/response";

/** 任务执行记录列表（只可归档不可删除；active=false 查归档） */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const task = await prisma.scheduledTask.findUnique({ where: { id } });
    if (!task) return fail("任务不存在", 404);
    if (!task.orgId) return fail("系统级任务请在「系统设置 → 系统任务」中管理", 403);
    if (!(await canReadOrg(auth.user, task.orgId, ["org.task.manage"]))) return fail("无权查看该任务", 403);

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
    return handleError(e, "org/manage/task/[id]/runs");
  }
}
