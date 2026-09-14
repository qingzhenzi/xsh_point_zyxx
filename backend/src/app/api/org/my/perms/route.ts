import { prisma } from "@/lib/prisma";
import { requireUser, hasRole, ROLES } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import { parsePerms } from "@/lib/permissions";

/**
 * 当前登录用户的组织级权限快照（一次拉全）：
 * - superadmin：owner 视角全组织
 * - owner：该组织全部权限
 * - 组织用户（org_users.active）：返回授权的权限键数组
 * 供移动端按权限渲染管理入口；桌面端亦可使用。
 */
export async function GET() {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const uid = auth.user.id;
    const isSuper = hasRole(auth.user.prems, ROLES.superadmin);

    const orgs = await prisma.org.findMany({
      where: {
        OR: [
          { ownerUserId: uid },
          { orgMembers: { some: { userId: uid } } },
          { orgUsers: { some: { userId: uid, active: true } } },
        ],
      },
      select: { id: true, ownerUserId: true },
    });
    const myOrgUsers = await prisma.orgUser.findMany({
      where: { userId: uid, active: true },
      select: { orgId: true, permissions: true },
    });
    const permsByOrg = new Map(myOrgUsers.map((ou) => [ou.orgId, parsePerms(ou.permissions)]));

    const map: Record<string, { owner: boolean; perms: string[] }> = {};
    for (const o of orgs) {
      const owner = o.ownerUserId === uid;
      map[o.id] = {
        owner,
        perms: owner || isSuper ? ["*"] : (permsByOrg.get(o.id) ?? []),
      };
    }
    return ok({ superadmin: isSuper, orgs: map });
  } catch (e) {
    return handleError(e, "org/my/perms");
  }
}
