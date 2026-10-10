import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { ok, fail, handleError } from "@/lib/response";
import { listAttendanceRecords, localDateAndMinute, getAttendanceContext } from "@/lib/attendance";

/**
 * 全员考勤记录（考勤管理/审核权限，或持成员级「上班代打卡」权限的组长）：
 * - date=yyyy-MM-dd 查某日全员；或 start/end 区间 + 可选 orgMemberIds
 * - reviewStatus=pending|done|questioned 过滤（审核工作台用）
 * - 返回记录（含审核状态与打卡操作人）+ 成员名单 + 时段模式时段 + 积分模板（审核发分选择器）
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少 orgId", 400);

    // 考勤管理/审核权限，或持成员级「上班代打卡」权限的组长（需查看谁未打卡以代打）
    const rd = await canReadOrg(auth.user, orgId, [
      "org.attendance.manage",
      "org.attendance.review",
      "member.attendance.proxy",
    ]);
    if (!rd) return fail("无权查看全员考勤", 403);

    const date = searchParams.get("date"); // 某日全员
    let start = searchParams.get("start") || "";
    let end = searchParams.get("end") || "";
    if (date) {
      start = date;
      end = date;
    }
    const av = searchParams.get("archived");
    /** 仅看已归档记录：兼容 "1"/"true"（axios 把 boolean true 序列化为 "true"） */
    const archived = av === "1" || av === "true";
    if (!start || !end) {
      // 归档模式下不限制日期（归档数据中心全量查看）；活跃模式缺省今天
      if (archived) {
        start = start || "0000-01-01";
        end = end || "9999-12-31";
      } else {
        const { tz } = await getAttendanceContext(orgId);
        const today = localDateAndMinute(new Date(), tz).date;
        start = start || today;
        end = end || today;
      }
    }

    const orgMemberIds = searchParams.get("orgMemberIds")?.split(",").filter(Boolean);
    const reviewStatus = searchParams.get("reviewStatus") || undefined;

    const { setting, records, slots } = await listAttendanceRecords({ orgId, start, end, orgMemberIds, reviewStatus, archived });

    // 活跃成员名单（代打卡选择器/空缺对照）
    const members = await prisma.orgMember.findMany({
      where: { orgId, active: true },
      select: { id: true, name: true, userId: true, description: true },
      orderBy: { name: "asc" },
    });

    // 积分模板（审核发分选择器；仅启用中）
    const pointTemplates = await prisma.pointTemplate.findMany({
      where: { orgId, active: true },
      select: { id: true, name: true, point: true, minPoint: true, maxPoint: true },
      orderBy: { name: "asc" },
    });

    // 每条记录的最新打卡备注（全员卡片展示；备注存在事件流里，这里一次查询汇总）
    const recIds = records.map((r) => r.id).filter(Boolean);
    const noteMap: Record<string, { in?: string; out?: string }> = {};
    if (recIds.length) {
      const evNotes = await prisma.attendanceEvent.findMany({
        where: { orgId, recordId: { in: recIds }, type: { in: ["clock_in", "clock_out"] } },
        orderBy: { createdAt: "desc" },
        select: { recordId: true, type: true, content: true },
      });
      for (const ev of evNotes) {
        if (!ev.recordId || !ev.content?.trim()) continue;
        const slot = (noteMap[ev.recordId] ??= {});
        const key = ev.type === "clock_in" ? "in" : "out";
        if (!slot[key]) slot[key] = ev.content.trim();
      }
    }

    return ok({ setting, start, end, records, members, slots, pointTemplates, notes: noteMap });
  } catch (e) {
    return handleError(e, "org/attendance/records");
  }
}
