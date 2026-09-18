import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAccess } from "@/lib/auth";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { dispatchMailQueue } from "@/lib/scheduler";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

/**
 * 邮件通知队列管理（superadmin 或 system.config 权限）：
 * GET  /api/system/notify/queue?status=&kind=&page=&pageSize= → { stats, list, total }
 * POST /api/system/notify/queue  { action: "retry" | "delete" | "clearSent" | "clearDead" | "dispatch", id? }
 *   retry 单条重置为待发；delete 删除单条；clearSent/clearDead 批量清理；dispatch 立即投递一轮
 */
export async function GET(req: Request) {
  try {
    const auth = await requireAccess("system.config", "superadmin", "无权访问通知队列");
    if (!auth.ok) return fail(auth.error, auth.status);

    const url = new URL(req.url);
    const status = url.searchParams.get("status") ?? "";
    const kind = url.searchParams.get("kind") ?? "";
    const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get("pageSize")) || 20));

    const where = {
      ...(["pending", "sending", "sent", "failed", "dead"].includes(status) ? { status } : {}),
      ...(["point", "schedule", "review", "notice", "test", "generic", "backup", "report"].includes(kind) ? { kind } : {}),
    };

    const [total, list, pending, sending, sent, failed, dead] = await Promise.all([
      prisma.mailJob.count({ where }),
      prisma.mailJob.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.mailJob.count({ where: { status: "pending" } }),
      prisma.mailJob.count({ where: { status: "sending" } }),
      prisma.mailJob.count({ where: { status: "sent" } }),
      prisma.mailJob.count({ where: { status: "failed" } }),
      prisma.mailJob.count({ where: { status: "dead" } }),
    ]);
    return ok({ stats: { pending, sending, sent, failed, dead }, list, total, page, pageSize });
  } catch (e) {
    return handleError(e, "system/notify/queue");
  }
}

const actionSchema = z.object({
  action: z.enum(["retry", "delete", "clearSent", "clearDead", "dispatch"]),
  id: z.string().optional(),
});

export async function POST(req: Request) {
  try {
    const auth = await requireAccess("system.config", "superadmin", "无权操作通知队列");
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = actionSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error), 400);
    const { action, id } = parsed.data;

    if (action === "dispatch") {
      const r = await dispatchMailQueue(true);
      return ok({ dispatched: r });
    }
    if (action === "clearSent") {
      const r = await prisma.mailJob.deleteMany({ where: { status: "sent" } });
      await recordAudit({ ...userOperator(auth.user), scope: "system", action: "mail-queue", targetType: "邮件队列", targetId: "clearSent", detail: briefDetail({ deleted: r.count }) });
      return ok({ deleted: r.count });
    }
    if (action === "clearDead") {
      const r = await prisma.mailJob.deleteMany({ where: { status: "dead" } });
      await recordAudit({ ...userOperator(auth.user), scope: "system", action: "mail-queue", targetType: "邮件队列", targetId: "clearDead", detail: briefDetail({ deleted: r.count }) });
      return ok({ deleted: r.count });
    }
    if (!id) return fail("缺少 id 参数", 400);
    const job = await prisma.mailJob.findUnique({ where: { id } });
    if (!job) return fail("队列记录不存在", 404);

    if (action === "delete") {
      await prisma.mailJob.delete({ where: { id } });
      return ok({ deleted: 1 });
    }
    // retry：重置为待发（保留已尝试次数不清零，便于排查）
    if (job.status === "sending") return fail("发送中的任务不能重试", 400);
    await prisma.mailJob.update({
      where: { id },
      data: { status: "pending", nextAttemptAt: new Date(), lastError: null },
    });
    return ok({ retried: 1 });
  } catch (e) {
    return handleError(e, "system/notify/queue");
  }
}
