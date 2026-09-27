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

const targetSchema = z.object({
  orgId: z.string().min(1),
  email: z.string().trim().toLowerCase().email("邮箱格式不正确"),
  label: z.string().trim().max(50).nullish(),
  categories: z.string().trim().max(100).default("*"),
  reportMode: z.enum(["realtime", "digest", "off"]).default("digest"),
  active: z.boolean().default(true),
});

/** 组织级邮件投递目标：
 *  GET  /api/org/manage/mailtarget?orgId= → 列表
 *  POST /api/org/manage/mailtarget → 新增（需组织设置管理权） */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);
    if (!(await canWriteOrg(auth.user, orgId, "org.settings.manage"))) return fail("无权管理该组织投递目标", 403);
    const list = await prisma.mailTarget.findMany({
      where: { scope: "org", orgId },
      orderBy: [{ active: "desc" }, { createdAt: "asc" }],
    });
    return ok({ list });
  } catch (e) {
    return handleError(e, "org/manage/mailtarget");
  }
}

export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = targetSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const data = parsed.data;
    const wr = await canWriteOrg(auth.user, data.orgId, "org.settings.manage");
    if (!wr.ok) return fail(wr.error, wr.status);
    const categories = validateCategories(data.categories);
    if (categories === null) return fail("订阅类别无效（可选：backup、report、*）", 400);

    const dup = await prisma.mailTarget.findFirst({ where: { scope: "org", orgId: data.orgId, email: { equals: data.email } } });
    if (dup) return fail("该邮箱已在组织投递目标中", 400);

    const row = await prisma.mailTarget.create({
      data: { scope: "org", orgId: data.orgId, email: data.email, label: data.label ?? null, categories, reportMode: data.reportMode, active: data.active },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: data.orgId,
      scope: "org",
      action: "create",
      targetType: "组织邮件投递目标",
      targetId: row.id,
      targetLabel: row.email,
      detail: briefDetail({ categories, reportMode: row.reportMode, active: row.active }),
    });
    return ok(row);
  } catch (e) {
    return handleError(e, "org/manage/mailtarget");
  }
}
