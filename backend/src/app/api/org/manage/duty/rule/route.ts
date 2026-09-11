import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, fail, handleError } from "@/lib/response";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";

const createSchema = z.object({
  orgId: z.string().min(1),
  /** 星期几：0=周日 1=周一 … 6=周六 */
  weekday: z.number().int().min(0).max(6),
  timeSlotId: z.string().optional().nullable(),
  /** 成员 / 组 二选一 */
  orgUserId: z.string().optional().nullable(),
  groupId: z.string().optional().nullable(),
  pointTemplateId: z.string().optional().nullable(),
  workTemplateId: z.string().optional().nullable(),
  note: z.string().max(200).optional().nullable(),
});

async function validateRefs(orgId: string, refs: { orgUserId?: string | null; groupId?: string | null; timeSlotId?: string | null; pointTemplateId?: string | null; workTemplateId?: string | null }) {
  if (refs.orgUserId) {
    const u = await prisma.orgUser.findFirst({ where: { id: refs.orgUserId, orgId } });
    if (!u) return "值日成员不存在";
    if (!u.active) return "值日成员已归档，请先恢复";
  }
  if (refs.groupId) {
    const g = await prisma.groupPreset.findFirst({ where: { id: refs.groupId, orgId } });
    if (!g) return "组不存在";
    const activeCount = await prisma.groupMember.count({ where: { groupId: refs.groupId, orgUser: { active: true } } });
    if (!activeCount) return "组内暂无在册成员，无法按组编排";
  }
  if (!refs.orgUserId && !refs.groupId) return "请选择值日成员或组";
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

const ruleInclude = {
  orgUser: { select: { id: true, name: true, active: true } },
  group: { select: { id: true, name: true } },
  timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
  pointTemplate: { select: { id: true, name: true, point: true } },
  workTemplate: { select: { id: true, name: true } },
};

/** GET /org/manage/duty/rule?orgId= 每周默认编排规则列表 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const orgId = new URL(req.url).searchParams.get("orgId") ?? "";
    if (!orgId) return fail("缺少 orgId");
    if (!(await canManageOrg(auth.user, orgId))) return fail("无权操作该组织", 403);

    const rules = await prisma.dutyRule.findMany({
      where: { orgId },
      include: ruleInclude,
      orderBy: [{ weekday: "asc" }, { createdAt: "asc" }],
    });
    return ok(rules);
  } catch (e) {
    return handleError(e, "org/manage/duty/rule");
  }
}

/** POST /org/manage/duty/rule 新增每周编排规则（立即生效，未来 14 天滚动生成实例） */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const body = await req.json().catch(() => null);
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "参数错误");
    const { orgId, orgUserId, groupId, ...rest } = parsed.data;
    if (!(await canManageOrg(auth.user, orgId))) return fail("无权操作该组织", 403);

    const err = await validateRefs(orgId, { orgUserId, groupId, ...rest });
    if (err) return fail(err, 404);

    // 同星期+同时段+同一编排对象（成员或组） 查重（active 规则内）
    const dup = await prisma.dutyRule.findFirst({
      where: {
        orgId,
        weekday: parsed.data.weekday,
        active: true,
        ...(rest.timeSlotId ? { timeSlotId: rest.timeSlotId } : { timeSlotId: null }),
        ...(orgUserId ? { orgUserId } : { groupId: groupId! }),
      },
    });
    if (dup) return fail("该成员/组当天相同时段已有每周编排", 400);

    const rule = await prisma.dutyRule.create({
      data: {
        orgId,
        weekday: parsed.data.weekday,
        ...(orgUserId ? { orgUserId } : {}),
        ...(groupId ? { groupId } : {}),
        ...(rest.timeSlotId ? { timeSlotId: rest.timeSlotId } : {}),
        ...(rest.pointTemplateId ? { pointTemplateId: rest.pointTemplateId } : {}),
        ...(rest.workTemplateId ? { workTemplateId: rest.workTemplateId } : {}),
        ...(rest.note ? { note: rest.note } : {}),
      },
      include: ruleInclude,
    });
    return ok(rule);
  } catch (e) {
    return handleError(e, "org/manage/duty/rule");
  }
}
