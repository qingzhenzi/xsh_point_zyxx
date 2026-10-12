import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import {
  getAttendanceContext,
  getAttendanceSlots,
  listAttendanceRecords,
  parseWorkdays,
  localDateAndMinute,
  addDaysStr,
} from "@/lib/attendance";
import { attendanceVerifyInfo, canProxyAttendance } from "@/lib/attendance-verify";
import { canWriteOrg } from "@/lib/org";

/**
 * 我的考勤：今日状态 + 指定月份记录（默认当月）。
 * 返回配置（成员端渲染打卡按钮/时间/时段）、今日记录（时段模式为每时段一条）、月记录（含动态缺卡：过往工作日无记录）。
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少 orgId", 400);
    const month = searchParams.get("month"); // yyyy-MM，缺省当月（组织时区）

    const self = await prisma.orgMember.findFirst({
      where: { orgId, userId: auth.user.id, active: true },
      select: { id: true, name: true, permissions: true },
    });
    // 无成员档案：持考勤审核/代打卡/管理权限者仍可使用打卡页的代打卡与审核（member=null，前端隐藏个人打卡区）
    if (!self) {
      const privileged =
        (await canWriteOrg(auth.user, orgId, "org.attendance.review")).ok ||
        (await canWriteOrg(auth.user, orgId, "org.attendance.manage")).ok ||
        (await canProxyAttendance(auth.user, orgId));
      if (!privileged) return fail("未找到你在该组织的成员档案", 404);
    }

    const { setting, tz } = await getAttendanceContext(orgId);
    const nowLocal = localDateAndMinute(new Date(), tz);
    const today = nowLocal.date;
    const ym = month && /^\d{4}-\d{2}$/.test(month) ? month : today.slice(0, 7);
    const start = `${ym}-01`;
    const end = ym === today.slice(0, 7) ? today : lastDayOfMonth(ym);

    const { records, slots } = await listAttendanceRecords({
      orgId,
      start,
      end,
      orgMemberIds: self ? [self.id] : [],
    });

    const todayRecords = records.filter((r) => r.date === today);

    // 动态缺卡：固定班次模式下，范围 end 在今天之前的工作日里没有记录 → 标记 absent（不落库）
    const workdays = setting ? parseWorkdays(setting.workdays) : null;
    const withAbsent =
      workdays && setting?.enabled && !setting.useTimeSlots ? markAbsent(records, start, end, today, workdays) : records;

    const verify = await attendanceVerifyInfo(auth.user, orgId);

    return ok({
      setting: setting ?? null,
      today,
      month: ym,
      member: self ? { id: self.id, name: self.name, canProxy: false } : null,
      todayRecords,
      records: withAbsent,
      slots,
      /** 打卡邮件验证：required=当前用户打卡需验证码（超管/owner/持考勤权限者豁免）；cooldownSec=发送冷却 */
      verify,
    });
  } catch (e) {
    return handleError(e, "org/attendance/me");
  }
}

/** yyyy-MM 当月最后一天（不考虑闰秒；2 月按日历） */
function lastDayOfMonth(ym: string): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${ym}-${String(d).padStart(2, "0")}`;
}

/** 为范围内无记录的工作日补 absent 占位（用于渲染灰点；仅固定班次模式） */
function markAbsent<T extends { date: string }>(
  records: T[],
  start: string,
  end: string,
  today: string,
  workdays: Set<number>
): (T | { date: string; absent: true })[] {
  const dates = new Set(records.map((r) => r.date));
  const out: (T | { date: string; absent: true })[] = [];
  let cur = start;
  while (cur <= end && cur <= today) {
    const wd = new Date(cur + "T00:00:00Z").getUTCDay();
    if (workdays.has(wd) && !dates.has(cur)) out.push({ date: cur, absent: true });
    cur = addDaysStr(cur, 1);
  }
  // absent 占位插入后按日期倒序与真实记录合并
  return [...records, ...out].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}
