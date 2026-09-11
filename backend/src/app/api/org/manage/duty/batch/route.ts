import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, fail, handleError } from "@/lib/response";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const createSchema = z.object({
  orgId: z.string().min(1),
  timeSlotId: z.string().optional().nullable(),
  pointTemplateId: z.string().optional().nullable(),
  workTemplateId: z.string().optional().nullable(),
  note: z.string().max(200).optional().nullable(),
});

const batchSchema = createSchema.extend({
  dates: z.array(z.string().regex(DATE_RE)).min(1).max(62),
  orgUserIds: z.array(z.string().min(1)).max(100).optional(),
  /** 按组编排：组内 active 成员展开（与 orgUserIds 合并去重） */
  groupIds: z.array(z.string().min(1)).max(20).optional(),
  /** 多时段：与 timeSlotId 二选一；都不传 = 全天 */
  timeSlotIds: z.array(z.string().min(1)).max(10).optional(),
});

/** 校验编排引用的子资源都属于本组织且可用 */
async function validateRefs(orgId: string, refs: { timeSlotId?: string | null; orgUserId?: string; pointTemplateId?: string | null; workTemplateId?: string | null }) {
  if (refs.orgUserId) {
    const u = await prisma.orgUser.findFirst({ where: { id: refs.orgUserId, orgId } });
    if (!u) return "值日成员不存在";
    if (!u.active) return "值日成员已归档";
  }
  if (refs.timeSlotId) {
    const s = await prisma.timeSlot.findFirst({ where: { id: refs.timeSlotId, orgId } });
    if (!s) return "时段不存在";
  }
  if (refs.pointTemplateId) {
    const t = await prisma.pointTemplate.findFirst({ where: { id: refs.pointTemplateId, orgId } });
    if (!t) return "积分模板不存在";
    if (!t.active) return "积分模板已归档";
  }
  if (refs.workTemplateId) {
    const w = await prisma.workTemplate.findFirst({ where: { id: refs.workTemplateId, orgId } });
    if (!w) return "工作模板不存在";
  }
  return null;
}

function cleanRefs(rest: { timeSlotId?: string | null; pointTemplateId?: string | null; workTemplateId?: string | null; note?: string | null }) {
  return {
    ...(rest.timeSlotId ? { timeSlotId: rest.timeSlotId } : {}),
    ...(rest.pointTemplateId ? { pointTemplateId: rest.pointTemplateId } : {}),
    ...(rest.workTemplateId ? { workTemplateId: rest.workTemplateId } : {}),
    ...(rest.note ? { note: rest.note } : {}),
  };
}

/**
 * POST /org/manage/duty/batch 批量编排：日期 × 成员 笛卡尔积创建，
 * 已存在同 日+时段+成员 的待完成安排时自动跳过。
 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const body = await req.json().catch(() => null);
    const parsed = batchSchema.safeParse(body);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "参数错误");
    const { orgId, dates, orgUserIds, groupIds, timeSlotIds, timeSlotId, ...rest } = parsed.data;
    if (!(await canManageOrg(auth.user, orgId))) return fail("无权操作该组织", 403);

    // 成员 = 手选 ∪ 组内 active 成员（去重），并逐个校验
    const memberIds = new Set(orgUserIds ?? []);
    for (const gid of groupIds ?? []) {
      const g = await prisma.groupPreset.findFirst({ where: { id: gid, orgId } });
      if (!g) return fail("组不存在", 404);
      const ms = await prisma.groupMember.findMany({ where: { groupId: gid, orgUser: { active: true } }, select: { orgUserId: true } });
      ms.forEach((m) => memberIds.add(m.orgUserId));
    }
    if (!memberIds.size) return fail("请选择值日成员或组");

    const slotIds = timeSlotIds?.length ? timeSlotIds : timeSlotId ? [timeSlotId] : [null as string | null];
    for (const uid of memberIds) {
      const err = await validateRefs(orgId, { orgUserId: uid, ...rest });
      if (err) return fail(`${err}（成员 ${uid}）`, 404);
    }
    for (const sid of slotIds) {
      if (sid) {
        const s = await prisma.timeSlot.findFirst({ where: { id: sid, orgId } });
        if (!s) return fail("时段不存在", 404);
      }
    }

    // 已有 pending 安排用于查重
    const existing = await prisma.dutyPlan.findMany({
      where: { orgId, date: { in: dates }, status: "pending" },
      select: { date: true, timeSlotId: true, orgUserId: true },
    });
    const existSet = new Set(existing.map((e) => `${e.date}|${e.timeSlotId ?? ""}|${e.orgUserId}`));

    const all = dates.length * memberIds.size * slotIds.length;
    const data = [];
    for (const date of dates) {
      for (const orgUserId of memberIds) {
        for (const sid of slotIds) {
          if (existSet.has(`${date}|${sid ?? ""}|${orgUserId}`)) continue;
          data.push({ orgId, date, orgUserId, actualUserId: orgUserId, ...(sid ? { timeSlotId: sid } : {}), ...cleanRefs(rest) });
        }
      }
    }
    const created = data.length ? (await prisma.dutyPlan.createMany({ data })).count : 0;

    return ok({ created, skipped: all - data.length });
  } catch (e) {
    return handleError(e, "org/manage/duty/batch");
  }
}
