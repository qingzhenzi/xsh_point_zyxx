import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { ok, fail, handleError } from "@/lib/response";
import { getAttendanceContext } from "@/lib/attendance";

/**
 * 打卡流水（事件流）：
 * - scope=mine   我的代打卡历史（需 member.attendance.proxy / 管理类权限）：operatorUserId=本人 且 proxy=true 的打卡事件
 * - scope=all    全员打卡流水 + 成员统计（需 org.attendance.manage / org.attendance.review）
 * 通用参数：start/end（yyyy-MM-dd，按记录归属日过滤）、orgMemberId、action=in|out、page/pageSize
 * 返回 events（含成员/时段/代打人/备注/批量标注）+ total + stats
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少 orgId", 400);
    const scope = searchParams.get("scope") === "all" ? "all" : "mine";

    // scope=mine：代打卡者查看自己代打的历史；scope=all：考勤管理/审核
    const rd = await canReadOrg(auth.user, orgId, scope === "all"
      ? ["org.attendance.manage", "org.attendance.review"]
      : ["member.attendance.proxy", "org.attendance.manage", "org.attendance.review"]);
    if (!rd) return fail(scope === "all" ? "无权查看全员打卡流水" : "无权查看代打卡记录", 403);

    const page = Math.max(1, Number(searchParams.get("page")) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(searchParams.get("pageSize")) || 20));
    const action = searchParams.get("action") === "in" || searchParams.get("action") === "out" ? searchParams.get("action")! : undefined;
    const orgMemberId = searchParams.get("orgMemberId") || undefined;
    let start = searchParams.get("start") || "";
    let end = searchParams.get("end") || "";
    if (!start || !end) {
      const { tz } = await getAttendanceContext(orgId);
      // 缺省本月（按北京时区）
      const now = new Date(Date.now() + 8 * 3600e3);
      const ym = now.toISOString().slice(0, 7);
      start = start || `${ym}-01`;
      end = end || new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
      void tz;
    }

    const recordWhere = {
      is: {
        orgId,
        active: true,
        date: { gte: start, lte: end },
        ...(orgMemberId ? { orgMemberId } : {}),
      },
    };
    const baseWhere = {
      orgId,
      type: action ? (action === "in" ? "clock_in" : "clock_out") : { in: ["clock_in", "clock_out"] },
      record: recordWhere,
      ...(scope === "mine" ? { operatorUserId: auth.user.id, proxy: true } : {}),
    };

    const total = await prisma.attendanceEvent.count({ where: baseWhere });
    const events = await prisma.attendanceEvent.findMany({
      where: baseWhere,
      orderBy: [{ createdAt: "desc" }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true, type: true, content: true, proxy: true, createdAt: true,
        operatorName: true, operatorUserId: true,
        record: {
          select: {
            id: true, date: true, status: true, clockInAt: true, clockOutAt: true,
            orgMember: { select: { id: true, name: true } },
            timeSlot: { select: { name: true } },
          },
        },
      },
    });

    // 批量标注：同一操作者、同一归属日、相邻事件间隔 ≤3 秒 = 一次批量操作（循环落库可能跨秒，用时间窗口）
    const sorted = [...events].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const batchIds = new Set<string>();
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        if (sorted[j].createdAt.getTime() - sorted[i].createdAt.getTime() > 3000) break;
        if (sorted[i].operatorUserId && sorted[i].operatorUserId === sorted[j].operatorUserId && sorted[i].record.date === sorted[j].record.date) {
          batchIds.add(sorted[i].id);
          batchIds.add(sorted[j].id);
        }
      }
    }

    const items = events.map((ev) => ({
      id: ev.id,
      action: ev.type === "clock_in" ? "in" : "out",
      note: ev.content?.trim() || "",
      proxy: ev.proxy,
      operatorName: ev.operatorName || "",
      at: ev.createdAt.toISOString(),
      batch: batchIds.has(ev.id),
      recordId: ev.record.id,
      memberId: ev.record.orgMember?.id ?? "",
      memberName: ev.record.orgMember?.name ?? "?",
      date: ev.record.date,
      status: ev.record.status,
      slotName: ev.record.timeSlot?.name ?? "",
    }));

    // 统计：scope=all 按成员聚合出勤天数/打卡次数/代打次数；scope=mine 汇总自己的代打
    let stats: unknown = null;
    const statEvents = await prisma.attendanceEvent.findMany({
      where: { ...baseWhere, ...(scope === "mine" ? {} : {}) },
      select: {
        type: true, proxy: true, createdAt: true, operatorName: true,
        record: { select: { date: true, orgMemberId: true, orgMember: { select: { id: true, name: true } } } },
      },
    });
    if (scope === "all") {
      const byMember = new Map<string, { name: string; days: Set<string>; clocks: number; proxied: number; lastAt: string }>();
      for (const ev of statEvents) {
        const m = ev.record.orgMember;
        if (!m) continue;
        const s = byMember.get(m.id) ?? { name: m.name, days: new Set<string>(), clocks: 0, proxied: 0, lastAt: "" };
        if (ev.type === "clock_in") s.days.add(ev.record.date);
        s.clocks++;
        if (ev.proxy) s.proxied++;
        const iso = ev.createdAt.toISOString();
        if (iso > s.lastAt) s.lastAt = iso;
        byMember.set(m.id, s);
      }
      stats = {
        members: [...byMember.entries()]
          .map(([id, s]) => ({ id, name: s.name, attendDays: s.days.size, clocks: s.clocks, proxied: s.proxied, lastAt: s.lastAt }))
          .sort((a, b) => b.attendDays - a.attendDays || b.proxied - a.proxied),
      };
    } else {
      const memberSet = new Set<string>();
      let lastAt = "";
      for (const ev of statEvents) {
        if (ev.record.orgMemberId) memberSet.add(ev.record.orgMemberId);
        const iso = ev.createdAt.toISOString();
        if (iso > lastAt) lastAt = iso;
      }
      stats = { total: statEvents.length, members: memberSet.size, lastAt };
    }

    return ok({ scope, start, end, page, pageSize, total, events: items, stats });
  } catch (e) {
    return handleError(e, "org/attendance/event-log");
  }
}
