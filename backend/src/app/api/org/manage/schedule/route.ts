import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg, canWriteOrg } from "@/lib/org";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { notifySchedulesAssigned } from "@/lib/notify";
import { createSchedulesWithEvents, resolveTargetOrgMemberIds, validateScheduleRefs, validateScheduleSlots, attachOpenRequestState } from "@/lib/schedule";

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
    // 读权限含 submit：submit-only 可建日程（POST 接受 submit），列表同步放开避免“能建不能看”
    if (!(await canReadOrg(auth.user, orgId, ["org.schedule.manage", "org.schedule.review", "org.schedule.submit"])))
      return fail("无权操作该组织", 403);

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
      // 单时段（旧数据）与多时段（slots 子表）都纳入筛选
      ...(timeSlotId ? { OR: [{ timeSlotId }, { slots: { some: { timeSlotId } } }] } : {}),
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
          slots: { orderBy: { createdAt: "asc" }, include: { timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } } } },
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
  /** 主时段（兼容单时段客户端；与 timeSlotIds 合并去重） */
  timeSlotId: z.string().nullish(),
  /** 多时段：一条日程可含多个时段，每时段独立发奖励/负奖励各一次 */
  timeSlotIds: z.array(z.string()).nullish(),
  /** 目标成员与组二选一；组会展开为组内 active 成员每人一条 */
  orgMemberId: z.string().nullish(),
  /** 多选池：批量目标成员（优先于 orgMemberId/groupId；前端组展开后逐成员提交） */
  orgMemberIds: z.array(z.string()).nullish(),
  groupId: z.string().nullish(),
  /** 批次 id：向既有“组日程”追加成员时传入（同组织校验）；缺省 = 新建批次 */
  batchId: z.string().trim().max(64).nullish(),
  /** 逐成员模板覆盖（key = orgMemberId；空 = 跟随全局） */
  memberOverrides: z
    .record(
      z.string(),
      z.object({
        workTemplateId: z.string().nullish(),
        pointTemplateId: z.string().nullish(),
        failPointTemplateId: z.string().nullish(),
      })
    )
    .nullish(),
  /** 代打卡人：允许代本次创建的全部日程提交申请的组织成员 id（可选） */
  proxyMemberIds: z.array(z.string()).max(50, "代打卡人最多 50 人").nullish(),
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

    const { orgId, title, content, timeSlotId, timeSlotIds, orgMemberId, orgMemberIds, groupId, memberOverrides, workTemplateId, pointTemplateId, failPointTemplateId, expireTime, batchId, proxyMemberIds } = parsed.data;
    const wr = await canWriteOrg(auth.user, orgId, ["org.schedule.submit", "org.schedule.manage"]);
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织
    if (!orgMemberId && !groupId && !orgMemberIds?.length) return fail("请选择目标成员或组", 400);

    // 多时段合并去重（主时段 = 第一个）；同时兼容单个 timeSlotId
    const slotCheck = await validateScheduleSlots(orgId, [...(timeSlotIds ?? []), ...(timeSlotId ? [timeSlotId] : [])]);
    if (slotCheck.error) return fail(slotCheck.error, 400);
    const mainTimeSlotId = slotCheck.mainTimeSlotId;

    const refError = await validateScheduleRefs(orgId, { workTemplateId, pointTemplateId, failPointTemplateId });
    if (refError) return fail(refError, 400);

    // 逐成员模板覆盖：模板归属校验 + 归一化（空串→null）
    const overrides: Record<string, { workTemplateId?: string | null; pointTemplateId?: string | null; failPointTemplateId?: string | null }> = {};
    if (memberOverrides) {
      const workIds = [...new Set(Object.values(memberOverrides).map((o) => o.workTemplateId).filter(Boolean) as string[])];
      // 积分模板：pointTemplateId 与 failPointTemplateId 同表；工作模板单查，避免混入导致 count 不匹配
      const pointIds = [...new Set(Object.values(memberOverrides).flatMap((o) => [o.pointTemplateId, o.failPointTemplateId]).filter(Boolean) as string[])];
      if (workIds.length || pointIds.length) {
        const [works, pts] = await Promise.all([
          workIds.length ? prisma.workTemplate.count({ where: { id: { in: workIds }, orgId } }) : Promise.resolve(0),
          pointIds.length ? prisma.pointTemplate.count({ where: { id: { in: pointIds }, orgId } }) : Promise.resolve(0),
        ]);
        if (works !== workIds.length) return fail("覆盖工作模板不存在", 400);
        if (pts !== pointIds.length) return fail("覆盖积分模板不存在", 400);
      }
      for (const [k, v] of Object.entries(memberOverrides)) {
        if (v.workTemplateId || v.pointTemplateId || v.failPointTemplateId) {
          overrides[k] = {
            workTemplateId: v.workTemplateId || null,
            pointTemplateId: v.pointTemplateId || null,
            failPointTemplateId: v.failPointTemplateId || null,
          };
        }
      }
    }

    let expire: Date | null = null;
    if (expireTime) {
      expire = new Date(expireTime);
      if (isNaN(expire.getTime())) return fail("过期时间格式无效", 400);
    }

    let targetIds: string[];
    if (orgMemberIds?.length) {
      // 多选池：批量校验成员归属与启用状态
      const found = await prisma.orgMember.findMany({ where: { id: { in: [...new Set(orgMemberIds)] }, orgId }, select: { id: true, active: true } });
      if (found.length !== new Set(orgMemberIds).size) return fail("部分目标成员不存在", 404);
      if (found.some((u) => !u.active)) return fail("部分目标成员已归档", 400);
      targetIds = found.map((u) => u.id);
    } else if (orgMemberId) {
      const u = await prisma.orgMember.findFirst({ where: { id: orgMemberId, orgId } });
      if (!u) return fail("目标成员不存在", 404);
      if (!u.active) return fail("目标成员已归档", 400);
      targetIds = [u.id];
    } else {
      targetIds = await resolveTargetOrgMemberIds(orgId, "group", null, groupId);
      if (!targetIds.length) return fail("该组暂无启用中的成员", 400);
    }

    const ids = await prisma.$transaction(async (tx) =>
      createSchedulesWithEvents(tx, {
        orgId,
        orgMemberIds: targetIds,
        content: { title: title.trim(), content, timeSlotIds: slotCheck.uniqueIds, workTemplateId, pointTemplateId, failPointTemplateId, expireTime: expire },
        memberOverrides: overrides,
        eventType: "create",
        operatorUserId: auth.user.id,
        operatorName: auth.user.name,
        // 追加成员到既有组日程时由前端传入；否则由 lib 自动生成（多成员）/不设（单成员）
        ...(batchId ? { batchId: (await prisma.schedule.findFirst({ where: { orgId, batchId }, select: { id: true } })) ? batchId : undefined } : {}),
      })
    );

    // 代打卡授权：为本次创建的每条日程写入被授权人（需为本组织启用中成员）
    const proxyIds = [...new Set(proxyMemberIds ?? [])];
    if (proxyIds.length) {
      const proxies = await prisma.orgMember.findMany({ where: { id: { in: proxyIds }, orgId, active: true }, select: { id: true } });
      if (proxies.length !== proxyIds.length) return fail("部分代打卡人不存在或已归档", 400);
      await prisma.scheduleProxySubmitter.createMany({
        data: ids.flatMap((scheduleId) => proxyIds.map((orgMemberId) => ({ orgId, scheduleId, orgMemberId }))),
      });
    }
    const list = await prisma.schedule.findMany({
      where: { id: { in: ids } },
      include: {
        orgMember: { select: { id: true, name: true, active: true } },
        timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
        slots: { orderBy: { createdAt: "asc" }, include: { timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } } } },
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
      detail: briefDetail({ created: ids.length, target: orgMemberId ? "user" : "group", orgMemberId, groupId, title: title.trim(), expireTime: expire?.toISOString() ?? null, proxyCount: proxyIds.length || null }),
    });

    // 邮件通知：新日程指派（绑定账号且订阅开启的成员）
    notifySchedulesAssigned(
      list.flatMap((s) => (s.orgMemberId && s.orgMember?.active ? [{ orgMemberId: s.orgMemberId, orgId }] : [])),
      title.trim(),
      list[0]?.slots.map((s) => s.timeSlot.name).join(" / ") || "待定",
      auth.user.name
    ).catch((err) => console.error("[notify] 日程指派邮件入队失败:", err));

    return ok({ created: ids.length, list }, 201);
  } catch (e) {
    return handleError(e, "org/manage/schedule");
  }
}
