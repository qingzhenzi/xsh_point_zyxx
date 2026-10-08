import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { getAttendanceSetting, validateSettingInput } from "@/lib/attendance";

const putSchema = z.object({
  orgId: z.string().min(1),
  enabled: z.boolean().optional(),
  /** 打卡日 CSV "0-6"（0=周日），如 "1,2,3,4,5" */
  workdays: z.string().optional(),
  /** 上班时间 HH:MM */
  workStart: z.string().optional(),
  /** 下班时间 HH:MM */
  workEnd: z.string().optional(),
  lateAfterMin: z.number().int().optional(),
  earlyLeaveMin: z.number().int().optional(),
  /** 允许代打卡补登的过去天数 */
  retroDays: z.number().int().optional(),
});

/** 组织考勤配置（登录即可读：成员端需知道是否启用/上下班时间以渲染打卡页） */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const orgId = new URL(req.url).searchParams.get("orgId");
    if (!orgId) return fail("缺少 orgId", 400);

    // 需与组织存在关联（成员/组织用户/owner/superadmin）
    const linked = await prisma.org.findFirst({
      where: {
        id: orgId,
        OR: [
          { ownerUserId: auth.user.id },
          { orgMembers: { some: { userId: auth.user.id } } },
          { orgUsers: { some: { userId: auth.user.id, active: true } } },
        ],
      },
      select: { id: true },
    });
    if (!linked) return fail("无权查看该组织", 403);

    const setting = await getAttendanceSetting(orgId);
    return ok(setting);
  } catch (e) {
    return handleError(e, "org/attendance/setting");
  }
}

/** 保存组织考勤配置（考勤管理权限） */
export async function PUT(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = putSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgId, ...rest } = parsed.data;
    const wr = await canWriteOrg(auth.user, orgId, "org.attendance.manage");
    if (!wr.ok) return fail(wr.error, wr.status);

    const invalid = validateSettingInput(rest);
    if (invalid) return fail(invalid, 400);

    const setting = await prisma.attendanceSetting.upsert({
      where: { orgId },
      create: { orgId, ...rest },
      update: rest,
    });

    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "attendance",
      action: "update",
      targetType: "考勤配置",
      targetId: setting.id,
      targetLabel: "考勤配置",
      detail: briefDetail(rest),
    });

    return ok(setting);
  } catch (e) {
    return handleError(e, "org/attendance/setting");
  }
}
