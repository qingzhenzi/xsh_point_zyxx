import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError, zodMessage , safeErrMsg } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { clockAttendance, getAttendanceContext, FIXED_SLOT_KEY, localDateAndMinute } from "@/lib/attendance";
import { attendanceCodeExempt, verifyAttendanceCode, consumeAttendanceCode, canProxyAttendance } from "@/lib/attendance-verify";
import { canWriteOrg } from "@/lib/org";
import { notifyAttendanceClock, notifyProxyClock } from "@/lib/notify";

const batchSchema = z.object({
  orgId: z.string().min(1),
  /** 打卡对象成员 id 列表（1~50 人） */
  memberIds: z.array(z.string().min(1)).min(1, "至少选择一名成员").max(50, "单次最多为 50 名成员打卡"),
  /** in 上班 / out 下班 */
  action: z.enum(["in", "out"]),
  /** 归属日期 yyyy-MM-dd（缺省 = 今天；过去日期为补登，受配置 retroDays 限制） */
  date: z.string().optional(),
  /** 时段 id（时段模式必填；固定模式不传） */
  timeSlotId: z.string().optional(),
  /** 打卡原因（配置 requireNote 时必填，应用于所有成员） */
  note: z.string().max(500).optional().nullable(),
  /** 邮件验证码（6 位；超管/owner/持考勤或代打权限者豁免） */
  code: z.string().trim().length(6, "验证码为 6 位数字").optional(),
});

/**
 * 批量代打卡（组长/管理员为多名成员统一上/下班打卡，含补登）：
 * - 操作人需在该组织有启用中成员档案，且持成员级「上班代打卡」权限（member.attendance.proxy）
 * - 逐成员独立落库（单人不成功不影响其他人），每人各写一条事件流留痕
 * - 返回逐人结果明细（成功/失败原因），供前端汇总提示
 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = batchSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgId, memberIds, action, date, timeSlotId, note } = parsed.data;

    // 操作人必须在该组织有启用中的成员档案，且持代打卡权限
    const self = await prisma.orgMember.findFirst({
      where: { orgId, userId: auth.user.id, active: true },
      select: { id: true, name: true, permissions: true },
    });
    if (!self) return fail("未找到你在该组织的成员档案", 404);
    if (!(await canProxyAttendance(auth.user, orgId, self.permissions))) {
      return fail("无上班代打卡权限", 403);
    }

    // 批量代打卡邮件验证：整批验证一次（超管/owner/持考勤或代打权限者豁免；能进此处的操作人通常已豁免）
    const codeExempt = await attendanceCodeExempt(auth.user, orgId);
    if (!codeExempt) {
      if (!parsed.data.code) return fail("请输入邮件验证码完成打卡", 400, { needCode: true });
      await verifyAttendanceCode(auth.user, parsed.data.code);
    }

    const { setting } = await getAttendanceContext(orgId);
    if (!setting || !setting.enabled) return fail("该组织未启用上班打卡", 400);
    const mgrOk = (await canWriteOrg(auth.user, orgId, "org.attendance.manage")).ok;
    const noteTrim = note?.trim() || "";
    if (setting.requireNote && !noteTrim) return fail("请填写打卡原因", 400);

    // 目标成员必须全部属于本组织且启用中
    const members = await prisma.orgMember.findMany({
      where: { orgId, id: { in: memberIds }, active: true },
      select: { id: true, name: true, userId: true },
    });
    const memberMap = new Map(members.map((m) => [m.id, m]));
    const invalidIds = memberIds.filter((id) => !memberMap.has(id));

    const { tz } = await getAttendanceContext(orgId);
    const todayStr = localDateAndMinute(new Date(), tz).date;
    const slotName = timeSlotId && setting.useTimeSlots
      ? (await prisma.timeSlot.findFirst({ where: { id: timeSlotId, orgId }, select: { name: true } }))?.name ?? null
      : null;

    const results: { memberId: string; name: string; ok: boolean; status?: string; error?: string; round?: number }[] = [];
    let eventId0: string | null = null;
    for (const id of [...new Set(memberIds)]) {
      const m = memberMap.get(id);
      const name = m?.name;
      if (!m || !name) {
        results.push({ memberId: id, name: name ?? "未知成员", ok: false, error: "成员不存在或已归档" });
        continue;
      }
      try {
        const { record, eventId, round } = await clockAttendance({
          orgId,
          manageOverride: mgrOk,
          orgMemberId: id,
          byMemberId: self.id,
          byUserId: auth.user.id,
          byName: auth.user.name,
          proxy: true,
          action,
          date,
          timeSlotId: setting.useTimeSlots ? timeSlotId : undefined,
          note: noteTrim || null,
        });
        eventId0 = eventId;
        results.push({ memberId: id, name, ok: true, status: record.status, round });
        // 逐人通知审核人 + 被代打提醒目标成员（队列异步，失败不阻断批量）
        notifyAttendanceClock(orgId, {
          memberName: name,
          action,
          date: record.date,
          slotName,
          proxy: true,
          operatorName: auth.user.name,
          retro: record.date < todayStr,
        }).catch(() => {});
        notifyProxyClock(m.userId, {
          orgId,
          memberName: name,
          action,
          date: record.date,
          slotName,
          operatorName: auth.user.name,
          retro: record.date < todayStr,
        }).catch(() => {});
      } catch (err) {
        results.push({ memberId: id, name, ok: false, error: safeErrMsg(err, "打卡失败，请稍后重试") });
      }
    }

    const created = results.filter((r) => r.ok).length;
    // 至少一人打卡成功才消费验证码（全失败时不消费，重提无需重新发码）
    if (!codeExempt && created > 0) await consumeAttendanceCode(auth.user.id);
    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "attendance",
      action: "create",
      targetType: "考勤记录",
      targetId: eventId0 ?? "batch",
      targetLabel: `批量代打卡 ${created} 人 ${record0Date(date, tz)}`,
      detail: briefDetail({
        action,
        batch: true,
        verified: !codeExempt,
        count: created,
        failed: results.length - created,
        ...(invalidIds.length && { invalidIds }),
        slot: setting.useTimeSlots ? timeSlotId : undefined,
        ...(noteTrim && { note: noteTrim }),
      }),
    });

    return ok({ created, total: results.length, results });
  } catch (e) {
    return handleError(e, "org/attendance/clock/batch");
  }
}

function record0Date(date: string | undefined, tz: string): string {
  return date || localDateAndMinute(new Date(), tz).date;
}
