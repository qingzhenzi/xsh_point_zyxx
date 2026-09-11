import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, fail, handleError } from "@/lib/response";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";

const updateSchema = z.object({
  weekday: z.number().int().min(0).max(6).optional(),
  timeSlotId: z.string().optional().nullable(),
  /** 传空字符串/null 表示切换到另一类型前需同时传另一个 */
  orgUserId: z.string().optional().nullable(),
  groupId: z.string().optional().nullable(),
  pointTemplateId: z.string().optional().nullable(),
  workTemplateId: z.string().optional().nullable(),
  note: z.string().max(200).optional().nullable(),
  active: z.boolean().optional(),
});

const ruleInclude = {
  orgUser: { select: { id: true, name: true, active: true } },
  group: { select: { id: true, name: true } },
  timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
  pointTemplate: { select: { id: true, name: true, point: true } },
  workTemplate: { select: { id: true, name: true } },
};

/** PATCH /org/manage/duty/rule/[id] 编辑规则（已生成实例不变，此后按新规则生成） */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const rule = await prisma.dutyRule.findUnique({ where: { id } });
    if (!rule) return fail("编排规则不存在", 404);
    if (!(await canManageOrg(auth.user, rule.orgId))) return fail("无权操作该组织", 403);

    const body = await req.json().catch(() => null);
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "参数错误");
    const { orgUserId, groupId, ...rest } = parsed.data;

    // 合并后的最终归属：请求里给了就用请求值，否则用原值
    const finalUserId = "orgUserId" in parsed.data ? orgUserId ?? null : rule.orgUserId;
    const finalGroupId = "groupId" in parsed.data ? groupId ?? null : rule.groupId;
    if (!finalUserId && !finalGroupId) return fail("请选择值日成员或组");

    if (finalUserId && !finalGroupId) {
      const u = await prisma.orgUser.findFirst({ where: { id: finalUserId, orgId: rule.orgId } });
      if (!u) return fail("值日成员不存在", 404);
      if (!u.active) return fail("值日成员已归档，请先恢复", 404);
    }
    if (finalGroupId && !finalUserId) {
      const g = await prisma.groupPreset.findFirst({ where: { id: finalGroupId, orgId: rule.orgId } });
      if (!g) return fail("组不存在", 404);
      const activeCount = await prisma.groupMember.count({ where: { groupId: finalGroupId, orgUser: { active: true } } });
      if (!activeCount) return fail("组内暂无在册成员，无法按组编排", 404);
    }
    if (rest.timeSlotId) {
      const s = await prisma.timeSlot.findFirst({ where: { id: rest.timeSlotId, orgId: rule.orgId } });
      if (!s) return fail("时段不存在", 404);
    }
    if (rest.pointTemplateId) {
      const t = await prisma.pointTemplate.findFirst({ where: { id: rest.pointTemplateId, orgId: rule.orgId } });
      if (!t) return fail("积分模板不存在", 404);
    }
    if (rest.workTemplateId) {
      const w = await prisma.workTemplate.findFirst({ where: { id: rest.workTemplateId, orgId: rule.orgId } });
      if (!w) return fail("工作模板不存在", 404);
    }

    const updated = await prisma.dutyRule.update({
      where: { id },
      data: {
        ...(finalUserId && !finalGroupId ? { orgUserId: finalUserId } : {}),
        ...(finalGroupId && !finalUserId ? { groupId: finalGroupId } : {}),
        // 类型切换时清空另一侧
        ...(finalUserId && !finalGroupId && rule.groupId ? { groupId: null } : {}),
        ...(finalGroupId && !finalUserId && rule.orgUserId ? { orgUserId: null } : {}),
        ...("weekday" in rest ? { weekday: rest.weekday } : {}),
        ...("timeSlotId" in rest ? { timeSlotId: rest.timeSlotId ?? null } : {}),
        ...("pointTemplateId" in rest ? { pointTemplateId: rest.pointTemplateId ?? null } : {}),
        ...("workTemplateId" in rest ? { workTemplateId: rest.workTemplateId ?? null } : {}),
        ...("note" in rest ? { note: rest.note ?? null } : {}),
        ...("active" in rest ? { active: rest.active } : {}),
      },
      include: ruleInclude,
    });
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/duty/rule/[id]");
  }
}

/** DELETE /org/manage/duty/rule/[id] 删除规则（已生成实例保留为历史，此后不再生成） */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const rule = await prisma.dutyRule.findUnique({ where: { id } });
    if (!rule) return fail("编排规则不存在", 404);
    if (!(await canManageOrg(auth.user, rule.orgId))) return fail("无权操作该组织", 403);

    await prisma.dutyRule.delete({ where: { id } }); // 实例 ruleId SetNull 保留
    return ok({ deleted: true });
  } catch (e) {
    return handleError(e, "org/manage/duty/rule/[id]");
  }
}
