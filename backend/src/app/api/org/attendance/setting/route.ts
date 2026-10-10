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
  /** 打卡模式：false 固定班次 / true 按时间段逐段打卡 */
  useTimeSlots: z.boolean().optional(),
  /** 固定班次：打卡日 CSV "0-6"（0=周日），如 "1,2,3,4,5" */
  workdays: z.string().optional(),
  /** 固定班次：上班时间 HH:MM */
  workStart: z.string().optional(),
  /** 固定班次：下班时间 HH:MM */
  workEnd: z.string().optional(),
  lateAfterMin: z.number().int().optional(),
  earlyLeaveMin: z.number().int().optional(),
  /** 允许代打卡补登的过去天数 */
  retroDays: z.number().int().optional(),
  /** 时段模式：限定可打卡的时段 id（空数组 = 全部启用中时段） */
  slotIds: z.array(z.string()).max(50).optional(),
  /** 打卡是否必须填写原因 */
  requireNote: z.boolean().optional(),
  /** 默认下班积分模板：下班审核「完成」时按此发放；null/空 = 清除（审核时手动选择） */
  outTemplateId: z.string().max(50).nullable().optional(),
  outQuestionedTemplateId: z.string().max(50).nullable().optional(),
});

/** 组织考勤配置（登录即可读：成员端需知道是否启用/模式/班次以渲染打卡页） */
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

    const { orgId, slotIds, outTemplateId, outQuestionedTemplateId, ...rest } = parsed.data;
    const wr = await canWriteOrg(auth.user, orgId, "org.attendance.manage");
    if (!wr.ok) return fail(wr.error, wr.status);

    const invalid = validateSettingInput(rest);
    if (invalid) return fail(invalid, 400);

    // 默认下班/未完成积分模板：空值 = 清除；非空须为本组织启用中的积分模板
    let outTpl: string | null | undefined;
    let outQTpl: string | null | undefined;
    for (const [raw, slot] of [
      [outTemplateId, "outTpl"],
      [outQuestionedTemplateId, "outQTpl"],
    ] as const) {
      if (raw === undefined) continue;
      const v = (raw || "").trim();
      if (!v) {
        if (slot === "outTpl") outTpl = null;
        else outQTpl = null;
      } else {
        const tpl = await prisma.pointTemplate.findFirst({ where: { id: v, orgId, active: true }, select: { id: true } });
        if (!tpl) return fail(slot === "outTpl" ? "默认下班积分模板无效" : "默认未完成积分模板无效", 400);
        if (slot === "outTpl") outTpl = v;
        else outQTpl = v;
      }
    }

    // 时段白名单校验：必须都是本组织的时段
    let slotIdsJson: string | null | undefined;
    if (slotIds != null) {
      const uniq = [...new Set(slotIds)];
      if (uniq.length) {
        const found = await prisma.timeSlot.count({ where: { orgId, id: { in: uniq } } });
        if (found !== uniq.length) return fail("打卡时段配置包含无效时段", 400);
      }
      slotIdsJson = JSON.stringify(uniq);
    }

    const setting = await prisma.attendanceSetting.upsert({
      where: { orgId },
      create: { orgId, ...rest, ...(slotIdsJson !== undefined && { slotIds: slotIdsJson }), ...(outTpl !== undefined && { outTemplateId: outTpl }), ...(outQTpl !== undefined && { outQuestionedTemplateId: outQTpl }) },
      update: { ...rest, ...(slotIdsJson !== undefined && { slotIds: slotIdsJson }), ...(outTpl !== undefined && { outTemplateId: outTpl }), ...(outQTpl !== undefined && { outQuestionedTemplateId: outQTpl }) },
    });

    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "attendance",
      action: "setting",
      targetType: "考勤配置",
      targetId: setting.id,
      targetLabel: "组织考勤配置",
      detail: briefDetail(rest),
    });

    return ok(setting);
  } catch (e) {
    return handleError(e, "org/attendance/setting");
  }
}
