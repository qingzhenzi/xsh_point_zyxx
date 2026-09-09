import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";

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
    if (!(await canManageOrg(auth.user, slot.orgId))) return fail("无权操作该组织", 403);

    const body = await req.json().catch(() => null);
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const data = parsed.data;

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
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/timeslot/[id]");
  }
}

/** 删除时段（流水上的关联置空，不影响历史流水） */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const slot = await prisma.timeSlot.findUnique({ where: { id } });
    if (!slot) return fail("时段不存在", 404);
    if (!(await canManageOrg(auth.user, slot.orgId))) return fail("无权操作该组织", 403);

    await prisma.timeSlot.delete({ where: { id } });
    return ok(null);
  } catch (e) {
    return handleError(e, "org/manage/timeslot/[id]");
  }
}
