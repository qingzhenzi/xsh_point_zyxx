import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, fail, handleError } from "@/lib/response";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";

const swapSchema = z.object({
  toUserId: z.string().min(1),
  reason: z.string().max(200).optional().nullable(),
});

/**
 * POST /org/manage/duty/[id]/swap 临时替换执行人（非永久）：
 * - 原值日人（orgUserId）永久保留，仅改 actualUserId（当天实际顶班人）
 * - 每次替换写入 DutyChange 留痕（from → to + 原因），换回原人同样留痕
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const plan = await prisma.dutyPlan.findUnique({ where: { id } });
    if (!plan) return fail("值日安排不存在", 404);
    if (!(await canManageOrg(auth.user, plan.orgId))) return fail("无权操作该组织", 403);
    if (plan.status !== "pending") return fail("已完成的值日不可替换", 400);

    const body = await req.json().catch(() => null);
    const parsed = swapSchema.safeParse(body);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "参数错误");
    const { toUserId, reason } = parsed.data;

    if (toUserId === plan.actualUserId) return fail("新执行人与当前执行人相同", 400);
    const target = await prisma.orgUser.findFirst({ where: { id: toUserId, orgId: plan.orgId } });
    if (!target) return fail("替换成员不存在", 404);
    if (!target.active) return fail("替换成员已归档", 400);

    const updated = await prisma.$transaction(async (tx) => {
      await tx.dutyPlan.update({ where: { id }, data: { actualUserId: toUserId } });
      await tx.dutyChange.create({
        data: { planId: id, fromUserId: plan.actualUserId, toUserId, ...(reason ? { reason } : {}) },
      });
      return tx.dutyPlan.findUnique({
        where: { id },
        include: {
          orgUser: { select: { id: true, name: true, active: true } },
          actualUser: { select: { id: true, name: true, active: true } },
          timeSlot: { select: { id: true, name: true } },
          pointTemplate: { select: { id: true, name: true, point: true } },
          workTemplate: { select: { id: true, name: true } },
          _count: { select: { changes: true } },
        },
      });
    });
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/duty/[id]/swap");
  }
}
