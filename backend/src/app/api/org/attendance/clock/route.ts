import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { clockInOrg } from "@/lib/attendance";
import { memberPermsAllow } from "@/lib/permissions";

const clockSchema = z.object({
  orgId: z.string().min(1),
  /** 打卡对象成员（缺省 = 本人；为他人打卡需 member.attendance.proxy） */
  orgMemberId: z.string().optional(),
  /** in 上班 / out 下班 */
  action: z.enum(["in", "out"]),
  /** 归属日期 yyyy-MM-dd（缺省 = 今天；过去日期仅限代打卡补登，受配置 retroDays 限制） */
  date: z.string().optional(),
  /** 备注（代打卡原因等） */
  note: z.string().max(200).optional().nullable(),
});

/** 上班打卡：本人打卡，或持「上班代打卡」权限的成员为他人打卡 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = clockSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgId, action, date, note } = parsed.data;

    // 操作人必须在该组织有启用中的成员档案（本人打卡资格）
    const self = await prisma.orgMember.findFirst({
      where: { orgId, userId: auth.user.id, active: true },
      select: { id: true, name: true, permissions: true },
    });
    if (!self) return fail("未找到你在该组织的成员档案", 404);

    const targetId = parsed.data.orgMemberId || self.id;
    const isProxy = targetId !== self.id;

    // 代打卡校验：持成员级权限 member.attendance.proxy；操作人档案即授权凭证
    if (isProxy && !memberPermsAllow(self.permissions, "member.attendance.proxy")) {
      return fail("无上班代打卡权限", 403);
    }

    const record = await clockInOrg({
      orgId,
      orgMemberId: targetId,
      byMemberId: self.id,
      action,
      date,
      note: isProxy ? note || null : null, // 本人打卡无需备注
    });

    const target = isProxy
      ? await prisma.orgMember.findUnique({ where: { id: targetId }, select: { name: true } })
      : null;

    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "attendance",
      action: "create",
      targetType: "考勤记录",
      targetId: record.id,
      targetLabel: target ? `${target.name} ${date ?? ""}` : record.date,
      detail: briefDetail({
        action,
        proxy: isProxy,
        operatorMemberId: self.id,
        ...(note && { note }),
      }),
    });

    return ok({ ...record, proxy: isProxy, targetName: target?.name ?? null });
  } catch (e) {
    return handleError(e, "org/attendance/clock");
  }
}
