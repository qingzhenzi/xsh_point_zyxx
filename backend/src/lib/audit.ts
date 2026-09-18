import type { Prisma } from "@prisma/client";
import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { prisma } from "./prisma";
import { metaFromHeaders, type RequestMeta } from "./request-context";

/** 操作人：用户操作（携带登录用户 id + 姓名快照） */
export function userOperator(user: { id: string; name?: string | null }) {
  return { operatorType: "user" as const, operatorUserId: user.id, operatorName: user.name ?? null };
}

/** 操作人：系统执行（定时任务调度等） */
export const SYSTEM_OPERATOR = { operatorType: "system" as const, operatorUserId: null, operatorName: "系统" };

export type AuditArgs = {
  orgId?: string | null;
  scope: string;
  action: string;
  targetType: string;
  targetId: string;
  targetLabel?: string | null;
  detail?: Prisma.InputJsonValue | null;
  /** 覆盖自动探测的请求上下文（未登录路由用，如密码重置） */
  ctx?: RequestMeta | null;
} & ({ operatorType: "user"; operatorUserId?: string | null; operatorName?: string | null } | { operatorType: "system" });

/**
 * 确保操作主体存在（同 userId|ip|UA|clientId 环境去重复用），返回主体 id。
 * 已存在则刷新 lastSeenAt 和姓名快照（改名后旧主体也会更新）。
 */
async function ensureActor(
  operatorUserId: string | null,
  operatorName: string | null,
  meta: RequestMeta
): Promise<string | null> {
  const key = createHash("sha1")
    .update([operatorUserId ?? "-", meta.ip ?? "-", meta.userAgent ?? "-", meta.clientId ?? "-"].join("|"))
    .digest("hex");
  const data = {
    userId: operatorUserId,
    name: operatorName ?? "未知",
    ip: meta.ip,
    userAgent: meta.userAgent,
    browser: meta.browser,
    os: meta.os,
    device: meta.device,
    clientId: meta.clientId,
    referer: meta.referer,
  };
  const existing = await prisma.auditActor.findUnique({ where: { actorKey: key }, select: { id: true } });
  if (existing) {
    await prisma.auditActor.update({ where: { id: existing.id }, data: { lastSeenAt: new Date(), name: data.name } });
    return existing.id;
  }
  const created = await prisma.auditActor.create({ data: { actorKey: key, lastSeenAt: new Date(), ...data } });
  return created.id;
}

/** 组织端 IP 打码：IPv4 去掉后两段；IPv6 把最后一个非空段替换为 * */
export function maskIp(ip: string): string {
  if (ip.includes(".")) {
    const p = ip.split(".");
    if (p.length === 4) return `${p[0]}.${p[1]}.*.*`;
    return ip;
  }
  return ip.replace(/[^:]+$/, "*");
}

/**
 * 返回 IP 展示函数：superadmin 永远看全量；
 * 组织端受系统配置 audit_ip_mask_org 控制（=1 时打码，默认不打码）。
 */
export async function resolveIpView(isSuperadmin: boolean): Promise<(ip: string | null) => string | null> {
  if (isSuperadmin) return (ip) => ip;
  const { getSetting } = await import("@/lib/settings");
  const cfg = await getSetting("audit_ip_mask_org");
  if (cfg !== "1") return (ip) => ip;
  return (ip) => (ip ? maskIp(ip) : null);
}

/**
 * 记录审计日志（旁路写入：失败仅打印，不影响主流程；
 * 始终用全局 prisma 而非事务客户端，避免写审计失败毒化事务）。
 * 必须在主操作成功之后调用。
 */
export async function recordAudit(args: AuditArgs) {
  try {
    // 操作主体：优先显式 ctx（未登录路由），否则直接在请求作用域内读 headers；
    // 非 HTTP 环境（定时任务等）headers() 会抛错 → 捕获后不绑定主体
    let meta: RequestMeta | null;
    if (args.ctx !== undefined) meta = args.ctx;
    else {
      try {
        meta = metaFromHeaders(await headers());
      } catch {
        meta = null;
      }
    }
    const operatorActorId =
      meta && args.operatorType === "user"
        ? await ensureActor(("operatorUserId" in args ? args.operatorUserId : null) ?? null, ("operatorName" in args ? args.operatorName : null) ?? null, meta)
        : null;

    const createdLog = await prisma.auditLog.create({
      data: {
        orgId: args.orgId ?? null,
        scope: args.scope,
        action: args.action,
        targetType: args.targetType,
        targetId: args.targetId,
        targetLabel: args.targetLabel ?? null,
        operatorType: args.operatorType,
        operatorUserId: ("operatorUserId" in args ? args.operatorUserId : null) ?? null,
        operatorName: ("operatorName" in args ? args.operatorName : null) ?? null,
        operatorActorId,
        detail: (args.detail ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
    // 变动报告：向订阅了 report 类别的“实时模式”投递目标旁路入队（异步，不阻塞、不抛错）
    const { maybeEnqueueRealtimeReport } = await import("@/lib/report");
    void maybeEnqueueRealtimeReport(createdLog);
  } catch (e) {
    console.error("[audit] 写入失败:", e);
  }
}

/** 把变更摘要压缩成简洁对象（去掉 undefined/过长字符串） */
export function briefDetail(input: Record<string, unknown>): Prisma.InputJsonValue {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined) continue;
    if (typeof v === "string" && v.length > 200) out[k] = v.slice(0, 200) + "…";
    else out[k] = v;
  }
  return out as Prisma.InputJsonValue;
}
