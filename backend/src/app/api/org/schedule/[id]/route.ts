import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import { getMyOrgMember } from "../route";

/** 我的日程详情：本人，或被授权代打卡（schedule_proxy_submitter 含我的成员身份）；归档日程不可见 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;

    const schedule = await prisma.schedule.findUnique({ where: { id } });
    if (!schedule) return fail("日程不存在", 404);
    const mine = await getMyOrgMember(schedule.orgId, auth.user.id);
    const isSelf = !!mine && schedule.orgMemberId === mine.id;
    // 代打卡人：日程内单独授权（无需管理权限）
    // 代打卡授权仅对启用中的成员身份生效（归档后不可看/不可代，恢复后重新生效）
    const authorized = !!mine?.active && !isSelf && !!(await prisma.scheduleProxySubmitter.findFirst({ where: { scheduleId: id, orgMemberId: mine.id } }));
    if (!mine || (!isSelf && !authorized)) return fail("无权查看该日程", 403);
    if (!schedule.active) return fail("该日程已归档", 404);

    const full = await prisma.schedule.findUnique({
      where: { id },
      include: {
        // 代提交弹层/toast 需要目标成员名（isProxyMode 时显示“代提交 · 张三”）
        orgMember: { select: { name: true } },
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
            scheduleSlot: { include: { timeSlot: { select: { id: true, name: true } } } },
            events: {
              where: { active: true },
              orderBy: { createdAt: "asc" },
              include: { attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true, createdAt: true } }, scheduleSlot: { include: { timeSlot: { select: { id: true, name: true } } } } },
            },
          },
        },
      },
    });
    // canSelf/canProxy：前端据此区分“提交申请”与“代提交”入口
    return ok({ ...full, canSelf: isSelf, canProxy: authorized });
  } catch (e) {
    return handleError(e, "org/schedule/[id]");
  }
}
