import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg, canWriteOrg } from "@/lib/org";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

/** 时段列表（分页，sort 升序） */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);

    // 读权限放宽给日程/发分角色：创建/编辑日程、快速发分需读时段做选择器（写操作仍仅 timeslot.manage）
    if (!(await canReadOrg(auth.user, orgId, ["org.timeslot.manage", "org.point.exec", "org.schedule.manage", "org.schedule.review", "org.schedule.submit"])))
      return fail("无权操作该组织", 403);

    const archivedOnly = searchParams.get("active") === "false"; // 归档数据页传 active=false
    const { page, pageSize, skip, take } = getPagination(searchParams);
    const [total, list] = await Promise.all([
      prisma.timeSlot.count({ where: { orgId, ...(archivedOnly ? { active: false } : { active: true }) } }),
      prisma.timeSlot.findMany({
        where: { orgId, ...(archivedOnly ? { active: false } : { active: true }) },
        orderBy: [{ sort: "asc" }, { createdAt: "asc" }],
        skip,
        take,
      }),
    ]);
    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "org/manage/timeslot");
  }
}

const createSchema = z.object({
  orgId: z.string().min(1),
  name: z.string().min(1, "请输入时段名称"),
  startTime: z.string().nullish(),
  endTime: z.string().nullish(),
  sort: z.number().int().optional(),
  active: z.boolean().default(true),
});

/** 创建时段 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgId, name, startTime, endTime, sort, active } = parsed.data;
    const wr = await canWriteOrg(auth.user, orgId, "org.timeslot.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

    // 同名查重（同组织启用中的时段不允许重名；归档同名不冲突）
    const dup = await prisma.timeSlot.findFirst({
      where: { orgId, name: name.trim(), active: true },
    });
    if (dup) return fail("时段名称已存在", 400);

    if ((startTime && !/^\d{1,2}:\d{2}$/.test(startTime)) || (endTime && !/^\d{1,2}:\d{2}$/.test(endTime))) {
      return fail("时间格式应为 HH:MM", 400);
    }
    if (startTime && endTime && startTime >= endTime) {
      return fail("开始时间需早于结束时间", 400);
    }

    const slot = await prisma.timeSlot.create({
      data: { orgId, name, startTime: startTime || null, endTime: endTime || null, sort, active },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "timeSlot",
      action: "create",
      targetType: "时段",
      targetId: slot.id,
      targetLabel: slot.name,
      detail: briefDetail({ startTime, endTime, sort, active }),
    });
    return ok(slot, 201);
  } catch (e) {
    return handleError(e, "org/manage/timeslot");
  }
}
