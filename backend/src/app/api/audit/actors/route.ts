import { prisma } from "@/lib/prisma";
import { requireUser, hasRole, ROLES } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";
import { ok, fail, handleError } from "@/lib/response";
import { resolveIpView } from "@/lib/audit";
import type { Prisma } from "@prisma/client";

/**
 * 操作环境聚合视图（审计主体列表）
 * - 带 orgId：本组织出现过的操作环境（含操作次数 / 操作人数）
 * - 不带 orgId：仅 superadmin，全局环境（含密码重置等无组织操作）
 * 按「最近一次操作时间」倒序，最多返回 200 条。
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams: sp } = new URL(req.url);
    const orgId = sp.get("orgId") || "";

    if (orgId) {
      if (!(await canManageOrg(auth.user, orgId))) return fail("无权操作该组织", 403);
    } else if (!hasRole(auth.user.prems, ROLES.superadmin)) {
      return fail("仅超级管理员可查看全局操作环境", 403);
    }

    const where: Prisma.AuditLogWhereInput = {
      operatorActorId: { not: null },
      ...(orgId ? { orgId } : {}),
    };

    const [groups, userGroups] = await Promise.all([
      // 每个主体的操作次数 + 最近一次操作时间
      prisma.auditLog.groupBy({
        by: ["operatorActorId"],
        where,
        _count: { _all: true },
        _max: { createdAt: true },
      }),
      // 每个主体下用过它的不同用户数
      prisma.auditLog.groupBy({
        by: ["operatorActorId", "operatorUserId"],
        where,
      }),
    ]);

    const actorIds = groups.map((g) => g.operatorActorId).filter((v): v is string => !!v);
    const actors = actorIds.length ? await prisma.auditActor.findMany({ where: { id: { in: actorIds } } }) : [];

    const statByActor = new Map(
      groups.map((g) => [g.operatorActorId, { logCount: g._count._all, lastLogAt: g._max.createdAt }])
    );
    const usersByActor = new Map<string, Set<string>>();
    for (const g of userGroups) {
      if (!g.operatorActorId || !g.operatorUserId) continue;
      if (!usersByActor.has(g.operatorActorId)) usersByActor.set(g.operatorActorId, new Set());
      usersByActor.get(g.operatorActorId)!.add(g.operatorUserId);
    }

    // IP 展示策略与 /audit 一致：superadmin 全量；组织端受 audit_ip_mask_org 控制
    const viewIp = await resolveIpView(hasRole(auth.user.prems, ROLES.superadmin));

    const list = actors
      .map((a) => {
        const stat = statByActor.get(a.id);
        return {
          id: a.id,
          ip: viewIp(a.ip),
          userAgent: a.userAgent,
          browser: a.browser,
          os: a.os,
          device: a.device,
          clientId: a.clientId,
          referer: a.referer,
          firstSeenAt: a.firstSeenAt,
          lastSeenAt: a.lastSeenAt,
          logCount: stat?.logCount ?? 0,
          lastLogAt: stat?.lastLogAt ?? null,
          userCount: usersByActor.get(a.id)?.size ?? 0,
        };
      })
      .sort((x, y) => new Date(y.lastLogAt ?? 0).getTime() - new Date(x.lastLogAt ?? 0).getTime())
      .slice(0, 200);

    return ok({ total: list.length, list });
  } catch (e) {
    return handleError(e, "audit/actors");
  }
}
