import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg, canWriteOrg } from "@/lib/org";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

/** 组预设列表（含成员，分页） */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);

    // 读权限放宽给日程角色：日程创建选组需要（移动端日程选择器走专用 targets 接口，桌面端仍用此接口）
    if (!(await canReadOrg(auth.user, orgId, ["org.group.manage", "org.schedule.manage", "org.schedule.review", "org.schedule.submit"])))
      return fail("无权操作该组织", 403);

    const archivedOnly = searchParams.get("active") === "false"; // 归档数据页传 active=false
    const { page, pageSize, skip, take } = getPagination(searchParams);
    const [total, list] = await Promise.all([
      prisma.groupPreset.count({ where: { orgId, ...(archivedOnly ? { active: false } : { active: true }) } }),
      prisma.groupPreset.findMany({
        where: { orgId, ...(archivedOnly ? { active: false } : { active: true }) },
        include: {
          groupMembers: {
            include: {
              orgMember: { select: { id: true, name: true } },
              workTemplate: { select: { id: true, name: true } },
            },
          },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
    ]);
    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "org/manage/group");
  }
}

const createSchema = z.object({
  orgId: z.string().min(1),
  name: z.string().min(1, "请输入组名"),
  description: z.string().max(500).nullish(),
  active: z.boolean().default(true),
});

/** 创建组预设 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgId, name, description, active } = parsed.data;
    const wr = await canWriteOrg(auth.user, orgId, "org.group.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

    const group = await prisma.groupPreset.create({
      data: { orgId, name, description, active },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "group",
      action: "create",
      targetType: "组",
      targetId: group.id,
      targetLabel: group.name,
      detail: briefDetail({ description, active }),
    });
    return ok(group, 201);
  } catch (e) {
    return handleError(e, "org/manage/group");
  }
}
