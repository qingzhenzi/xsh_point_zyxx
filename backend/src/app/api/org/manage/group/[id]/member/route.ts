import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

const createSchema = z.object({
  orgMemberId: z.string().min(1),
  workTemplateId: z.string().min(1),
});

/** 添加组成员（成员 + 执行预设） */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id: groupId } = await params;
    const group = await prisma.groupPreset.findUnique({ where: { id: groupId } });
    if (!group) return fail("组不存在", 404);
    const wr = await canWriteOrg(auth.user, group.orgId, "org.group.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

    const body = await req.json().catch(() => null);
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgMemberId, workTemplateId } = parsed.data;

    // 校验成员与工作模板都属于该组织
    const orgMember = await prisma.orgMember.findFirst({ where: { id: orgMemberId, orgId: group.orgId } });
    if (!orgMember) return fail("组织用户不存在", 404);
    if (!orgMember.active) return fail("成员已归档，无法加入组", 400);
    const wt = await prisma.workTemplate.findFirst({ where: { id: workTemplateId, orgId: group.orgId } });
    if (!wt) return fail("工作模板不存在", 404);
    if (!wt.active) return fail("工作模板已归档", 400);

    const dup = await prisma.groupMember.findUnique({
      where: { orgMemberId_groupId_workTemplateId: { orgMemberId, groupId, workTemplateId } },
    });
    if (dup) return fail("该成员在此组已有相同工作模板", 409);

    const member = await prisma.groupMember.create({
      data: { orgId: group.orgId, orgMemberId, groupId, workTemplateId },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: group.orgId,
      scope: "groupMember",
      action: "create",
      targetType: "组成员",
      targetId: member.id,
      targetLabel: group.name,
      detail: briefDetail({ orgMemberId, workTemplateId }),
    });
    return ok(member, 201);
  } catch (e) {
    return handleError(e, "org/manage/group/[id]/member");
  }
}
