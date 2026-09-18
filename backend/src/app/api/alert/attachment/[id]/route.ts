import { prisma } from "@/lib/prisma";
import { requireUser, requireAccess, hasRole, ROLES } from "@/lib/auth";
import { readStoredFile, deleteStoredFile } from "@/lib/storage";
import { ok, fail, handleError } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { NextResponse } from "next/server";

/** 浏览器导航（window.open / a 标签）访问被拒时返回友好 HTML 错误页而非 JSON */
function htmlError(title: string, message: string, status: number) {
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${title}</title>
<body style="font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0">
<div style="text-align:center;color:#6b7280"><div style="font-size:42px">🔒</div><p style="font-size:16px;color:#374151">${message}</p>
<p style="font-size:13px">该附件未公开，请先<a href="/login" style="color:#4f46e5">登录</a>后再试</p></div>`;
  return new NextResponse(html, { status, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

/**
 * 公告附件下载/预览
 * - 公开附件（isPublic）：任何人均可获取
 * - 非公开系统公告附件：需 admin+（与公告管理权限一致）
 * - 非公开组织公告附件：仅 superadmin / 组织 owner / 组织内成员
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    // 浏览器直接导航（window.open / a 链接）时，拒绝访问返回友好 HTML 页而非 JSON
    const wantsHtml = (req.headers.get("accept") ?? "").includes("text/html");
    const deny = (message: string, status: number) => (wantsHtml ? htmlError("附件不可访问", message, status) : fail(message, status));
    const att = await prisma.alertAttachment.findUnique({ where: { id }, include: { alert: { select: { orgId: true } } } });
    if (!att) return deny("附件不存在或已被删除", 404);

    if (!att.isPublic) {
      if (!att.alert.orgId) {
        const access = await requireAccess("alert.manage", "admin", "无权获取该附件");
        if (!access.ok) return deny("该附件未公开，仅系统管理员可下载", access.status);
      } else {
        const auth = await requireUser();
        if (!auth.ok) return deny("该附件未公开，请先登录", auth.status);
        if (!hasRole(auth.user.prems, ROLES.superadmin)) {
          const org = await prisma.org.findUnique({ where: { id: att.alert.orgId }, select: { ownerUserId: true } });
          const member = org && org.ownerUserId === auth.user.id
            ? true
            : await prisma.orgMember.findFirst({ where: { orgId: att.alert.orgId, userId: auth.user.id, active: true }, select: { id: true } });
          if (!member) return deny("该附件仅组织内成员可下载", 403);
        }
      }
    }

    const buf = await readStoredFile(att.storageKey);
    if (!buf) return deny("附件文件已丢失", 404);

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
        // 非公开附件必须禁缓存：否则同浏览器换账号/退出后仍可命中缓存读到内容（越权）
        "Cache-Control": att.isPublic ? "public, max-age=3600" : "private, no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (e) {
    return handleError(e, "alert/attachment/[id]");
  }
}

/** 删除单个公告附件（权限与上传一致） */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const att = await prisma.alertAttachment.findUnique({ where: { id }, include: { alert: { select: { orgId: true, content: true } } } });
    if (!att) return fail("附件不存在", 404);

    if (!att.alert.orgId) {
      const access = await requireAccess("alert.manage", "admin", "无权管理系统公告");
      if (!access.ok) return fail(access.error, access.status);
    } else if (!hasRole(auth.user.prems, ROLES.superadmin)) {
      const org = await prisma.org.findUnique({ where: { id: att.alert.orgId } });
      if (!org || org.ownerUserId !== auth.user.id) return fail("无权操作该公告", 403);
    }

    await prisma.alertAttachment.delete({ where: { id } });
    await deleteStoredFile(att.storageKey);

    await recordAudit({
      ...userOperator(auth.user),
      orgId: att.alert.orgId,
      scope: "alert",
      action: "update",
      targetType: att.alert.orgId ? "组织公告" : "系统公告",
      targetId: att.alertId,
      detail: briefDetail({ file: att.fileName }),
    });

    return ok(null);
  } catch (e) {
    return handleError(e, "alert/attachment/[id]");
  }
}
