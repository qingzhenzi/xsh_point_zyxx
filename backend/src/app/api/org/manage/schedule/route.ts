import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg, canWriteOrg } from "@/lib/org";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { createSchedulesWithEvents, resolveTargetOrgMemberIds, validateScheduleRefs, attachOpenRequestState } from "@/lib/schedule";

/**
 * 日程列表（管理端，分页）
 * 查询：orgId 必填；status=pending|done|failed|error（缺省全部）；
 *       expired=1 仅未处理且已过期；orgMemberId/timeSlotId 过滤；q 标题/内容模糊；
 *       active=false 查归档
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);
    if (!(await canReadOrg(auth.user, orgId, ["org.schedule.manage", "org.schedule.review"]))) return fail("无权操作该组织", 403);

    const status = searchParams.get("status") || undefined;
    const expiredOnly = searchParams.get("expired") === "1";
    const orgMemberId = searchParams.get("orgMemberId") || undefined;
    const timeSlotId = searchParams.get("timeSlotId") || undefined;
    const q = searchParams.get("q")?.trim() || undefined;
    const archivedOnly = searchParams.get("active") === "false";

    const where = {
      orgId,
      ...(archivedOnly ? { active: false } : { active: true }),
      ...(status && status !== "all" ? { status } : {}),
      ...(expiredOnly ? { status: "pending" as const, expireTime: { lte: new Date() } } : {}),
      ...(orgMemberId ? { orgMemberId } : {}),
      ...(timeSlotId ? { timeSlotId } : {}),
      ...(q ? { OR: [{ title: { contains: q } }, { content: { contains: q } }] } : {}),
    };
    const { page, pageSize, skip, take } = getPagination(searchParams);
    const [total, rawList] = await Promise.all([
      prisma.schedule.count({ where }),
      prisma.schedule.findMany({
        where,
        include: {
          orgMember: { select: { id: true, name: true, active: true } },
          timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
          pointTemplate: { select: { id: true, name: true, point: true, minPoint: true, maxPoint: true } },
          failPointTemplate: { select: { id: true, name: true, point: true, minPoint: true, maxPoint: true } },
          _count: { select: { changeRequests: { where: { status: "open", active: true } } } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
    ]);
    const list = await attachOpenRequestState(rawList);
    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "org/manage/schedule");
  }
}

const createSchema = z.object({
  orgId: z.string().min(1),
  title: z.string().trim().min(1, "请输入日程标题").max(100),
  content: z.string().trim().max(2000).nullish(),
  timeSlotId: z.string().nullish(),
  /** 目标成员与组二选一；组会展开为组内 active 成员每人一条 */
  orgMemberId: z.string().nullish(),
  groupId: z.string().nullish(),
  workTemplateId: z.string().nullish(),
  pointTemplateId: z.string().nullish(),
  failPointTemplateId: z.string().nullish(),
  /** ISO 时间字符串；到时未处理仅前端显示过期，不改状态 */
  expireTime: z.string().nullish(),
});

/** 创建日程（管理端；目标为组时按组内 active 成员展开） */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = createSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgId, title, content, timeSlotId, orgMemberId, groupId, workTemplateId, pointTemplateId, failPointTemplateId, expireTime } = parsed.data;
    const wr = await canWriteOrg(auth.user, orgId, ["org.schedule.submit", "org.schedule.manage"]);
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织
    if (!orgMemberId && !groupId) return fail("请选择目标成员或组", 400);
    if (orgMemberId && groupId) return fail("目标成员与组只能二选一", 400);

    const refError = await validateScheduleRefs(orgId, { timeSlotId, workTemplateId, pointTemplateId, failPointTemplateId });
    if (refError) return fail(refError, 400);

    let expire: Date | null = null;
    if (expireTime) {
      expire = new Date(expireTime);
      if (isNaN(expire.getTime())) return fail("过期时间格式无效", 400);
    }

    let orgMemberIds: string[];
    if (orgMemberId) {
      const u = await prisma.orgMember.findFirst({ where: { id: orgMemberId, orgId } });
      if (!u) return fail("目标成员不存在", 404);
      if (!u.active) return fail("目标成员已归档", 400);
      orgMemberIds = [u.id];
    } else {
      orgMemberIds = await resolveTargetOrgMemberIds(orgId, "group", null, groupId);
      if (!orgMemberIds.length) return fail("该组暂无启用中的成员", 400);
    }

    const ids = await prisma.$transaction((tx) =>
      createSchedulesWithEvents(tx, {
        orgId,
        orgMemberIds,
        content: { title: title.trim(), content, timeSlotId, workTemplateId, pointTemplateId, failPointTemplateId, expireTime: expire },
        eventType: "create",
        operatorUserId: auth.user.id,
        operatorName: auth.user.name,
      })
    );
    const list = await prisma.schedule.findMany({
      where: { id: { in: ids } },
      include: {
        orgMember: { select: { id: true, name: true, active: true } },
        timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
        pointTemplate: { select: { id: true, name: true, point: true } },
        failPointTemplate: { select: { id: true, name: true, point: true } },
      },
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "schedule",
      action: "create",
      targetType: "日程",
      targetId: ids[0] ?? "",
      targetLabel: title.trim(),
      detail: briefDetail({ created: ids.length, target: orgMemberId ? "user" : "group", orgMemberId, groupId, title: title.trim(), expireTime: expire?.toISOString() ?? null }),
    });
    return ok({ created: ids.length, list }, 201);
  } catch (e) {
    return handleError(e, "org/manage/schedule");
  }
}
