import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { readStoredFile } from "@/lib/storage";
import { fail, handleError } from "@/lib/response";
import { NextResponse } from "next/server";

/** 下载/预览积分申请附件（审核权限者、提交人、积分对象成员可访问） */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const att = await prisma.pointRequestAttachment.findUnique({
      where: { id },
      include: {
        request: {
          select: {
            orgId: true,
            submitterUserId: true,
            orgMember: { select: { userId: true } },
          },
        },
      },
    });
    if (!att) return fail("附件不存在", 404);

    // 权限：组织审核者 / 提交人本人 / 积分对象成员（已绑定账号）
    let allowed = await canReadOrg(auth.user, att.orgId, ["org.point.review"]).catch(() => false);
    if (!allowed && att.request.submitterUserId === auth.user.id) allowed = true;
    if (!allowed && att.request.orgMember.userId === auth.user.id) allowed = true;
    if (!allowed) return fail("无权访问该附件", 403);

    const buf = await readStoredFile(att.storageKey);
    if (!buf) return fail("附件文件已丢失", 404);

    // inline 仅限位图（排除 svg：可在同源执行脚本 → XSS）；其余一律强制下载
    const inline = att.mimeType.startsWith("image/") && !att.mimeType.toLowerCase().includes("svg");
    const forceDownload = new URL(req.url).searchParams.get("download") === "1";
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
    return handleError(e, "point-request/attachment");
  }
}
