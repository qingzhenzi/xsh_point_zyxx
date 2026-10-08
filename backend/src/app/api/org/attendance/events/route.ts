import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { ok, fail, handleError } from "@/lib/response";
import { localDateAndMinute, getAttendanceContext, ATTENDANCE_EVENT_TYPE } from "@/lib/attendance";

/**
 * 考勤事件流（单条记录的完整动作历史：打卡/补登/审核，含附件）。
 * - 审核人/考勤管理/代打卡权限：任意记录
 * - 普通成员：仅本人记录
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    const recordId = searchParams.get("recordId");
    if (!orgId || !recordId) return fail("缺少 orgId 或 recordId", 400);

    const record = await prisma.attendanceRecord.findUnique({
      where: { id: recordId },
      select: { id: true, orgId: true, orgMemberId: true, date: true },
    });
    if (!record || record.orgId !== orgId) return fail("考勤记录不存在", 404);

    const isOwner = record.orgMemberId === (
      await prisma.orgMember.findFirst({
        where: { orgId, userId: auth.user.id, active: true },
        select: { id: true },
      })
    )?.id;

    if (!isOwner) {
      // 非本人：需考勤读权限（管理/审核/代打卡组长）
      const rd = await canReadOrg(auth.user, orgId, ["org.attendance.manage", "org.attendance.review", "member.attendance.proxy"]);
      if (!rd) return fail("无权查看该考勤记录", 403);
    }

    const events = await prisma.attendanceEvent.findMany({
      where: { recordId },
      orderBy: { createdAt: "desc" },
      include: {
        attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true } },
        pointLog: { select: { id: true, point: true, note: true } },
      },
    });

    const { tz } = await getAttendanceContext(orgId);
    const today = localDateAndMinute(new Date(), tz).date;

    return ok({ record, today, events, typeLabels: ATTENDANCE_EVENT_TYPE });
  } catch (e) {
    return handleError(e, "org/attendance/events");
  }
}
