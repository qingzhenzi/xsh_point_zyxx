import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg, canWriteOrg } from "@/lib/org";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

/** 工作模板列表（分页，描述人员做什么工作） */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);

    // 读权限放宽给日程角色：创建/编辑日程需读工作模板做选择器（写操作仍仅 work.manage）
    if (!(await canReadOrg(auth.user, orgId, ["org.work.manage", "org.schedule.manage", "org.schedule.review", "org.schedule.submit"])))
      return fail("无权操作该组织", 403);

    const archivedOnly = searchParams.get("active") === "false"; // 归档数据页传 active=false
    const { page, pageSize, skip, take } = getPagination(searchParams);
    const [total, list] = await Promise.all([
      prisma.workTemplate.count({ where: { orgId, ...(archivedOnly ? { active: false } : { active: true }) } }),
      prisma.workTemplate.findMany({ where: { orgId, ...(archivedOnly ? { active: false } : { active: true }) }, orderBy: { createdAt: "desc" }, skip, take }),
    ]);
    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "org/manage/work");
  }
}

const createSchema = z.object({
  orgId: z.string().min(1),
  name: z.string().min(1, "请输入工作名称"),
  description: z.string().max(500).nullish(),
  active: z.boolean().default(true),
});

/** 创建工作模板 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgId, name, description, active } = parsed.data;
    const wr = await canWriteOrg(auth.user, orgId, "org.work.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

    const wt = await prisma.workTemplate.create({
      data: { orgId, name, description, active },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "work",
      action: "create",
      targetType: "工作模板",
      targetId: wt.id,
      targetLabel: wt.name,
      detail: briefDetail({ description, active }),
    });
    return ok(wt, 201);
  } catch (e) {
    return handleError(e, "org/manage/work");
  }
}
