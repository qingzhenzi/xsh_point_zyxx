import { prisma } from "@/lib/prisma";
import { requireUser, hasRole, ROLES } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";
import { ok, fail, handleError } from "@/lib/response";

/** 已读名单项 */
interface ReadItem {
  userId: string;
  name: string;
  email: string;
  readAt?: string;
}

/**
 * 公告已读统计（完整记录）：应读人数/已读人数 + 已读名单（含时间）+ 未读名单。
 * 权限：系统公告 admin+；组织公告 superadmin 或该组织 owner/组织用户管理权限。
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const alert = await prisma.alert.findUnique({ where: { id }, select: { id: true, orgId: true } });
    if (!alert) return fail("公告不存在", 404);

    if (alert.orgId) {
      if (!(await canManageOrg(auth.user, alert.orgId))) return fail("无权查看该公告的已读统计", 403);
    } else if (!hasRole(auth.user.prems, ROLES.admin)) {
      return fail("无权查看系统公告的已读统计", 403);
    }

    // 应读受众：与公告邮件通知同一口径（组织=启用中的组织用户绑定；系统=全体启用用户）
    let audience: { id: string; name: string; email: string }[];
    if (alert.orgId) {
      const ous = await prisma.orgUser.findMany({
        where: { orgId: alert.orgId, active: true, user: { active: true } },
        select: { user: { select: { id: true, name: true, email: true } } },
      });
      audience = ous.map((o) => o.user);
    } else {
      audience = await prisma.user.findMany({
        where: { active: true },
        select: { id: true, name: true, email: true },
      });
    }
    const audienceIds = new Set(audience.map((u) => u.id));
    const byId = new Map(audience.map((u) => [u.id, u]));

    const reads = await prisma.alertRead.findMany({
      where: { alertId: id, userId: { in: [...audienceIds] } },
      orderBy: { readAt: "desc" },
      select: { userId: true, readAt: true },
    });

    const readUserIdSet = new Set(reads.map((r) => r.userId));
    const read: ReadItem[] = [];
    for (const r of reads) {
      const u = byId.get(r.userId);
      if (u) read.push({ userId: u.id, name: u.name, email: u.email, readAt: r.readAt.toISOString() });
    }
    const unread: ReadItem[] = audience
      .filter((u) => !readUserIdSet.has(u.id))
      .map((u) => ({ userId: u.id, name: u.name, email: u.email }));

    return ok({ total: audience.length, readCount: read.length, unreadCount: unread.length, read, unread });
  } catch (e) {
    return handleError(e, "alert/[id]/reads");
  }
}
