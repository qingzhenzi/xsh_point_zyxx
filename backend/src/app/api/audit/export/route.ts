import { prisma } from "@/lib/prisma";
import { requireUser, hasRole, ROLES } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { userHasPerm } from "@/lib/permissions";
import { fail, handleError } from "@/lib/response";
import { recordAudit, userOperator, resolveIpView } from "@/lib/audit";
import type { Prisma } from "@prisma/client";

/** 单次导出上限（防止全表拖垮） */
const EXPORT_MAX = 10000;

function csvCell(v: unknown): string {
  return `"${String(v ?? "").replace(/"/g, '""')}"`;
}

/**
 * 审计日志导出（CSV，带 BOM 便于 Excel 打开中文）
 * 权限与 /api/audit 一致：带 orgId 需组织管理权；不带 orgId 仅 superadmin。
 * 筛选参数与 /api/audit 相同；按时间倒序，最多 EXPORT_MAX 条。
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams: sp } = new URL(req.url);
    const orgId = sp.get("orgId") || "";

    if (orgId) {
      if (!(await canReadOrg(auth.user, orgId, ["org.audit.view"]))) return fail("无权导出该组织审计日志", 403);
    } else if (!userHasPerm(auth.user, "audit.system")) {
      return fail("无权导出全局审计日志", 403);
    }

    const where: Prisma.AuditLogWhereInput = {
      ...(orgId ? { orgId } : {}),
      ...(sp.get("scope") && { scope: sp.get("scope")! }),
      ...(sp.get("action") && { action: sp.get("action")! }),
      ...(sp.get("operatorType") && { operatorType: sp.get("operatorType")! }),
      ...(sp.get("operatorUserId") && { operatorUserId: sp.get("operatorUserId")! }),
      ...(sp.get("operatorActorId") && { operatorActorId: sp.get("operatorActorId")! }),
      ...(sp.get("ip") && { operatorActor: { ip: { contains: sp.get("ip")! } } }),
      ...(sp.get("q") && {
        OR: [{ targetLabel: { contains: sp.get("q")! } }, { operatorName: { contains: sp.get("q")! } }],
      }),
      ...((sp.get("startDate") || sp.get("endDate")) && {
        createdAt: {
          ...(sp.get("startDate") && { gte: new Date(`${sp.get("startDate")}T00:00:00`) }),
          ...(sp.get("endDate") && { lte: new Date(`${sp.get("endDate")}T23:59:59.999`) }),
        },
      }),
    };

    const rawList = await prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: EXPORT_MAX,
      include: {
        operatorActor: {
          select: { ip: true, browser: true, os: true, device: true, clientId: true },
        },
      },
    });

    // 与列表一致的 IP 展示策略
    const viewIp = await resolveIpView(hasRole(auth.user.prems, ROLES.superadmin));

    const header = ["时间", "范围", "动作", "对象类型", "对象", "组织ID", "操作主体", "操作人", "操作人ID", "IP", "浏览器", "系统", "设备", "客户端ID", "详情"];
    const lines = [header.map(csvCell).join(",")];
    for (const r of rawList) {
      lines.push(
        [
          r.createdAt.toLocaleString("zh-CN", { hour12: false }),
          r.scope,
          r.action,
          r.targetType,
          r.targetLabel,
          r.orgId,
          r.operatorType === "system" ? "系统" : "用户",
          r.operatorName,
          r.operatorUserId,
          r.operatorActor ? viewIp(r.operatorActor.ip) : "",
          r.operatorActor?.browser ?? "",
          r.operatorActor?.os ?? "",
          r.operatorActor?.device ?? "",
          r.operatorActor?.clientId ?? "",
          r.detail ? JSON.stringify(r.detail) : "",
        ]
          .map(csvCell)
          .join(",")
      );
    }
    // BOM：让 Excel 按 UTF-8 识别中文
    const csv = "\uFEFF" + lines.join("\r\n");

    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    await recordAudit({
      ...userOperator(auth.user),
      orgId: orgId || null,
      scope: "audit",
      action: "export",
      targetType: "审计日志",
      targetId: orgId || "global",
      targetLabel: `导出 ${rawList.length} 条`,
      detail: { count: rawList.length, filters: Object.fromEntries(sp.entries()) },
    });

    return new Response(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="audit_${stamp}.csv"; filename*=UTF-8''${encodeURIComponent(`审计日志_${stamp}.csv`)}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return handleError(e, "audit/export");
  }
}
