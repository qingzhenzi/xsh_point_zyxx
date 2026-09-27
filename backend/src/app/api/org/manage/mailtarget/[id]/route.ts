import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

function validateCategories(v: string): string | null {
  const parts = v.split(",").map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  const allowed = new Set(["backup", "report", "alert", "*"]);
  return parts.every((p) => allowed.has(p)) ? parts.join(",") : null;
}

const patchSchema = z.object({
  email: z.string().trim().toLowerCase().email("邮箱格式不正确").optional(),
  label: z.string().trim().max(50).nullish(),
  categories: z.string().trim().max(100).optional(),
  reportMode: z.enum(["realtime", "digest", "off"]).optional(),
  active: z.boolean().optional(),
});

/** 组织级投递目标修改/删除 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const row = await prisma.mailTarget.findUnique({ where: { id } });
    if (!row) return fail("投递目标不存在", 404);
    if (row.scope !== "org" || !row.orgId) return fail("系统级目标请在系统设置中管理", 403);
    const wr = await canWriteOrg(auth.user, row.orgId, "org.settings.manage");
    if (!wr.ok) return fail(wr.error, wr.status);

    const parsed = patchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const data = parsed.data;
    const update: Record<string, unknown> = {};
    if (data.email !== undefined) {
      const dup = await prisma.mailTarget.findFirst({ where: { scope: "org", orgId: row.orgId, email: { equals: data.email }, id: { not: id } } });
      if (dup) return fail("该邮箱已存在", 400);
      update.email = data.email;
    }
    if (data.label !== undefined) update.label = data.label ?? null;
    if (data.categories !== undefined) {
      const categories = validateCategories(data.categories);
      if (categories === null) return fail("订阅类别无效（可选：backup、report、*）", 400);
      update.categories = categories;
    }
    if (data.reportMode !== undefined) update.reportMode = data.reportMode;
    if (data.active !== undefined) update.active = data.active;

    const updated = await prisma.mailTarget.update({ where: { id }, data: update });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: row.orgId,
      scope: "org",
      action: "update",
      targetType: "组织邮件投递目标",
      targetId: id,
      targetLabel: updated.email,
      detail: briefDetail(update as Record<string, unknown>),
    });
    return ok(updated);
  } catch (e) {
    return handleError(e, "org/manage/mailtarget/[id]");
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const row = await prisma.mailTarget.findUnique({ where: { id } });
    if (!row) return fail("投递目标不存在", 404);
    if (row.scope !== "org" || !row.orgId) return fail("系统级目标请在系统设置中管理", 403);
    const wr = await canWriteOrg(auth.user, row.orgId, "org.settings.manage");
    if (!wr.ok) return fail(wr.error, wr.status);
    await prisma.mailTarget.delete({ where: { id } });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: row.orgId,
      scope: "org",
      action: "delete",
      targetType: "组织邮件投递目标",
      targetId: id,
      targetLabel: row.email,
    });
    return ok({ deleted: true });
  } catch (e) {
    return handleError(e, "org/manage/mailtarget/[id]");
  }
}
