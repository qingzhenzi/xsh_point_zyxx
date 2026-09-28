import { prisma } from "@/lib/prisma";
import { requireUser, hasRole, ROLES } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { userHasPerm } from "@/lib/permissions";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError } from "@/lib/response";
import { resolveIpView } from "@/lib/audit";
import type { Prisma } from "@prisma/client";

/**
 * 审计日志查询（分页 + 筛选）
 * - 带 orgId：组织管理者查本组织操作
 * - 不带 orgId：仅 superadmin 可查全局操作（用户管理/系统配置/系统公告等）
 * 筛选：scope / action / operatorType(user|system) / operatorUserId / q（对象名或操作人名模糊） / startDate / endDate
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams: sp } = new URL(req.url);
    const orgId = sp.get("orgId") || "";

    if (orgId) {
      if (!(await canReadOrg(auth.user, orgId, ["org.audit.view"]))) return fail("无权查看该组织审计日志", 403);
    } else if (!userHasPerm(auth.user, "audit.system")) {
      return fail("无权查看全局审计日志", 403);
    }

    const { page, pageSize, skip, take } = getPagination(sp);

    const where: Prisma.AuditLogWhereInput = {
      ...(orgId ? { orgId } : {}),
      ...(sp.get("scope") && { scope: sp.get("scope")! }),
      // action 支持逗号分隔多值（如 alert,reconcile）
      ...(sp.get("action") && { action: { in: sp.get("action")!.split(",").map((s) => s.trim()).filter(Boolean) } }),
      ...(sp.get("operatorType") && { operatorType: sp.get("operatorType")! }),
      ...(sp.get("operatorUserId") && { operatorUserId: sp.get("operatorUserId")! }),
      ...(sp.get("operatorActorId") && { operatorActorId: sp.get("operatorActorId")! }),
      ...(sp.get("ip") && {
        operatorActor: { ip: { contains: sp.get("ip")! } },
      }),
      ...(sp.get("q") && {
        OR: [
          { targetLabel: { contains: sp.get("q")! } },
          { operatorName: { contains: sp.get("q")! } },
        ],
      }),
      ...((sp.get("startDate") || sp.get("endDate")) && {
        createdAt: {
          ...(sp.get("startDate") && { gte: new Date(`${sp.get("startDate")}T00:00:00`) }),
          ...(sp.get("endDate") && { lte: new Date(`${sp.get("endDate")}T23:59:59.999`) }),
        },
      }),
    };

    const [total, rawList] = await Promise.all([
      prisma.auditLog.count({ where }),
      prisma.auditLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take,
        include: {
          operatorActor: {
            select: {
              id: true, ip: true, userAgent: true, browser: true, os: true, device: true,
              clientId: true, referer: true, firstSeenAt: true, lastSeenAt: true,
            },
          },
        },
      }),
    ]);

    // IP 展示策略：superadmin 全量；组织端受 audit_ip_mask_org 控制
    const viewIp = await resolveIpView(hasRole(auth.user.prems, ROLES.superadmin));
    const list = rawList.map((r) =>
      r.operatorActor ? { ...r, operatorActor: { ...r.operatorActor, ip: viewIp(r.operatorActor.ip) } } : r
    );
    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "audit");
  }
}
