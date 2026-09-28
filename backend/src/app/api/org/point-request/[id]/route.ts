import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

/**
 * 积分申请详情 / 撤销
 * - GET    详情（申请人本人，或需「积分审核」权限）
 * - PATCH  撤销（仅本人、受理中；已审核不可撤销）
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const row = await prisma.pointRequest.findUnique({
      where: { id },
      include: {
        pointTemplate: { select: { name: true } },
        orgMember: { select: { id: true, name: true, user: { select: { id: true, name: true } } } },
        reviewer: { select: { name: true } },
        attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true } },
        pointLog: { select: { id: true, point: true, note: true } },
      },
    });
    if (!row) return fail("申请不存在", 404);
    const mine = row.orgMember.user?.id === auth.user.id;
    if (!mine) {
      const rr = await canReadOrg(auth.user, row.orgId, ["org.point.review"]);
      if (!rr) return fail("无权查看该申请", 403);
    }
    return ok(row);
  } catch (e) {
    return handleError(e, "point-request/detail");
  }
}

const cancelSchema = z.object({});

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    // body 可空（撤销无参数；zod 仅作占位统一入口）
    await req.json().catch(() => null);
    const parsed = cancelSchema.safeParse({});
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const row = await prisma.pointRequest.findUnique({ where: { id }, include: { orgMember: { select: { name: true } } } });
    if (!row) return fail("申请不存在", 404);
    if (row.submitterUserId !== auth.user.id) return fail("只能撤销本人提交的申请", 403);
    if (row.status !== "open") return fail("仅受理中的申请可以撤销", 400);

    // 原子撤销：仅 open 状态可撤销（防审核并发竞态）
    const updated = await prisma.pointRequest.updateMany({ where: { id, status: "open" }, data: { status: "cancelled" } });
    if (updated.count === 0) return fail("申请状态已变化，无法撤销", 409);

    await recordAudit({
      ...userOperator(auth.user),
      orgId: row.orgId,
      scope: "pointRequest",
      action: "cancel",
      targetType: "积分申请",
      targetId: row.id,
      targetLabel: row.orgMember.name,
      detail: briefDetail({ point: row.point }),
    });
    return ok({ id });
  } catch (e) {
    return handleError(e, "point-request/cancel");
  }
}
