import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

const updateSchema = z.object({
  name: z.string().min(1).optional(),
  startTime: z.string().nullish(),
  endTime: z.string().nullish(),
  sort: z.number().int().optional(),
  active: z.boolean().optional(),
});

/** 更新时段 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const slot = await prisma.timeSlot.findUnique({ where: { id } });
    if (!slot) return fail("时段不存在", 404);
    const wr = await canWriteOrg(auth.user, slot.orgId, "org.timeslot.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

    const body = await req.json().catch(() => null);
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const data = parsed.data;

    // 同名查重（改名或恢复启用时，同组织启用中不可重名；排除自身）
    const nextName = data.name?.trim() ?? slot.name;
    const nextActive = data.active ?? slot.active;
    if (nextActive) {
      const dup = await prisma.timeSlot.findFirst({
        where: { orgId: slot.orgId, name: nextName, active: true, id: { not: slot.id } },
      });
      if (dup) return fail("时段名称已存在", 400);
    }

    const startTime = data.startTime !== undefined ? data.startTime : slot.startTime;
    const endTime = data.endTime !== undefined ? data.endTime : slot.endTime;
    if ((startTime && !/^\d{1,2}:\d{2}$/.test(startTime)) || (endTime && !/^\d{1,2}:\d{2}$/.test(endTime))) {
      return fail("时间格式应为 HH:MM", 400);
    }
    if (startTime && endTime && startTime >= endTime) {
      return fail("开始时间需早于结束时间", 400);
    }

    const updated = await prisma.timeSlot.update({
      where: { id },
      data: {
        ...(data.name !== undefined && { name: data.name }),
        ...(data.startTime !== undefined && { startTime: data.startTime || null }),
        ...(data.endTime !== undefined && { endTime: data.endTime || null }),
        ...(data.sort !== undefined && { sort: data.sort }),
        ...(data.active !== undefined && { active: data.active }),
      },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: updated.orgId,
      scope: "timeSlot",
      action: data.active === false ? "archive" : data.active === true ? "restore" : "update",
      targetType: "时段",
      targetId: updated.id,
      targetLabel: updated.name,
      detail: briefDetail({ ...data, archiveReason: (body as Record<string, unknown>)?.archiveReason }),
    });
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/timeslot/[id]");
  }
}
