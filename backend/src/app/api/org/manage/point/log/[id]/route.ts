import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";
import { ok, fail, handleError } from "@/lib/response";

/** 单条积分流水详情（含成员/模板/时段/附件） */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const log = await prisma.pointLog.findUnique({
      where: { id },
      include: {
        orgUser: { select: { id: true, name: true } },
        pointTemplate: { select: { id: true, name: true } },
        timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
        attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true, createdAt: true } },
      },
    });
    if (!log) return fail("流水不存在", 404);
    if (!(await canManageOrg(auth.user, log.orgId))) return fail("无权访问该组织流水", 403);

    return ok(log);
  } catch (e) {
    return handleError(e, "org/manage/point/log/[id]");
  }
}
