import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { ok, fail, handleError } from "@/lib/response";
import { buildPointLogWhere } from "@/lib/point";

/** 组织流水分析：一次拉取筛选范围内流水精简字段，服务端聚合出排行/透视/构成/趋势 */

interface Bucket {
  plus: number;
  minus: number;
  net: number;
  count: number;
}
const emptyBucket = (): Bucket => ({ plus: 0, minus: 0, net: 0, count: 0 });
function acc(b: Bucket, point: number) {
  b.count += 1;
  if (point > 0) b.plus += point;
  else if (point < 0) b.minus += point;
  b.net += point;
}

export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);
    if (!(await canReadOrg(auth.user, orgId, ["org.stats.view"]))) return fail("无权操作该组织", 403);

    // 归档成员不参与统计（排行/汇总/构成/趋势均排除其流水，与归档语义「归档后不参与统计与列表」一致）
    const where = { ...buildPointLogWhere(searchParams), orgMember: { active: true } };

    const logs = await prisma.pointLog.findMany({
      where,
      select: {
        orgMemberId: true,
        point: true,
        pointTemplateId: true,
        timeSlotId: true,
        createdAt: true,
        orgMember: { select: { name: true } },
        pointTemplate: { select: { name: true } },
        timeSlot: { select: { name: true } },
      },
    });

    // ===== 汇总 =====
    const summary = emptyBucket();
    const memberSet = new Set<string>();
    for (const l of logs) {
      acc(summary, l.point);
      memberSet.add(l.orgMemberId);
    }
    summary.count = logs.length;

    // ===== 成员维度（排行 + 透视表行）=====
    const memberMap = new Map<string, { id: string; name: string; bucket: Bucket; byTemplate: Map<string, number> }>();
    const templateMap = new Map<string, { id: string; name: string; bucket: Bucket }>();
    const slotMap = new Map<string, { id: string | null; name: string; bucket: Bucket }>();
    const trendMap = new Map<string, Bucket>();

    // 趋势粒度：跨度 > 62 天按月，否则按日
    let first = new Date();
    let last = new Date(0);
    for (const l of logs) {
      if (l.createdAt < first) first = l.createdAt;
      if (l.createdAt > last) last = l.createdAt;
    }
    const spanDays = logs.length ? (last.getTime() - first.getTime()) / 86400000 : 0;
    const byMonth = spanDays > 62;
    const trendKey = (d: Date) => (byMonth ? d.toISOString().slice(0, 7) : d.toISOString().slice(0, 10));

    for (const l of logs) {
      // 成员
      let m = memberMap.get(l.orgMemberId);
      if (!m) {
        m = { id: l.orgMemberId, name: l.orgMember.name, bucket: emptyBucket(), byTemplate: new Map() };
        memberMap.set(l.orgMemberId, m);
      }
      acc(m.bucket, l.point);
      if (l.pointTemplateId) m.byTemplate.set(l.pointTemplateId, (m.byTemplate.get(l.pointTemplateId) ?? 0) + l.point);

      // 模板
      if (l.pointTemplateId) {
        let t = templateMap.get(l.pointTemplateId);
        if (!t) {
          t = { id: l.pointTemplateId, name: l.pointTemplate?.name ?? "未知模板", bucket: emptyBucket() };
          templateMap.set(l.pointTemplateId, t);
        }
        acc(t.bucket, l.point);
      }

      // 时段（含未标记）
      const slotId = l.timeSlotId ?? null;
      let s = slotMap.get(slotId ?? "__none__");
      if (!s) {
        s = { id: slotId, name: l.timeSlot?.name ?? "未标记时段", bucket: emptyBucket() };
        slotMap.set(slotId ?? "__none__", s);
      }
      acc(s.bucket, l.point);

      // 趋势
      const tk = trendKey(l.createdAt);
      const tb = trendMap.get(tk) ?? emptyBucket();
      acc(tb, l.point);
      trendMap.set(tk, tb);
    }

    const members = [...memberMap.values()]
      .map((m) => ({ ...m.bucket, id: m.id, name: m.name, byTemplate: Object.fromEntries(m.byTemplate) }))
      .sort((a, b) => b.net - a.net);
    const templates = [...templateMap.values()].map((t) => ({ ...t.bucket, ...t })).sort((a, b) => Math.abs(b.net) - Math.abs(a.net));
    const slots = [...slotMap.values()].map((s) => ({ ...s.bucket, ...s })).sort((a, b) => b.net - a.net);
    const trend = [...trendMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => ({ bucket: k, ...v }));

    return ok({
      summary: { ...summary, memberCount: memberSet.size },
      members,
      templates,
      slots,
      trend,
      trendInterval: byMonth ? "month" : "day",
    });
  } catch (e) {
    return handleError(e, "org/manage/point/analyze");
  }
}
