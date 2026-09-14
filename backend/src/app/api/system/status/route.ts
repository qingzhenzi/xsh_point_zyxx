import os from "node:os";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import { metricsSnapshot } from "@/lib/metrics";

/**
 * 系统状态总览（仅超管）：
 * - runtime：运行时长/启动时间/Node 版本/平台/CPU/内存（实时，零成本）
 * - requests / logins：进程内计数（重启清零；登录历史累计见 stats.loginAudit）
 * - stats：库内数据统计（60s 进程内缓存，面板频繁刷新不打库）
 */

const CACHE_TTL = 60_000;
let cache: { at: number; data: Record<string, number> } | null = null;

async function dbStats() {
  if (cache && Date.now() - cache.at < CACHE_TTL) return cache.data;
  const [
    users,
    activeUsers,
    orgs,
    activeOrgs,
    orgMembers,
    activeOrgMembers,
    pointLogs,
    activePointLogs,
    schedules,
    auditLogs,
    loginAudit,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { active: true } }),
    prisma.org.count(),
    prisma.org.count({ where: { active: true } }),
    prisma.orgMember.count(),
    prisma.orgMember.count({ where: { active: true } }),
    prisma.pointLog.count(),
    prisma.pointLog.count({ where: { active: true } }),
    prisma.schedule.count(),
    prisma.auditLog.count(),
    prisma.auditLog.count({ where: { scope: "auth" } }),
  ]);
  const data = {
    users,
    activeUsers,
    orgs,
    activeOrgs,
    orgMembers,
    activeOrgMembers,
    pointLogs,
    activePointLogs,
    schedules,
    auditLogs,
    loginAudit,
  };
  cache = { at: Date.now(), data };
  return data;
}

export async function GET() {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    if (auth.user.prems !== "superadmin") return fail("仅超级管理员可查看系统状态", 403);

    const m = metricsSnapshot();
    const mem = process.memoryUsage();
    const stats = await dbStats();

    return ok({
      runtime: {
        uptimeSec: m.uptimeSec,
        startedAt: m.startedAt,
        nodeVersion: process.version,
        platform: `${os.platform()} ${os.arch()}`,
        cpuCount: os.cpus().length,
        loadavg: os.loadavg().map((v) => Number(v.toFixed(2))),
        memory: {
          rssMB: Math.round(mem.rss / 1048576),
          heapUsedMB: Math.round(mem.heapUsed / 1048576),
          totalMB: Math.round(os.totalmem() / 1048576),
          freeMB: Math.round(os.freemem() / 1048576),
        },
      },
      requests: m.requests,
      logins: m.logins,
      stats,
    });
  } catch (e) {
    return handleError(e, "system/status");
  }
}
