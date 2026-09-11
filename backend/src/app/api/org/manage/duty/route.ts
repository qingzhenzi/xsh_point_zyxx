import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ok, fail, handleError } from "@/lib/response";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";
import { ensureDuty } from "@/lib/duty";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const createSchema = z.object({
  orgId: z.string().min(1),
  date: z.string().regex(DATE_RE, "日期格式必须为 YYYY-MM-DD"),
  timeSlotId: z.string().optional().nullable(),
  orgUserId: z.string().min(1),
  pointTemplateId: z.string().optional().nullable(),
  workTemplateId: z.string().optional().nullable(),
  note: z.string().max(200).optional().nullable(),
});

/** 列表公共 include：人员/时段/模板/变更数 */
const listInclude = {
  orgUser: { select: { id: true, name: true, active: true } },
  actualUser: { select: { id: true, name: true, active: true } },
  timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
  pointTemplate: { select: { id: true, name: true, point: true } },
  workTemplate: { select: { id: true, name: true } },
  _count: { select: { changes: true } },
} as const;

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

/** GET /org/manage/duty?orgId&startDate&endDate&timeSlotId&orgUserId&status&page&pageSize */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const sp = new URL(req.url).searchParams;
    const orgId = sp.get("orgId");
    if (!orgId) return fail("缺少 orgId", 400);
    if (!(await canManageOrg(auth.user, orgId))) return fail("无权访问该组织", 403);

    // 物化：过期 pending → expired；按周规则滚动生成未来实例
    await ensureDuty(orgId);

    const where: Record<string, unknown> = { orgId };
    const startDate = sp.get("startDate");
    const endDate = sp.get("endDate");
    if (startDate || endDate) {
      where.date = { ...(startDate ? { gte: startDate } : {}), ...(endDate ? { lte: endDate } : {}) };
    }
    const timeSlotId = sp.get("timeSlotId");
    if (timeSlotId) where.timeSlotId = timeSlotId === "none" ? null : timeSlotId;
    const orgUserId = sp.get("orgUserId");
    if (orgUserId) where.OR = [{ orgUserId }, { actualUserId: orgUserId }];
    const status = sp.get("status");
    if (status && ["pending", "done", "expired", "skipped"].includes(status)) where.status = status;
    else where.status = { in: ["pending", "done", "expired"] }; // 默认不显示已移除的规则实例

    const page = Math.max(1, parseInt(sp.get("page") ?? "1", 10) || 1);
    const pageSize = Math.min(200, Math.max(1, parseInt(sp.get("pageSize") ?? "20", 10) || 20));

    const [list, total] = await Promise.all([
      prisma.dutyPlan.findMany({
        where,
        include: listInclude,
        orderBy: [{ date: "desc" }, { createdAt: "asc" }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      prisma.dutyPlan.count({ where }),
    ]);
    return ok({ list, total, page, pageSize });
  } catch (e) {
    return handleError(e, "org/manage/duty");
  }
}

/** POST /org/manage/duty 单条编排 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const body = await req.json().catch(() => null);
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return fail(zodMsg(parsed.error));
    const { orgId, date, orgUserId, ...rest } = parsed.data;
    if (!(await canManageOrg(auth.user, orgId))) return fail("无权操作该组织", 403);

    const err = await validateRefs(orgId, { orgUserId, ...rest });
    if (err) return fail(err, 404);
    if (rest.timeSlotId) {
      // 同日同时段同人查重
      const dup = await prisma.dutyPlan.findFirst({
        where: { orgId, date, timeSlotId: rest.timeSlotId, orgUserId, status: "pending" },
      });
      if (dup) return fail("该成员当天相同时段已有待完成值日", 400);
    }

    const plan = await prisma.dutyPlan.create({
      data: { orgId, date, orgUserId, actualUserId: orgUserId, ...cleanRefs(rest) },
      include: listInclude,
    });
    return ok(plan);
  } catch (e) {
    return handleError(e, "org/manage/duty");
  }
}

function cleanRefs(rest: { timeSlotId?: string | null; pointTemplateId?: string | null; workTemplateId?: string | null; note?: string | null }) {
  return {
    ...(rest.timeSlotId ? { timeSlotId: rest.timeSlotId } : {}),
    ...(rest.pointTemplateId ? { pointTemplateId: rest.pointTemplateId } : {}),
    ...(rest.workTemplateId ? { workTemplateId: rest.workTemplateId } : {}),
    ...(rest.note ? { note: rest.note } : {}),
  };
}

function zodMsg(err: z.ZodError) {
  return err.issues[0]?.message ?? "参数错误";
}
