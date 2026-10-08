import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { ok, fail, handleError } from "@/lib/response";
import { listAttendanceRecords, localDateAndMinute, getAttendanceContext } from "@/lib/attendance";

/**
 * 全员考勤记录（考勤管理权限）：
 * - date=yyyy-MM-dd 查某日全员；或 start/end 区间 + 可选 orgMemberIds
 * - 返回记录 + 打卡对象/操作人姓名（代打卡留痕）
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少 orgId", 400);

    // 考勤管理权限，或持成员级「上班代打卡」权限的组长（需查看谁未打卡以代打）
    const rd = await canReadOrg(auth.user, orgId, ["org.attendance.manage", "member.attendance.proxy"]);
    if (!rd) return fail("无权查看全员考勤", 403);

    const date = searchParams.get("date"); // 某日全员
    let start = searchParams.get("start") || "";
    let end = searchParams.get("end") || "";
    if (date) {
      start = date;
      end = date;
    }
    if (!start || !end) {
      const { tz } = await getAttendanceContext(orgId);
      const today = localDateAndMinute(new Date(), tz).date;
      start = start || today;
      end = end || today;
    }

    const orgMemberIds = searchParams.get("orgMemberIds")?.split(",").filter(Boolean);

    const { setting, records } = await listAttendanceRecords({ orgId, start, end, orgMemberIds });

    // 活跃成员名单（代打卡选择器/空缺对照）
    const members = await prisma.orgMember.findMany({
      where: { orgId, active: true },
      select: { id: true, name: true, userId: true, description: true },
      orderBy: { name: "asc" },
    });

    return ok({ setting, start, end, records, members });
  } catch (e) {
    return handleError(e, "org/attendance/records");
  }
}
