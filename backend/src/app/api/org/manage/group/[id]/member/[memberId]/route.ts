import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

const updateSchema = z
  .object({
    /** 目标组 id：与当前组不同即视为迁移（从原组移除并加入新组） */
    groupId: z.string().min(1).optional(),
    /** 组内工作模板 id */
    workTemplateId: z.string().min(1).optional(),
  })
  .refine((d) => d.groupId || d.workTemplateId, { message: "至少提供 groupId 或 workTemplateId 之一" });

/** 更新组成员（可改组内工作；groupId 变化即为迁移到另一组） */
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string; memberId: string }> }
) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { memberId } = await params;
    const member = await prisma.groupMember.findUnique({ where: { id: memberId } });
    if (!member) return fail("组成员记录不存在", 404);
    const wr = await canWriteOrg(auth.user, member.orgId, "org.group.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

    const body = await req.json().catch(() => null);
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { groupId: targetGroupId, workTemplateId: newWorkId } = parsed.data;
    const targetGroupIdFinal = targetGroupId ?? member.groupId;
    const targetWorkIdFinal = newWorkId ?? member.workTemplateId;

    // 目标组与工作模板都必须属于同一组织
    if (targetGroupId && targetGroupId !== member.groupId) {
      const g = await prisma.groupPreset.findFirst({
        where: { id: targetGroupId, orgId: member.orgId },
      });
      if (!g) return fail("目标组不存在或不属于该组织", 404);
    }
    if (newWorkId && newWorkId !== member.workTemplateId) {
      const wt = await prisma.workTemplate.findFirst({
        where: { id: newWorkId, orgId: member.orgId },
      });
      if (!wt) return fail("工作模板不存在", 404);
    }

    // 无变化：幂等返回
    if (targetGroupIdFinal === member.groupId && targetWorkIdFinal === member.workTemplateId) {
      return ok(await findMemberDetail(memberId));
    }

    // 唯一键冲突（排除自身）
    const dup = await prisma.groupMember.findFirst({
      where: {
        orgMemberId: member.orgMemberId,
        groupId: targetGroupIdFinal,
        workTemplateId: targetWorkIdFinal,
        id: { not: memberId },
      },
    });
    if (dup) return fail("该成员在目标组已有相同工作模板", 409);

    if (targetGroupIdFinal !== member.groupId) {
      // 迁移：同一事务内移出原组、加入目标组
      const updated = await prisma.$transaction(async (tx) => {
        await tx.groupMember.delete({ where: { id: memberId } });
        return tx.groupMember.create({
          data: {
            orgId: member.orgId,
            orgMemberId: member.orgMemberId,
            groupId: targetGroupIdFinal,
            workTemplateId: targetWorkIdFinal,
          },
        });
      });
      await recordAudit({
        ...userOperator(auth.user),
        orgId: member.orgId,
        scope: "groupMember",
        action: "update",
        targetType: "组成员",
        targetId: updated.id,
        detail: briefDetail({ orgMemberId: member.orgMemberId, fromGroupId: member.groupId, toGroupId: targetGroupIdFinal, workTemplateId: targetWorkIdFinal, migrated: true }),
      });
      return ok(await findMemberDetail(updated.id));
    }

    // 仅改组内工作
    await prisma.groupMember.update({
      where: { id: memberId },
      data: { workTemplateId: targetWorkIdFinal },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: member.orgId,
      scope: "groupMember",
      action: "update",
      targetType: "组成员",
      targetId: memberId,
      detail: briefDetail({ groupId: targetGroupIdFinal, workTemplateId: targetWorkIdFinal, migrated: targetGroupIdFinal !== member.groupId }),
    });
    return ok(await findMemberDetail(memberId));
  } catch (e) {
    return handleError(e, "org/manage/group/[id]/member/[memberId]");
  }
}

function findMemberDetail(id: string) {
  return prisma.groupMember.findUnique({
    where: { id },
    include: {
      orgMember: { select: { id: true, name: true } },
      workTemplate: { select: { id: true, name: true } },
      groupPreset: { select: { id: true, name: true } },
    },
  });
}

/** 移除组成员 */
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string; memberId: string }> }
) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { memberId } = await params;
    const member = await prisma.groupMember.findUnique({ where: { id: memberId } });
    if (!member) return fail("组成员不存在", 404);
    const wr = await canWriteOrg(auth.user, member.orgId, "org.group.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

    await prisma.groupMember.delete({ where: { id: memberId } });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: member.orgId,
      scope: "groupMember",
      action: "delete",
      targetType: "组成员",
      targetId: memberId,
      detail: briefDetail({ orgMemberId: member.orgMemberId, groupId: member.groupId, workTemplateId: member.workTemplateId }),
    });
    return ok(null);
  } catch (e) {
    return handleError(e, "org/manage/group/[id]/member/[memberId]");
  }
}
