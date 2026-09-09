import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";

const updateSchema = z.object({
  name: z.string().min(1).optional(),
  point: z.number().int().optional(),
  minPoint: z.number().int().nullable().optional(),
  maxPoint: z.number().int().nullable().optional(),
  description: z.string().nullable().optional(),
  workTemplateId: z.string().nullable().optional(),
  active: z.boolean().optional(),
});

/** 范围分合法性（同创建路由） */
function validateRange(point: number, minPoint?: number | null, maxPoint?: number | null): string | null {
  if (minPoint != null && maxPoint != null && minPoint > maxPoint) {
    return "分数范围无效：minPoint 不能大于 maxPoint";
  }
  if (minPoint != null && point < minPoint) return "point 不能小于 minPoint";
  if (maxPoint != null && point > maxPoint) return "point 不能大于 maxPoint";
  return null;
}

/** 更新积分模板 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const tpl = await prisma.pointTemplate.findUnique({ where: { id } });
    if (!tpl) return fail("模板不存在", 404);
    if (!(await canManageOrg(auth.user, tpl.orgId))) return fail("无权操作该组织", 403);

    const body = await req.json().catch(() => null);
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    if (parsed.data.workTemplateId) {
      const wt = await prisma.workTemplate.findFirst({
        where: { id: parsed.data.workTemplateId, orgId: tpl.orgId },
      });
      if (!wt) return fail("工作模板不存在", 404);
    }

    // 合并存量后校验范围（PATCH 允许部分更新）
    const rangeError = validateRange(
      parsed.data.point ?? tpl.point,
      parsed.data.minPoint !== undefined ? parsed.data.minPoint : tpl.minPoint,
      parsed.data.maxPoint !== undefined ? parsed.data.maxPoint : tpl.maxPoint
    );
    if (rangeError) return fail(rangeError, 400);

    const updated = await prisma.pointTemplate.update({
      where: { id },
      data: {
        ...(parsed.data.name !== undefined && { name: parsed.data.name }),
        ...(parsed.data.point !== undefined && { point: parsed.data.point }),
        ...(parsed.data.minPoint !== undefined && { minPoint: parsed.data.minPoint }),
        ...(parsed.data.maxPoint !== undefined && { maxPoint: parsed.data.maxPoint }),
        ...(parsed.data.description !== undefined && { description: parsed.data.description }),
        ...(parsed.data.workTemplateId !== undefined && { workTemplateId: parsed.data.workTemplateId }),
        ...(parsed.data.active !== undefined && { active: parsed.data.active }),
      },
    });
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/point/template/[id]");
  }
}

/** 删除积分模板 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const tpl = await prisma.pointTemplate.findUnique({ where: { id } });
    if (!tpl) return fail("模板不存在", 404);
    if (!(await canManageOrg(auth.user, tpl.orgId))) return fail("无权操作该组织", 403);

    await prisma.pointTemplate.delete({ where: { id } });
    return ok(null);
  } catch (e) {
    return handleError(e, "org/manage/point/template/[id]");
  }
}
