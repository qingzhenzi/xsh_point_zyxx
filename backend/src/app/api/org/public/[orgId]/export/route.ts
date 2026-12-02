import fs from "node:fs/promises";
import path from "node:path";
import { prisma } from "@/lib/prisma";
import { guardPublic } from "@/lib/ratelimit";
import { publicAccessGuard, isOrgAuthenticatedUser } from "@/lib/publicToken";
import { ok, fail, handleError } from "@/lib/response";
import { getSetting } from "@/lib/settings";
import { uploadRoot } from "@/lib/storage";
import { renderXlsx, type ExportBundle, type ExportTable } from "@/lib/export";
import { NextResponse } from "next/server";

/**
 * 公示页 XLSX 导出（免登录，需 public token）：
 * - 服务器**定期缓存**一整份表格（不支持访客自选时间范围），减轻实时聚合压力
 * - 缓存文件位于 uploads/public-export/{orgId}.xlsx；超过设置 public_export_hours（默认 24 小时）后
 *   下次访客下载时才重新生成（单飞：并发请求共享同一次生成，避免击穿）
 * - 内容为「公开可见数据」的隐私安全子集：成员（仅姓名/分组/积分，不含手机邮箱）、
 *   积分流水（仅启用记录）、时段、积分/工作模板、分组、公告；不含组织用户绑定（邮箱）与附件
 * - ?meta=1 返回缓存元信息（生成时间/大小），不触发生成
 */

const CACHE_SUBDIR = "public-export";
const TABLE_CAP = 200_000;
const TTL_FALLBACK_HOURS = 24;

/** 生成中的单飞标记：并发访客共享同一次生成 */
const inflight = new Map<string, Promise<{ buf: Buffer; generatedAt: number }>>();

const iso = (d: Date) => d.toISOString().replace("T", " ").slice(0, 19);

async function ttlMs(): Promise<number> {
  const v = Number(await getSetting("public_export_hours"));
  const hours = Number.isFinite(v) && v >= 1 ? Math.min(v, 168) : TTL_FALLBACK_HOURS;
  return hours * 3600_000;
}

function cachePath(orgId: string) {
  return path.join(uploadRoot(), CACHE_SUBDIR, `${orgId}.xlsx`);
}

async function statCache(orgId: string): Promise<{ generatedAt: number; sizeBytes: number } | null> {
  try {
    const st = await fs.stat(cachePath(orgId));
    return { generatedAt: st.mtimeMs, sizeBytes: st.size };
  } catch {
    return null;
  }
}

