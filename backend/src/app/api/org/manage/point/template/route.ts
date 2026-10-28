import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg, canWriteOrg } from "@/lib/org";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

/** 积分模板列表（分页） */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);

    // 读权限放宽给日程/积分申请/发分角色：创建日程、提交积分申请、快速发分均需读模板做选择器（写操作仍仅 point.template）
    if (!(await canReadOrg(auth.user, orgId, ["org.point.template", "org.point.exec", "org.schedule.manage", "org.schedule.review", "org.schedule.submit", "org.point.request"])))
      return fail("无权操作该组织", 403);

    const archivedOnly = searchParams.get("active") === "false"; // 归档数据页传 active=false
    const { page, pageSize, skip, take } = getPagination(searchParams);
    const [total, list] = await Promise.all([
      prisma.pointTemplate.count({ where: { orgId, ...(archivedOnly ? { active: false } : { active: true }) } }),
      prisma.pointTemplate.findMany({
        where: { orgId, ...(archivedOnly ? { active: false } : { active: true }) },
        include: { workTemplate: { select: { id: true, name: true } } },
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
    ]);
    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "org/manage/point/template");
  }
}

const createSchema = z.object({
  orgId: z.string().min(1),
  name: z.string().min(1, "请输入模板名称"),
  point: z.number().int(),
  minPoint: z.number().int().nullable().optional(),
  maxPoint: z.number().int().nullable().optional(),
  description: z.string().nullish(),
  workTemplateId: z.string().nullable().optional(),
  active: z.boolean().default(true),
});

/** 范围分合法性：minPoint ≤ point ≤ maxPoint（均带符号，扣分模板为负数区间） */
function validateRange(point: number, minPoint?: number | null, maxPoint?: number | null): string | null {
  if (minPoint != null && maxPoint != null && minPoint > maxPoint) {
    return "分数范围无效：minPoint 不能大于 maxPoint";
  }
  if (minPoint != null && point < minPoint) return "point 不能小于 minPoint";
  if (maxPoint != null && point > maxPoint) return "point 不能大于 maxPoint";
  return null;
}

/** 创建积分模板 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgId, name, point, minPoint, maxPoint, description, workTemplateId, active } = parsed.data;
    const wr = await canWriteOrg(auth.user, orgId, "org.point.template");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

    const rangeError = validateRange(point, minPoint, maxPoint);
    if (rangeError) return fail(rangeError, 400);

    if (workTemplateId) {
      const wt = await prisma.workTemplate.findFirst({ where: { id: workTemplateId, orgId } });
      if (!wt) return fail("工作模板不存在", 404);
    }

    const tpl = await prisma.pointTemplate.create({
      data: { orgId, name, point, minPoint: minPoint ?? null, maxPoint: maxPoint ?? null, description, workTemplateId, active },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "pointTemplate",
      action: "create",
      targetType: "积分模板",
      targetId: tpl.id,
      targetLabel: tpl.name,
      detail: briefDetail({ point, minPoint, maxPoint, description, active }),
    });
    return ok(tpl, 201);
  } catch (e) {
    return handleError(e, "org/manage/point/template");
  }
}
