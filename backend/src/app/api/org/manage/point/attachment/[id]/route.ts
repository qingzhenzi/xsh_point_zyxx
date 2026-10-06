import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { readStoredFile } from "@/lib/storage";
import { fail, handleError } from "@/lib/response";
import { NextResponse } from "next/server";

/** 下载/预览流水附件（图片 inline 预览，其他 attachment 下载） */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const att = await prisma.pointLogAttachment.findUnique({
      where: { id },
      select: {
        orgId: true,
        storageKey: true,
        mimeType: true,
        fileName: true,
        pointLog: { select: { orgMemberId: true } },
      },
    });
    if (!att) return fail("附件不存在", 404);
    // 与流水列表一致的权限要求；本人的流水附件也允许查看（成员端详情页）
    let allowed = await canReadOrg(auth.user, att.orgId, ["org.point.log", "org.point.exec"]);
    if (!allowed && att.pointLog?.orgMemberId) {
      const own = await prisma.orgMember.findFirst({
        where: { id: att.pointLog.orgMemberId, userId: auth.user.id, active: true },
        select: { id: true },
      });
      allowed = !!own;
    }
    if (!allowed) return fail("无权访问该组织附件", 403);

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
    return handleError(e, "org/manage/point/attachment/[id]");
  }
}
