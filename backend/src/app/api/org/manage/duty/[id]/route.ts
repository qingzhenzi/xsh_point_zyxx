import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, fail, handleError } from "@/lib/response";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const updateSchema = z.object({
  date: z.string().regex(DATE_RE).optional(),
  timeSlotId: z.string().nullable().optional(),
  pointTemplateId: z.string().nullable().optional(),
  workTemplateId: z.string().nullable().optional(),
  note: z.string().max(200).nullable().optional(),
});

/** GET /org/manage/duty/[id] 详情（含临时替换/换人完整记录） */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;

    const plan = await prisma.dutyPlan.findUnique({
      where: { id },
      include: {
        orgUser: { select: { id: true, name: true, active: true } },
        actualUser: { select: { id: true, name: true, active: true } },
        timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
        pointTemplate: { select: { id: true, name: true, point: true } },
        workTemplate: { select: { id: true, name: true } },
        changes: {
          orderBy: { createdAt: "desc" },
          include: {
            fromUser: { select: { id: true, name: true } },
            toUser: { select: { id: true, name: true } },
          },
        },
      },
    });
    if (!plan) return fail("值日安排不存在", 404);
    if (!(await canManageOrg(auth.user, plan.orgId))) return fail("无权访问该组织", 403);
    return ok(plan);
  } catch (e) {
    return handleError(e, "org/manage/duty/[id]");
  }
}

/** PATCH /org/manage/duty/[id] 编辑（仅待完成） */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const plan = await prisma.dutyPlan.findUnique({ where: { id } });
    if (!plan) return fail("值日安排不存在", 404);
    if (!(await canManageOrg(auth.user, plan.orgId))) return fail("无权操作该组织", 403);
    if (plan.status !== "pending") return fail("已完成的值日不可编辑", 400);

    const body = await req.json().catch(() => null);
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "参数错误");

    const d = parsed.data;
    // 引用校验
    if (d.timeSlotId) {
      const s = await prisma.timeSlot.findFirst({ where: { id: d.timeSlotId, orgId: plan.orgId } });
      if (!s) return fail("时段不存在", 404);
    }
    if (d.pointTemplateId) {
      const t = await prisma.pointTemplate.findFirst({ where: { id: d.pointTemplateId, orgId: plan.orgId } });
      if (!t) return fail("积分模板不存在", 404);
      if (!t.active) return fail("积分模板已归档", 400);
    }
    if (d.workTemplateId) {
      const w = await prisma.workTemplate.findFirst({ where: { id: d.workTemplateId, orgId: plan.orgId } });
      if (!w) return fail("工作模板不存在", 404);
    }

    const updated = await prisma.dutyPlan.update({
      where: { id },
      data: {
        ...(d.date !== undefined && { date: d.date }),
        ...(d.timeSlotId !== undefined && { timeSlotId: d.timeSlotId || null }),
        ...(d.pointTemplateId !== undefined && { pointTemplateId: d.pointTemplateId || null }),
        ...(d.workTemplateId !== undefined && { workTemplateId: d.workTemplateId || null }),
        ...(d.note !== undefined && { note: d.note }),
      },
    });
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/duty/[id]");
  }
}

/** DELETE /org/manage/duty/[id] 删除（仅待完成；已完成属历史记录不可删） */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const plan = await prisma.dutyPlan.findUnique({ where: { id } });
    if (!plan) return fail("值日安排不存在", 404);
    if (!(await canManageOrg(auth.user, plan.orgId))) return fail("无权操作该组织", 403);
    if (plan.status !== "pending" && plan.status !== "expired") return fail("已完成的值日属于历史记录，不可删除", 400);

    // 规则生成的实例软删（skipped：不再自动重生）；手动编排真删
    if (plan.ruleId) {
      await prisma.dutyPlan.update({ where: { id }, data: { status: "skipped" } });
      return ok({ deleted: true, soft: true });
    }
    await prisma.dutyPlan.delete({ where: { id } });
    return ok({ deleted: true });
  } catch (e) {
    return handleError(e, "org/manage/duty/[id]");
  }
}
