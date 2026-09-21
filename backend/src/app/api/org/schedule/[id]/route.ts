import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import { getMyOrgMember } from "../route";

/** 我的日程详情（仅本人；归档日程不可见） */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;

    const schedule = await prisma.schedule.findUnique({ where: { id } });
    if (!schedule) return fail("日程不存在", 404);
    const mine = await getMyOrgMember(schedule.orgId, auth.user.id);
    if (!mine || schedule.orgMemberId !== mine.id) return fail("无权查看该日程", 403);
    if (!schedule.active) return fail("该日程已归档", 404);

    const full = await prisma.schedule.findUnique({
      where: { id },
      include: {
        slots: { orderBy: { createdAt: "asc" }, include: { timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } } } },
        timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
        workTemplate: { select: { id: true, name: true } },
        pointTemplate: { select: { id: true, name: true, point: true } },
        failPointTemplate: { select: { id: true, name: true, point: true } },
        events: { orderBy: { createdAt: "asc" }, include: { scheduleSlot: { include: { timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } } } } } },
        changeRequests: {
          where: { active: true },
          orderBy: { createdAt: "desc" },
          include: {
            events: {
              where: { active: true },
              orderBy: { createdAt: "asc" },
              include: { attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true, createdAt: true } }, scheduleSlot: { include: { timeSlot: { select: { id: true, name: true } } } } },
            },
          },
        },
      },
    });
    return ok(full);
  } catch (e) {
    return handleError(e, "org/schedule/[id]");
  }
}