/** 组装「公开数据」工作簿（隐私安全子集；中文 key 直接作为表头） */
async function buildPublicXlsx(orgId: string, orgName: string): Promise<Buffer> {
  const [members, groupMembers, slots, tpls, works, groups, logs, earnedAgg, spentAgg, alerts] = await Promise.all([
    prisma.orgMember.findMany({
      where: { orgId, active: true },
      include: { point: { select: { point: true } } },
      orderBy: { createdAt: "asc" },
      take: TABLE_CAP,
    }),
    prisma.groupMember.findMany({
      where: { orgId, orgMember: { active: true } },
      include: { groupPreset: { select: { name: true } }, workTemplate: { select: { name: true } } },
      take: TABLE_CAP,
    }),
    prisma.timeSlot.findMany({ where: { orgId, active: true }, orderBy: { sort: "asc" }, take: TABLE_CAP }),
    prisma.pointTemplate.findMany({
      where: { orgId, active: true },
      include: { workTemplate: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
      take: TABLE_CAP,
    }),
    prisma.workTemplate.findMany({ where: { orgId, active: true }, orderBy: { createdAt: "asc" }, take: TABLE_CAP }),
    prisma.groupPreset.findMany({ where: { orgId, active: true }, orderBy: { createdAt: "asc" }, take: TABLE_CAP }),
    prisma.pointLog.findMany({
      // 归档成员不计入公示导出（与统计/排行/流水口径一致）
      where: { orgId, active: true, orgMember: { active: true } },
      include: {
        orgMember: { select: { name: true } },
        pointTemplate: { select: { name: true } },
        timeSlot: { select: { name: true } },
      },
      orderBy: { createdAt: "asc" },
      take: TABLE_CAP,
    }),
    // 累计获得/扣除：启用流水的正负分汇总
    prisma.pointLog.groupBy({
      by: ["orgMemberId"],
      where: { orgId, active: true, orgMember: { active: true }, point: { gt: 0 } },
      _sum: { point: true },
    }),
    prisma.pointLog.groupBy({
      by: ["orgMemberId"],
      where: { orgId, active: true, orgMember: { active: true }, point: { lt: 0 } },
      _sum: { point: true },
    }),
    prisma.alert.findMany({ where: { orgId, active: true }, orderBy: { createdAt: "desc" }, take: TABLE_CAP }),
  ]);

  const earned = new Map(earnedAgg.map((g) => [g.orgMemberId, g._sum.point ?? 0]));
  const spent = new Map(spentAgg.map((g) => [g.orgMemberId, Math.abs(g._sum.point ?? 0)]));

  // 成员 → 分组（含组内工作）：如「一组(保洁)、二组(巡逻)」
  const groupsByMember = new Map<string, string[]>();
  for (const gm of groupMembers) {
    const label = gm.workTemplate ? `${gm.groupPreset.name}(${gm.workTemplate.name})` : gm.groupPreset.name;
    const arr = groupsByMember.get(gm.orgMemberId) ?? [];
    arr.push(label);
    groupsByMember.set(gm.orgMemberId, arr);
  }

  const now = new Date();
  const tables: ExportTable[] = [
    {
      name: "org_info",
      title: "组织信息",
      rows: [
        {
          组织名称: orgName,
          描述: (await prisma.org.findUnique({ where: { id: orgId }, select: { description: true } }))?.description ?? "",
          导出时间: iso(now),
          数据说明: "服务器定期生成的缓存表格；仅含启用中的公开数据（积分流水仅启用记录）；不含成员联系方式、系统用户与附件",
        },
      ],
    },
    {
      name: "members",
      title: "成员",
      rows: members.map((m) => ({
        memberName: m.name,
        groupName: (groupsByMember.get(m.id) ?? []).join("、"),
        balance: m.point?.point ?? 0,
        earned: earned.get(m.id) ?? 0,
        spent: spent.get(m.id) ?? 0,
        createdAt: iso(m.createdAt),
      })),
    },
    {
      name: "point_logs",
      title: "积分流水",
      rows: logs.map((l) => ({
        createdAt: iso(l.createdAt),
        memberName: l.orgMember.name,
        point: l.point,
        templateName: l.pointTemplate?.name ?? "",
        slotName: l.timeSlot?.name ?? "",
        note: l.note ?? "",
      })),
    },
    {
      name: "time_slots",
      title: "时段",
      rows: slots.map((s) => ({ name: s.name, startTime: s.startTime ?? "", endTime: s.endTime ?? "", sort: s.sort })),
    },
    {
      name: "point_templates",
      title: "积分模板",
      rows: tpls.map((t) => ({
        name: t.name,
        point: t.point,
        minPoint: t.minPoint ?? "",
        maxPoint: t.maxPoint ?? "",
        workTemplateName: t.workTemplate?.name ?? "",
      })),
    },
    {
      name: "work_templates",
      title: "工作模板",
      rows: works.map((w) => ({ name: w.name, description: w.description ?? "" })),
    },
    {
      name: "groups",
      title: "分组",
      rows: groups.map((g) => ({ name: g.name, description: g.description ?? "" })),
    },
    {
      name: "notices",
      title: "公告",
      rows: alerts.map((a) => ({ content: a.content, createdAt: iso(a.createdAt) })),
    },
  ];

  const bundle: ExportBundle = {
    meta: {
      exportedAt: now.toISOString(),
      scope: "public",
      orgId,
      orgName,
      range: { start: null, end: null },
      includeArchived: false,
      counts: Object.fromEntries(tables.map((t) => [t.name, t.rows.length])),
    },
    tables,
  };
  return renderXlsx(bundle);
}

/** 命中缓存直接读文件；过期则单飞重新生成并落盘 */
async function ensureFreshXlsx(orgId: string, orgName: string): Promise<{ buf: Buffer; generatedAt: number }> {
  const ttl = await ttlMs();
  const cached = await statCache(orgId);
  if (cached && Date.now() - cached.generatedAt < ttl) {
    return { buf: await fs.readFile(cachePath(orgId)), generatedAt: cached.generatedAt };
  }
  const pending = inflight.get(orgId);
  if (pending) return pending;
  const task = (async () => {
    const buf = await buildPublicXlsx(orgId, orgName);
    await fs.mkdir(path.dirname(cachePath(orgId)), { recursive: true });
    await fs.writeFile(cachePath(orgId), buf);
    return { buf, generatedAt: Date.now() };
  })().finally(() => inflight.delete(orgId));
  inflight.set(orgId, task);
  return task;
}

export async function GET(req: Request, { params }: { params: Promise<{ orgId: string }> }) {
  try {
    const blocked = await guardPublic(req);
    if (blocked) return blocked;
    const { orgId } = await params;
    const memberPass = await isOrgAuthenticatedUser(orgId);
    const gated = memberPass ? null : await publicAccessGuard(req, orgId);
    if (gated) return gated;
    const org = await prisma.org.findUnique({
      where: { id: orgId },
      select: { name: true, active: true, publicStats: true },
    });
    if (!org || !org.active || (!org.publicStats && !memberPass)) return fail("该组织未公开分析页", 404);

    // 元信息查询：只 stat 缓存文件，不触发生成
    if (new URL(req.url).searchParams.get("meta")) {
      const cached = await statCache(orgId);
      return ok({
        generatedAt: cached ? new Date(cached.generatedAt).toISOString() : null,
        sizeBytes: cached?.sizeBytes ?? null,
        ttlHours: Math.round((await ttlMs()) / 3600_000),
      });
    }

    const { buf, generatedAt } = await ensureFreshXlsx(orgId, org.name);
    // 文件名：组织名_公示表格_YYYYMMDD-HHmm.xlsx（RFC 5987 编码中文）
    const d = new Date(generatedAt);
    const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}`;
    const name = `${org.name}_公示表格_${stamp}.xlsx`;
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="export-${stamp}.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return handleError(e, "org/public/[orgId]/export");
  }
}
