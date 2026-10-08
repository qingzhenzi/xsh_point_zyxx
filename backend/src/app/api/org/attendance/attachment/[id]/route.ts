import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { readStoredFile } from "@/lib/storage";
import { fail, handleError } from "@/lib/response";
import { NextResponse } from "next/server";

/** 下载/预览考勤事件附件（记录归属成员本人，或考勤管理/审核/代打卡权限） */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const att = await prisma.attendanceEventAttachment.findUnique({
      where: { id },
      include: { event: { include: { record: { select: { orgMemberId: true } } } } },
    });
    if (!att) return fail("附件不存在", 404);

    // 权限：记录归属成员本人 / 考勤相关读权限
    const mine = await prisma.orgMember.findFirst({
      where: { orgId: att.orgId, userId: auth.user.id, active: true },
      select: { id: true },
    });
    const isOwner = !!mine && att.event.record.orgMemberId === mine.id;
    if (!isOwner) {
      const rd = await canReadOrg(auth.user, att.orgId, [
        "org.attendance.manage",
        "org.attendance.review",
        "member.attendance.proxy",
      ]);
      if (!rd) return fail("无权访问该附件", 403);
    }

    const buf = await readStoredFile(att.storageKey);
    if (!buf) return fail("附件文件已丢失", 404);

    // inline 仅限位图（排除 svg：可在同源执行脚本 → XSS）；其余一律强制下载
    const inline = att.mimeType.startsWith("image/") && !att.mimeType.toLowerCase().includes("svg");
    const url = new URL(req.url);
    const forceDownload = url.searchParams.get("download") === "1";
    const disposition = inline && !forceDownload ? "inline" : "attachment";
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "Content-Type": att.mimeType,
        "Content-Length": String(buf.length),
        "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(att.fileName)}`,
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    return handleError(e, "org/attendance/attachment/[id]");
  }
}
