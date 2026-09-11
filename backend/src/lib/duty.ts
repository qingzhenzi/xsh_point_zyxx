import { prisma } from "@/lib/prisma";

/** 未来实例生成天数（含今天） */
const HORIZON_DAYS = 14;

/**
 * 每个 org 一把进程内异步锁：避免并发请求同时触发 ensure 造成重复生成。
 * （Next.js dev/单实例部署下为单进程，Map 锁足够）
 */
const locks = new Map<string, Promise<void>>();

function localDateStr(d: Date) {
  return d.toLocaleDateString("sv-SE"); // YYYY-MM-DD（本地时区）
}

/** 规则解析成员：成员规则取本人（在册才生成）；组规则取组内 active 成员（去重，组员变动自动跟随） */
function ruleMemberIds(r: {
  orgUserId: string | null;
  groupId: string | null;
  orgUser?: { active: boolean } | null;
  group?: { groupMembers?: { orgUser: { id: string; active: boolean } }[] } | null;
}): string[] {
  if (r.orgUserId) return r.orgUser?.active ? [r.orgUserId] : [];
  const ids = (r.group?.groupMembers ?? []).map((m) => m.orgUser).filter((u) => u.active).map((u) => u.id);
  return [...new Set(ids)];
}

/**
 * 值日物化：
 * 1. 过期物化 —— pending 且日期已过 → expired（记录到实际执行人名下，plan id 保留可溯源）
 * 2. 滚动生成 —— 把 active 周规则展开为未来 N 天的 DutyPlan 实例（含今天）；
 *    组规则展开为组内每个在册成员一条；已存在同 日+时段+成员 的实例（含 skipped/done/expired）则跳过
 */
export async function ensureDuty(orgId: string) {
  const prev = locks.get(orgId);
  const task = (prev ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      const today = localDateStr(new Date());

      // 1. 过期物化
      await prisma.dutyPlan.updateMany({
        where: { orgId, status: "pending", date: { lt: today } },
        data: { status: "expired", expiredAt: new Date() },
      });

      // 2. 滚动生成
      const rules = await prisma.dutyRule.findMany({
        where: { orgId, active: true },
        include: {
          orgUser: { select: { active: true } },
          group: { include: { groupMembers: { include: { orgUser: { select: { id: true, active: true } } } } } },
        },
      });
      if (!rules.length) return;
      const horizon = localDateStr(new Date(Date.now() + HORIZON_DAYS * 864e5));

      const exist = await prisma.dutyPlan.findMany({
        where: { orgId, date: { gte: today, lte: horizon } },
        select: { date: true, timeSlotId: true, orgUserId: true },
      });
      const existSet = new Set(exist.map((e) => `${e.date}|${e.timeSlotId ?? ""}|${e.orgUserId}`));

      const byWeekday = new Map<number, typeof rules>();
      for (const r of rules) {
        const arr = byWeekday.get(r.weekday) ?? [];
        arr.push(r);
        byWeekday.set(r.weekday, arr);
      }

      const data = [];
      for (let i = 0; i < HORIZON_DAYS; i++) {
        const d = new Date(Date.now() + i * 864e5);
        const date = localDateStr(d);
        for (const r of byWeekday.get(d.getDay()) ?? []) {
          for (const orgUserId of ruleMemberIds(r)) {
            if (existSet.has(`${date}|${r.timeSlotId ?? ""}|${orgUserId}`)) continue;
            data.push({
              orgId,
              date,
              ruleId: r.id,
              orgUserId,
              actualUserId: orgUserId,
              ...(r.timeSlotId ? { timeSlotId: r.timeSlotId } : {}),
              ...(r.pointTemplateId ? { pointTemplateId: r.pointTemplateId } : {}),
              ...(r.workTemplateId ? { workTemplateId: r.workTemplateId } : {}),
              ...(r.note ? { note: r.note } : {}),
            });
          }
        }
      }
      if (data.length) await prisma.dutyPlan.createMany({ data });
    });
  locks.set(orgId, task);
  try {
    await task;
  } finally {
    if (locks.get(orgId) === task) locks.delete(orgId);
  }
}
