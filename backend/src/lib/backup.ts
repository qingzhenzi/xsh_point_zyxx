import { prisma } from "@/lib/prisma";
import { buildBundle, renderJson, renderCsv, renderXlsx, findTable, type ExportScope, type ExportFormat } from "@/lib/export";
import { resolveBackupTargets, enqueueToTargets } from "@/lib/mailtarget";
import { getSettingsMap } from "@/lib/settings";
import { recordAudit, SYSTEM_OPERATOR } from "@/lib/audit";
import type { MailAttachment } from "@/lib/mail";

function fileStamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

/** 组织级备份任务允许的范围（组织管理员不可导全站/系统用户） */
export const ORG_BACKUP_SCOPES: ExportScope[] = ["org", "archive", "public"];
/** 系统级备份任务允许的范围 */
export const SYSTEM_BACKUP_SCOPES: ExportScope[] = ["all", "org", "users", "public", "archive"];
export const BACKUP_FORMATS: ExportFormat[] = ["xlsx", "json", "csv"];

/**
 * 执行一个备份任务：生成导出文件 → 入队到配置的收件邮箱（附件）。
 * 返回执行明细（写进 ScheduledTaskRun.detail）。
 */
export async function executeBackup(
  task: {
    id: string;
    orgId: string | null;
    name: string;
    backupScope: string | null;
    backupFormat: string | null;
    backupOrgId: string | null;
    backupDataset: string | null;
    backupTargetScope: string | null;
  },
  operator?: { id?: string | null; name?: string | null } | null
): Promise<{ result: "success" | "error"; detail: Record<string, unknown> }> {
  try {
    const scope = (task.backupScope || "all") as ExportScope;
    const format = (task.backupFormat || "xlsx") as ExportFormat;
    const orgLevel = !!task.orgId;
    const backupOrgId = scope === "org" ? (orgLevel ? task.orgId! : task.backupOrgId) : undefined;

    // 权限边界：组织级任务不允许 all/users（数据越权）
    const allowed = orgLevel ? ORG_BACKUP_SCOPES : SYSTEM_BACKUP_SCOPES;
    if (!allowed.includes(scope)) {
      return { result: "error", detail: { action: "backup", error: `该级别任务不允许备份范围 ${scope}` } };
    }
    if (scope === "org" && !backupOrgId) {
      return { result: "error", detail: { action: "backup", error: "备份范围为组织时必须指定目标组织" } };
    }

    const s = await getSettingsMap();
    const num = (v: string | undefined, dflt: number) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? n : dflt;
    };
    const maxMb = num(s.backup_attachment_max_mb, 20);
    const maxBytes = maxMb * 1024 * 1024;

    // 1) 生成导出文件（备份 = 全量含归档，无时间范围）
    const bundle = await buildBundle({
      scope,
      orgId: backupOrgId ?? undefined,
      includeArchived: true,
    });

    let filename: string;
    let content: Buffer;
    let mimeHint: string;
    const stamp = fileStamp(new Date());
    if (format === "json") {
      filename = `backup-${scope}-${stamp}.json`;
      content = Buffer.from(renderJson(bundle), "utf-8");
      mimeHint = "JSON 全量备份";
    } else if (format === "csv") {
      const table = findTable(bundle, task.backupDataset || "point_logs");
      if (!table) return { result: "error", detail: { action: "backup", error: `数据集 ${task.backupDataset || "point_logs"} 不在该范围内` } };
      filename = `backup-${table.name}-${stamp}.csv`;
      content = Buffer.from("\uFEFF" + renderCsv(table), "utf-8");
      mimeHint = `CSV 单表（${table.title}，${table.rows.length} 行）`;
    } else {
      filename = `backup-${scope}-${stamp}.xlsx`;
      content = await renderXlsx(bundle);
      mimeHint = `XLSX 多表（${bundle.tables.length} 个表）`;
    }

    const counts = Object.entries(bundle.meta.counts).map(([k, v]) => `${k}:${v}`).join(", ");
    // 正向完整性校验：产物里一行数据都没有 = 备份无意义（误配范围/数据集或空库），报错进连续失败告警链路
    const totalRows = Object.values(bundle.meta.counts).reduce<number>((a, b) => a + (Number(b) || 0), 0);
    if (format === "csv") {
      const table = findTable(bundle, task.backupDataset || "point_logs");
      if (table && table.rows.length === 0) {
        return {
          result: "error",
          detail: {
            action: "backup",
            error: `备份校验失败：数据集「${table.title}」导出 0 行（范围 ${scope} 内该数据集无数据，请检查任务范围/数据集配置）`,
            scope,
            format,
            counts: bundle.meta.counts,
          },
        };
      }
    } else if (totalRows === 0) {
      return {
        result: "error",
        detail: {
          action: "backup",
          error: `备份校验失败：导出产物没有任何数据行（${counts || "无数据集"}），请检查备份范围配置是否正确`,
          scope,
          format,
          counts: bundle.meta.counts,
        },
      };
    }
    if (content.byteLength > maxBytes) {
      return {
        result: "error",
        detail: {
          action: "backup",
          error: `备份文件 ${(content.byteLength / 1024 / 1024).toFixed(1)}MB 超过附件上限 ${maxMb}MB（可在系统设置 backup_attachment_max_mb 调整），已中止发送`,
          scope,
          format,
        },
      };
    }

    // 2) 解析收件目标并入队
    const targets = await resolveBackupTargets(task.orgId, task.backupTargetScope);
    if (!targets.length) {
      return {
        result: "error",
        detail: {
          action: "backup",
          error: "没有配置收件邮箱（系统设置 → 邮件投递 中添加并订阅「定时备份」类别）",
          scope,
          format,
        },
      };
    }
    const orgName = backupOrgId ? (await prisma.org.findUnique({ where: { id: backupOrgId }, select: { name: true } }))?.name : null;
    const title = scope === "org" && orgName ? `组织「${orgName}」` : scope === "users" ? "系统用户" : scope === "public" ? "公共统计" : scope === "archive" ? "存档数据" : "全站";
    const subject = `【定时备份】${title}数据备份（${stamp}）`;
    const text =
      `${title}定时备份已完成。\n\n` +
      `任务：${task.name}\n范围：${scope}${orgName ? `（${orgName}）` : ""}\n格式：${mimeHint}\n` +
      `数据量：${counts}\n生成时间：${new Date().toLocaleString("zh-CN", { hour12: false })}\n\n` +
      `附件：${filename}（${(content.byteLength / 1024).toFixed(0)} KB）\n` +
      `此邮件由系统定时任务自动发送。`;
    const attachment: MailAttachment = { filename, base64: content.toString("base64") };
    const queued = await enqueueToTargets(targets, { subject, text, kind: "backup", orgId: task.orgId, attachments: [attachment] });

    // 3) 审计（系统触发的备份投递）
    await recordAudit({
      ...(operator?.id ? { operatorType: "user" as const, operatorUserId: operator.id, operatorName: operator.name ?? null } : SYSTEM_OPERATOR),
      orgId: task.orgId,
      scope: "task",
      action: "exec",
      targetType: "定时备份",
      targetId: task.id,
      targetLabel: task.name,
      detail: { scope, format, filename, bytes: content.byteLength, recipients: queued, counts: bundle.meta.counts },
    });

    return {
      result: "success",
      detail: { action: "backup", scope, format, filename, bytes: content.byteLength, recipients: queued, counts: bundle.meta.counts },
    };
  } catch (e) {
    return { result: "error", detail: { action: "backup", error: e instanceof Error ? e.message : String(e) } };
  }
}
