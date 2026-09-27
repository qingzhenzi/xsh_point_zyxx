import { prisma } from "@/lib/prisma";
import type { MailAttachment } from "@/lib/mail";

/**
 * 邮件投递目标服务：
 * - MailTarget 表维护系统级（scope=system）与组织级（scope=org）收件邮箱，可配多个；
 * - 每个目标按 categories 订阅类别接收（backup 定时备份 / report 变动报告，* = 全部）；
 * - 投递一律入 MailJob 队列，由调度器批量投递（复用重试/退避/死信/节流）。
 */

export type MailTargetCategory = "backup" | "report" | "alert";

export interface MailTargetRow {
  id: string;
  email: string;
  label: string | null;
  categories: string;
  reportMode: string;
}

/** 类别是否命中订阅（categories 逗号分隔，"*" = 全部） */
export function categoryMatch(categories: string, want: MailTargetCategory): boolean {
  const parts = (categories || "").split(",").map((s) => s.trim()).filter(Boolean);
  return parts.includes("*") || parts.includes(want);
}

/**
 * 解析备份类邮件的收件目标。
 * taskOrgId：任务所属组织（系统级任务传 null）；targetScope：system / org / both。
 * 系统级目标 = scope=system；组织级目标 = scope=org 且 orgId = 任务组织。
 */
export async function resolveBackupTargets(
  taskOrgId: string | null,
  targetScope: string | null | undefined
): Promise<MailTargetRow[]> {
  const want = targetScope || (taskOrgId ? "org" : "system");
  const scopes: string[] = [];
  if (want === "system" || want === "both") scopes.push("system");
  if ((want === "org" || want === "both") && taskOrgId) scopes.push("org");
  if (!scopes.length) return [];

  const rows = await prisma.mailTarget.findMany({
    where: {
      active: true,
      scope: { in: scopes },
      OR: [{ orgId: null }, ...(taskOrgId ? [{ orgId: taskOrgId }] : [])],
    },
    select: { id: true, email: true, label: true, categories: true, reportMode: true },
  });
  return rows.filter((r) => categoryMatch(r.categories, "backup"));
}

/**
 * 解析变动报告类邮件的收件目标（按审计行所属组织匹配：系统级目标全收，组织级只收本组织）。
 */
export async function resolveReportTargets(orgId: string | null): Promise<MailTargetRow[]> {
  const rows = await prisma.mailTarget.findMany({
    where: {
      active: true,
      OR: [{ scope: "system" }, ...(orgId ? [{ scope: "org", orgId }] : [])],
    },
    select: { id: true, email: true, label: true, categories: true, reportMode: true },
  });
  return rows.filter((r) => categoryMatch(r.categories, "report"));
}

/**
 * 解析告警类邮件的收件目标（任务连续失败 / 数据对账偏差等异常告警）。
 * orgId = 任务所属组织（系统级任务传 null）：系统级目标全收，组织级只收本组织。
 */
export async function resolveAlertTargets(orgId: string | null): Promise<MailTargetRow[]> {
  const rows = await prisma.mailTarget.findMany({
    where: {
      active: true,
      OR: [{ scope: "system" }, ...(orgId ? [{ scope: "org", orgId }] : [])],
    },
    select: { id: true, email: true, label: true, categories: true, reportMode: true },
  });
  return rows.filter((r) => categoryMatch(r.categories, "alert"));
}

export interface TargetMailInput {
  subject: string;
  text: string;
  html?: string;
  kind: string;
  /** 系统级为 null */
  orgId?: string | null;
  attachments?: MailAttachment[];
}

/**
 * 向一组目标入队邮件（逐目标一条 MailJob；同邮箱去重）。
 * nextAttemptAt 短暂推迟（≤15s）：用户通知仍优先占首批配额，报告/备份邮件在下一拍投出。
 * 返回入队数。
 */
export async function enqueueToTargets(targets: MailTargetRow[], input: TargetMailInput): Promise<number> {
  const { getNotifyConfig } = await import("@/lib/notify");
  const cfg = await getNotifyConfig();
  const seen = new Set<string>();
  let queued = 0;
  for (const t of targets) {
    const email = t.email.trim();
    if (!email || seen.has(email.toLowerCase())) continue;
    seen.add(email.toLowerCase());
    await prisma.mailJob.create({
      data: {
        to: email,
        subject: input.subject,
        text: input.text,
        html: input.html ?? null,
        kind: input.kind,
        orgId: input.orgId ?? null,
        attachmentName: input.attachments?.[0]?.filename ?? null,
        attachmentB64: input.attachments?.[0]?.base64 ?? null,
        nextAttemptAt: new Date(Date.now() + Math.min(cfg.intervalSec, 15) * 1000),
      },
    });
    queued++;
  }
  return queued;
}
