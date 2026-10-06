import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";

/** 成员端个人积分流水详情（仅自己的单条；仅未归档，与列表口径一致） */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const sp = new URL(req.url).searchParams;
    const orgId = sp.get("orgId");
    if (!orgId) return fail("缺少 orgId", 400);

    const member = await prisma.orgMember.findFirst({
      where: { orgId, userId: auth.user.id, active: true },
      select: { id: true },
    });
    if (!member) return fail("未找到你在该组织的成员档案", 404);

    const log = await prisma.pointLog.findFirst({
      where: { id, orgId, orgMemberId: member.id, active: true },
      include: {
        pointTemplate: { select: { id: true, name: true, point: true } },
        timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
        attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true, createdAt: true } },
      },
    });
    if (!log) return fail("流水不存在", 404);

    return ok(log);
  } catch (e) {
    return handleError(e, "org/my/point-logs/[id]");
  }
}
