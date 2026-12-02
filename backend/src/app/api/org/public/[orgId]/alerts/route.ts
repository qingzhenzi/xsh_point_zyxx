import { prisma } from "@/lib/prisma";
import { guardPublic } from "@/lib/ratelimit";
import { publicAccessGuard, isOrgAuthenticatedUser } from "@/lib/publicToken";
import { ok, fail, handleError } from "@/lib/response";

/**
 * 组织公示页公告（免登录，需 public token）：
 * - 仅启用组织 + publicStats 开启时可见（与其他公示接口同门卫）
 * - 返回启用中的组织公告；已读不落库（访客未登录），由客户端按公告 id 存 localStorage
 * - 附件元数据带 isPublic 标记：公开附件任何人均可下载，非公开仅展示（下载会被拒）
 */
export async function GET(req: Request, { params }: { params: Promise<{ orgId: string }> }) {
  try {
    const blocked = await guardPublic(req);
    if (blocked) return blocked;
    const { orgId } = await params;
    const memberPass = await isOrgAuthenticatedUser(orgId);
    const gated = memberPass ? null : await publicAccessGuard(req, orgId);
    if (gated) return gated;
    const org = await prisma.org.findUnique({
      where: { id: orgId },
      select: { active: true, publicStats: true },
    });
    if (!org || !org.active || (!org.publicStats && !memberPass)) return fail("该组织未公开分析页", 404);

    const list = await prisma.alert.findMany({
      where: { orgId, active: true },
      orderBy: { createdAt: "desc" },
      take: 50, // 公示页只展示最近 50 条，避免公告无限增长导致单请求响应过大
      select: {
        id: true,
        orgId: true,
        content: true,
        isPopup: true,
        createdAt: true,
        attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true, isPublic: true } },
      },
    });
    return ok({ list });
  } catch (e) {
    return handleError(e, "org/public/[orgId]/alerts");
  }
}
