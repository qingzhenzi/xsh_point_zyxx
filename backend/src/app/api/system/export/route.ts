import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";
import { ok, fail, handleError } from "@/lib/response";
import { buildBundle, renderJson, renderCsv, renderXlsx, findTable, DATASET_CATALOG, type ExportScope, type ExportFormat, type ExportOpts } from "@/lib/export";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { metaFromHeaders } from "@/lib/request-context";
import { NextResponse } from "next/server";

/**
 * 数据导出（GET /api/system/export?scope=&orgId=&format=&dataset=&startDate=&endDate=&includeArchived=）
 *
 * - scope: all 全部 | org 组织数据 | users 系统用户 | public 公共统计 | archive 存档数据
 *   - users / all：仅超级管理员
 *   - org / public(带orgId) / archive(带orgId)：超级管理员或组织所有者（canManageOrg）
 *   - public / archive 不带 orgId：仅超级管理员（全系统范围）
 * - format: xlsx（默认，多 sheet）/ json（完整结构化备份）/ csv（单表，需 dataset）
 * - dataset: CSV 格式时的目标表名（见 DATASET_CATALOG，默认 point_logs 积分流水）
 * - startDate/endDate: yyyy-mm-dd（含端点），作用于流水/附件/日程/日程事件的 createdAt
 * - includeArchived: 1（默认）= 组织数据包含归档行
 */

const SCOPES: ExportScope[] = ["all", "org", "users", "public", "archive"];
const FORMATS: ExportFormat[] = ["json", "csv", "xlsx"];

function parseDay(s: string | null, endOfDay = false): Date | undefined {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return undefined;
  const d = new Date(`${s}T00:00:00`);
  if (Number.isNaN(d.getTime())) return undefined;
  if (endOfDay) d.setHours(23, 59, 59, 999);
  return d;
}

function pad(n: number) {
  return String(n).padStart(2, "0");
}

function fileStamp(d: Date): string {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const user = auth.user;
    const isSuper = user.prems === "superadmin";

    const sp = new URL(req.url).searchParams;
    const scope = (sp.get("scope") ?? "all") as ExportScope;
    const format = (sp.get("format") ?? "xlsx") as ExportFormat;
    const orgId = sp.get("orgId") || undefined;
    const dataset = sp.get("dataset") || "point_logs";
    const includeArchived = sp.get("includeArchived") !== "0";

    if (!SCOPES.includes(scope)) return fail(`无效的导出范围: ${scope}`, 400);
    if (!FORMATS.includes(format)) return fail(`无效的导出格式: ${format}`, 400);

    // ---- 权限 ----
    if ((scope === "users" || scope === "all") && !isSuper) {
      return fail("仅超级管理员可导出该范围", 403);
    }
    if (scope === "org") {
      if (!orgId) return fail("导出组织数据需指定 orgId", 400);
      if (!isSuper && !(await canManageOrg(user, orgId))) return fail("无权导出该组织数据", 403);
    }
    if ((scope === "public" || scope === "archive") && orgId) {
      if (!isSuper && !(await canManageOrg(user, orgId))) return fail("无权导出该组织数据", 403);
    } else if ((scope === "public" || scope === "archive") && !orgId && !isSuper) {
      return fail("仅超级管理员可导出全系统范围", 403);
    }

    const opts: ExportOpts = {
      scope,
      orgId,
      start: parseDay(sp.get("startDate")),
      end: parseDay(sp.get("endDate"), true),
      includeArchived,
    };

    const bundle = await buildBundle(opts);

    // ---- 文件名 ----
    const stamp = fileStamp(new Date());
    const orgTag = opts.orgId ? `-${opts.orgId.slice(-8)}` : "";
    const base = `export-${scope}${orgTag}${format === "csv" ? `-${dataset}` : ""}-${stamp}`;

    let body: Buffer;
    let contentType: string;
    let ext: string;
    if (format === "json") {
      body = Buffer.from(renderJson(bundle), "utf-8");
      contentType = "application/json; charset=utf-8";
      ext = "json";
    } else if (format === "csv") {
      const table = findTable(bundle, dataset);
      if (!table) {
        const avail = Object.entries(DATASET_CATALOG)
          .filter(([, v]) => v.scopes.includes(scope))
          .map(([k, v]) => `${k}(${v.title})`)
          .join("、");
        return fail(`CSV 为单表格式，请指定有效数据集 dataset。当前范围可选：${avail}`, 400);
      }
      body = Buffer.from(renderCsv(table), "utf-8");
      contentType = "text/csv; charset=utf-8";
      ext = "csv";
    } else {
      body = await renderXlsx(bundle);
      contentType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
      ext = "xlsx";
    }

    // ---- 审计（敏感数据导出留痕） ----
    try {
      await recordAudit({
        ...userOperator(user),
        scope: "system",
        action: "export",
        targetType: "数据导出",
        targetId: opts.orgId ?? scope,
        targetLabel: bundle.meta.orgName ?? scope,
        detail: briefDetail({
          exportScope: scope,
          format,
          dataset: format === "csv" ? dataset : undefined,
          startDate: sp.get("startDate") ?? undefined,
          endDate: sp.get("endDate") ?? undefined,
          includeArchived,
          counts: bundle.meta.counts,
        }),
        ctx: metaFromHeaders(req.headers),
      });
    } catch (e) {
      console.error("[export] 审计写入失败", e);
    }

    return new NextResponse(new Uint8Array(body), {
      headers: {
        "Content-Type": contentType,
        "Content-Disposition": `attachment; filename="${base}.${ext}"; filename*=UTF-8''${encodeURIComponent(`${base}.${ext}`)}`,
        "Cache-Control": "no-store",
        "X-Export-Tables": bundle.tables.map((t) => t.name).join(","),
      },
    });
  } catch (e) {
    return handleError(e, "system/export");
  }
}
