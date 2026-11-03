import { alertApi, attendanceApi, auditApi, orgApi, pointRequestApi, systemApi } from "@/api";
import { myApi } from "@app/api/my";
import { normalizeName, resolveMember } from "./normalize";
import { deniedToolResult, hasAnyPerm } from "./toolRegistry";
import type { AgentContext } from "./types";

/**
 * 只读工具注册表：让大模型按需调用现有业务 API 查真实数据，而不是只靠 prompt 里塞的名单。
 * 写操作仍然只产出 AgentPlan，由用户确认后 executor 执行。
 *
 * 一个工具 = 一处 `defineTool({ name, description, schema, permission?, handler })`：
 * - `schema` 自动生成给模型看的 function 定义；
 * - `permission` 在**调业务 API 之前**用 ctx.perms 预检（避免 403 从 API 深处冒出来）；
 * - `handler` 是真实实现。
 * 加新工具时只需追加一个 defineTool，不需要改分发逻辑。
 *
 * 工具全量维护在 TOOL_REGISTRY；`visibleAgentTools(ctx)` 按当前用户权限裁剪后下发，
 * 普通成员不会看到一堆调不动的管理员工具（省 token，也少诱导模型乱调）。
 */

export interface AgentTool {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ToolDeps {
  orgId: string;
  ctx: AgentContext;
}

export interface ToolDef<A extends Record<string, unknown> = Record<string, unknown>> {
  name: string;
  description: string;
  /** JSON Schema（type: "object"）；自动生成给模型的 function 定义 */
  schema: Record<string, unknown>;
  /** 需要的组织权限键（任一满足即可）；缺省 = 登录即可。owner/超管自动放行。 */
  permission?: string[];
  handler: (args: A, deps: ToolDeps) => Promise<unknown>;
}

const dateSchema = { type: "string", description: "日期 YYYY-MM-DD（可选）" };

/** 按 schema.properties 自动推断 JSON Schema，避免重复声明 object 类型 */
function schema(properties: Record<string, unknown>, required: string[] = []): Record<string, unknown> {
  return { type: "object", properties, ...(required.length ? { required } : {}) };
}

// ============================================================
// 工具定义（一处声明：schema + 权限 + handler）
// ============================================================

// ---------- 成员 ----------

const searchMembers = defineTool({
  name: "search_members",
  description: "按姓名/关键词搜索当前组织成员，返回 id、姓名、余额。用于确认姓名或找重名候选。",
  schema: schema({
    query: { type: "string", description: "姓名或姓名片段" },
    limit: { type: "number", description: "返回条数，默认 10，最多 30" },
  }, ["query"]),
  async handler({ query, limit }, deps) {
    const q = String(query ?? "").trim();
    if (!q) return { error: "缺少 query" };
    const lim = clampInt(limit, 1, 30, 10);
    try {
      const d = await orgApi.pointMembers(deps.orgId, { page: 1, pageSize: lim, q });
      return { members: d.list.map((m) => ({ id: m.id, name: m.name, balance: m.balance, description: m.description })) };
    } catch {
      const nq = normalizeName(q);
      return {
        members: deps.ctx.members
          .filter((m) => normalizeName(m.name).includes(nq))
          .slice(0, lim)
          .map((m) => ({ id: m.id, name: m.name, balance: m.balance })),
      };
    }
  },
});

const listMembers = defineTool({
  name: "list_members",
  description:
    "列出当前组织成员（含余额、是否停用、是否绑定账号），可按姓名排序/关键词过滤。比 search_members 更适合「全部成员名单」「有多少人」。",
  permission: ["org.member.manage", "org.member.export", "org.point.exec", "org.point.log", "org.stats.view"],
  schema: schema({
    q: { type: "string", description: "姓名/描述/绑定邮箱关键词（可选）" },
    active: { type: "string", enum: ["true", "false", "all"], description: "true=仅启用（默认）/ false=仅停用 / all=含停用" },
    sort: { type: "string", enum: ["name", "point", "createdAt"], description: "排序字段，默认 name" },
    order: { type: "string", enum: ["asc", "desc"], description: "默认 asc" },
    limit: { type: "number", description: "返回条数，默认 30，最多 100" },
  }),
  async handler(args, deps) {
    const limit = clampInt(args.limit, 1, 100, 30);
    const active =
      args.active === "all" ? "all" : args.active === "false" ? false : true;
    const d = await orgApi.listUsers(deps.orgId, {
      page: 1,
      pageSize: limit,
      ...(typeof args.q === "string" && args.q.trim() ? { q: args.q.trim() } : {}),
      ...(active !== undefined ? { active } : {}),
      sort: args.sort === "point" || args.sort === "createdAt" ? args.sort : "name",
      order: args.order === "desc" ? "desc" : "asc",
    });
    return {
      total: d.total,
      members: d.list.map((m) => ({
        id: m.id,
        name: m.name,
        active: m.active,
        description: m.description ?? null,
        balance: m.point?.point ?? 0,
        bound: !!m.userId,
      })),
    };
  },
});

const getMemberDetail = defineTool({
  name: "get_member_detail",
  description:
    "查询单个成员的详细资料：姓名、说明、余额、是否停用、是否绑定账号、创建时间。需要成员管理权限。",
  permission: ["org.member.manage", "org.member.export"],
  schema: schema({ memberName: { type: "string" } }, ["memberName"]),
  async handler({ memberName }, deps) {
    const name = String(memberName ?? "").trim();
    if (!name) return { error: "缺少 memberName" };
    const member = await findMember(name, deps);
    if (!member) return { error: `没有找到成员「${name}」`, candidates: [] };
    const d = await orgApi.listUsers(deps.orgId, { page: 1, pageSize: 5, q: name, active: "all" });
    const hit = d.list.find((m) => m.id === member.id) ?? d.list[0];
    if (!hit) return { error: `没有找到成员「${name}」` };
    return {
      id: hit.id,
      name: hit.name,
      description: hit.description ?? null,
      active: hit.active,
      bound: !!hit.userId,
      balance: hit.point?.point ?? 0,
      createdAt: hit.createdAt,
    };
  },
});

const getMemberStats = defineTool({
  name: "get_member_stats",
  description:
    "查询单个成员的积分统计：累计加分/扣分/余额/流水条数/按日趋势/模板分布。用于「某人最近表现」「加分构成」这类问题。",
  permission: ["org.stats.view", "org.point.log", "org.member.manage"],
  schema: schema({ memberName: { type: "string" } }, ["memberName"]),
  async handler({ memberName }, deps) {
    const name = String(memberName ?? "").trim();
    if (!name) return { error: "缺少 memberName" };
    const member = await findMember(name, deps);
    if (!member) return { error: `没有找到成员「${name}」`, candidates: [] };
    const d = await orgApi.memberStats(member.id);
    return {
      member: { id: d.user.id, name: d.user.name, active: d.user.active, boundEmail: d.user.boundEmail },
      balance: d.balance,
      summary: d.summary,
      trend: d.trend.slice(-30),
      templateStats: d.templateStats,
      slotStats: d.slotStats ?? [],
    };
  },
});

const getOrgRanking = defineTool({
  name: "get_org_ranking",
  description: "按当前余额查询组织积分排行（升序或降序），用于“最高/最低/前几名”这类需求。",
  permission: ["org.point.log", "org.stats.view"],
  schema: schema({
    limit: { type: "number", description: "返回前几名，默认 10，最多 50" },
    direction: { type: "string", enum: ["desc", "asc"], description: "desc=从高到低（默认），asc=从低到高" },
  }),
  async handler(args, deps) {
    const limit = clampInt(args.limit, 1, 50, 10);
    const asc = args.direction === "asc";
    const ranking = [...deps.ctx.members]
      .sort((a, b) => (asc ? (a.balance ?? 0) - (b.balance ?? 0) : (b.balance ?? 0) - (a.balance ?? 0)))
      .slice(0, limit)
      .map((m) => ({ id: m.id, name: m.name, balance: m.balance ?? 0 }));
    return { direction: asc ? "asc" : "desc", membersComplete: deps.ctx.membersComplete, ranking };
  },
});

// ---------- 积分流水 / 统计 ----------

const getPointLogs = defineTool({
  name: "get_point_logs",
  description:
    "查询组织积分流水（谁在什么时间加/扣了多少分、备注、模板、时段）。可按成员、日期范围、加分/扣分、模板、时段筛选。需要查看积分流水权限。",
  permission: ["org.point.log"],
  schema: schema({
    memberName: { type: "string", description: "成员姓名；不传则查全组织" },
    startDate: dateSchema,
    endDate: dateSchema,
    direction: { type: "string", enum: ["plus", "minus"], description: "plus=只看加分，minus=只看扣分" },
    templateName: { type: "string", description: "按积分模板名筛选（可选）" },
    slotName: { type: "string", description: "按时段名筛选（可选）" },
    archived: { type: "boolean", description: "true=只看已归档流水；不传=全部（含未归档）" },
    limit: { type: "number", description: "返回条数，默认 20，最多 30" },
  }),
  async handler(args, deps) {
    const limit = clampInt(args.limit, 1, 30, 20);
    const memberName = String(args.memberName ?? "").trim();
    let member: { id: string; name: string } | null = null;
    if (memberName) {
      member = await findMember(memberName, deps);
      if (!member) return { error: `没有找到成员「${memberName}」`, candidates: [] };
    }
    const startDate = validDate(args.startDate);
    const endDate = validDate(args.endDate);
    const direction = args.direction === "plus" || args.direction === "minus" ? args.direction : undefined;
    const templateName = String(args.templateName ?? "").trim();
    const slotName = String(args.slotName ?? "").trim();
    const d = await orgApi.listPointLogs(deps.orgId, {
      ...(member && { orgMemberId: member.id }),
      ...(startDate && { startDate }),
      ...(endDate && { endDate }),
      ...(direction && { direction }),
      // type 不传 = 全部；active / archive 分别只看未归档或已归档
      ...(args.archived === true ? { type: "archive" as const } : {}),
      page: 1,
      pageSize: limit,
    });
    let logs = d.list;
    if (templateName) {
      const nt = normalizeName(templateName);
      logs = logs.filter((l) => l.pointTemplate && normalizeName(l.pointTemplate.name).includes(nt));
    }
    if (slotName) {
      const ns = normalizeName(slotName);
      logs = logs.filter((l) => l.timeSlot && normalizeName(l.timeSlot.name).includes(ns));
    }
    return {
      member: member?.name ?? null,
      range: { startDate: startDate ?? null, endDate: endDate ?? null },
      total: d.total,
      filtered: logs.length,
      logs: logs.map((l) => ({
        date: dayOf(l.logDate || l.createdAt),
        member: l.orgMember?.name ?? member?.name ?? "",
        point: l.point,
        note: l.note,
        template: l.pointTemplate?.name ?? null,
        slot: l.timeSlot?.name ?? null,
        active: l.active,
      })),
    };
  },
});

const getMyPointLogs = defineTool({
  name: "get_my_point_logs",
  description: "查询当前登录成员自己的积分流水（不需要管理权限）。",
  schema: schema({ startDate: dateSchema, endDate: dateSchema, limit: { type: "number" } }),
  async handler(args, deps) {
    const limit = clampInt(args.limit, 1, 30, 20);
    const d = await myApi.pointLogs(deps.orgId, {
      page: 1,
      pageSize: limit,
      ...(validDate(args.startDate) && { startDate: validDate(args.startDate) }),
      ...(validDate(args.endDate) && { endDate: validDate(args.endDate) }),
    });
    return {
      total: d.total,
      logs: d.list.map((l) => ({
        date: dayOf(l.logDate || l.createdAt),
        point: l.point,
        note: l.note,
        template: l.pointTemplate?.name ?? null,
        slot: l.timeSlot?.name ?? null,
      })),
    };
  },
});

const getMySummary = defineTool({
  name: "get_my_summary",
  description: "查询当前登录成员的余额、累计流水条数、待处理日程数。",
  schema: schema({}),
  async handler(_args, deps) {
    const d = await myApi.summary(deps.orgId);
    return {
      name: d.member.name,
      balance: d.member.balance,
      logCount: d.member.logCount,
      pendingSchedules: d.member.pendingSchedules,
    };
  },
});

const getPointStats = defineTool({
  name: "get_point_stats",
  description:
    "查询组织积分总览：成员数/启用数/停用数、总余额、本月发放与扣除、今日操作数。用于「本月一共发了多少分/总余额」这类汇总问题。" +
    "注意：它不返回每月笔数、模板分布、趋势——问「多少笔/哪个模板发得多/按天趋势」时用 analyze_points。",
  permission: ["org.stats.view", "org.point.log"],
  schema: schema({}),
  async handler(_args, deps) {
    return await orgApi.orgPointStats(deps.orgId);
  },
});

const analyzePoints = defineTool({
  name: "analyze_points",
  description:
    "流水聚合分析：按成员/模板/时段的加扣净分与趋势，一次返回。用于「这个月按模板分布怎么样」「趋势如何」这类需要聚合的问题，比逐条列流水更省。",
  permission: ["org.stats.view", "org.point.log"],
  schema: schema({
    startDate: dateSchema,
    endDate: dateSchema,
    memberName: { type: "string", description: "限定某个成员（可选）" },
    top: { type: "number", description: "成员/模板/时段各返回前几名，默认 10，最多 30" },
  }),
  async handler(args, deps) {
    const top = clampInt(args.top, 1, 30, 10);
    const memberName = String(args.memberName ?? "").trim();
    let member: { id: string; name: string } | null = null;
    if (memberName) {
      member = await findMember(memberName, deps);
      if (!member) return { error: `没有找到成员「${memberName}」`, candidates: [] };
    }
    const d = await orgApi.analyze(deps.orgId, {
      ...(member && { orgMemberId: member.id }),
      ...(validDate(args.startDate) && { startDate: validDate(args.startDate) }),
      ...(validDate(args.endDate) && { endDate: validDate(args.endDate) }),
    });
    return {
      member: member?.name ?? null,
      range: { startDate: validDate(args.startDate) ?? null, endDate: validDate(args.endDate) ?? null },
      summary: d.summary,
      members: d.members.slice(0, top).map((m) => ({
        name: m.name,
        plus: m.plus,
        minus: m.minus,
        net: m.net,
        count: m.count,
      })),
      templates: d.templates.slice(0, top).map((t) => ({
        name: t.name,
        plus: t.plus,
        minus: t.minus,
        net: t.net,
        count: t.count,
      })),
      slots: d.slots.slice(0, top).map((s) => ({ name: s.name, net: s.net, count: s.count })),
      trendInterval: d.trendInterval,
      trend: d.trend.slice(-30).map((t) => ({ bucket: t.bucket, net: t.net, count: t.count })),
    };
  },
});

const listTemplates = defineTool({
  name: "list_templates",
  description: "列出当前组织的积分模板（名称、默认分值、范围、说明、是否停用）。「用 X 模板」时先用它确认模板名。",
  permission: ["org.point.template", "org.point.exec", "org.point.log", "org.stats.view"],
  schema: schema({ includeArchived: { type: "boolean", description: "true=含已归档，默认 false" } }),
  async handler(args, deps) {
    const d = await orgApi.listTemplates(deps.orgId, { page: 1, pageSize: 100, ...(args.includeArchived === true ? { active: false } : {}) });
    return {
      total: d.total,
      templates: d.list.map((t) => ({
        id: t.id,
        name: t.name,
        point: t.point,
        minPoint: t.minPoint,
        maxPoint: t.maxPoint,
        description: t.description ?? null,
        active: t.active,
      })),
    };
  },
});

const listTimeSlots = defineTool({
  name: "list_timeslots",
  description: "列出当前组织的时段配置（上午/中午/下午等，含起止时间）。「算上午的」这类需求先用它确认时段名。",
  permission: ["org.timeslot.manage", "org.point.exec", "org.point.log", "org.schedule.manage", "org.schedule.submit"],
  schema: schema({}),
  async handler(_args, deps) {
    const d = await orgApi.listTimeSlots(deps.orgId, { page: 1, pageSize: 100 });
    return {
      total: d.total,
      timeslots: d.list.map((s) => ({
        id: s.id,
        name: s.name,
        startTime: s.startTime,
        endTime: s.endTime,
        sort: s.sort,
        active: s.active,
      })),
    };
  },
});

// ---------- 日程 ----------

const listMySchedules = defineTool({
  name: "list_my_schedules",
  description: "查询当前登录成员的日程（默认 pending 待处理），返回日程 id、标题、状态、时段。",
  schema: schema({
    status: { type: "string", description: "pending/done/failed/error；默认 pending" },
    q: { type: "string", description: "标题关键词" },
    limit: { type: "number" },
  }),
  async handler(args, deps) {
    const limit = clampInt(args.limit, 1, 50, 30);
    const status = typeof args.status === "string" && args.status ? args.status : "pending";
    const d = await orgApi.mySchedule.list(deps.orgId, {
      page: 1,
      pageSize: limit,
      status,
      ...(typeof args.q === "string" && args.q.trim() ? { q: args.q.trim() } : {}),
    });
    return { total: d.total, schedules: d.list.map(summarizeSchedule) };
  },
});

const listOrgSchedules = defineTool({
  name: "list_org_schedules",
  description: "管理端查询组织全部日程（可按状态/标题筛选），用于“查值日/查待审核日程”等。需要日程管理或审核权限。",
  permission: ["org.schedule.manage", "org.schedule.review", "org.schedule.submit"],
  schema: schema({
    status: { type: "string", description: "pending/done/failed/error" },
    q: { type: "string", description: "标题关键词" },
    memberName: { type: "string", description: "限定某个成员的日程（可选）" },
    includeArchived: { type: "boolean", description: "true=含已归档，默认 false" },
    limit: { type: "number" },
  }),
  async handler(args, deps) {
    const limit = clampInt(args.limit, 1, 50, 30);
    const memberName = String(args.memberName ?? "").trim();
    let orgMemberId: string | undefined;
    if (memberName) {
      const member = await findMember(memberName, deps);
      if (!member) return { error: `没有找到成员「${memberName}」`, candidates: [] };
      orgMemberId = member.id;
    }
    const d = await orgApi.schedule.list(deps.orgId, {
      page: 1,
      pageSize: limit,
      ...(typeof args.status === "string" && args.status ? { status: args.status } : {}),
      ...(typeof args.q === "string" && args.q.trim() ? { q: args.q.trim() } : {}),
      ...(orgMemberId && { orgMemberId }),
      ...(args.includeArchived === true && { active: "false" }),
    });
    return { total: d.total, schedules: d.list.map(summarizeSchedule) };
  },
});

const getScheduleDetail = defineTool({
  name: "get_schedule_detail",
  description: "查询单个日程的完整详情：标题、内容、状态、时段、成员、变更事件、申请记录。需要日程管理或审核权限。",
  permission: ["org.schedule.manage", "org.schedule.review"],
  schema: schema({ scheduleId: { type: "string", description: "日程 id；不知道 id 可先用 list_org_schedules 找" } }, ["scheduleId"]),
  async handler({ scheduleId }) {
    const id = String(scheduleId ?? "").trim();
    if (!id) return { error: "缺少 scheduleId" };
    const d = await orgApi.schedule.detail(id);
    return {
      id: d.id,
      title: d.title,
      content: d.content ?? null,
      status: d.status,
      active: d.active,
      member: d.orgMember?.name ?? null,
      slots: (d.slots ?? []).map((s) => ({
        id: s.id,
        timeSlot: s.timeSlot?.name ?? null,
        rewardIssuedAt: s.rewardIssuedAt,
        punishIssuedAt: s.punishIssuedAt,
      })),
      events: (d.events ?? []).slice(-20).map((e) => ({
        type: e.type,
        content: e.content ?? null,
        operator: e.operatorName ?? null,
        at: e.createdAt,
      })),
      requests: (d.changeRequests ?? []).slice(-20).map((r) => ({
        id: r.id,
        status: r.status,
        targetType: r.events?.[0]?.putActive ?? null,
        member: r.schedule?.orgMember?.name ?? null,
        createdAt: r.createdAt,
      })),
    };
  },
});

const listPendingScheduleReviews = defineTool({
  name: "list_pending_schedule_reviews",
  description: "查询待审核的日程申请（管理端）。",
  permission: ["org.schedule.review"],
  schema: schema({ limit: { type: "number" } }),
  async handler(args, deps) {
    const limit = clampInt(args.limit, 1, 50, 30);
    const d = await orgApi.scheduleRequest.list(deps.orgId, { page: 1, pageSize: limit, status: "pending" });
    return {
      total: d.total,
      requests: d.list.map((r) => ({
        id: r.id,
        schedule: r.schedule?.title ?? null,
        member: r.schedule?.orgMember?.name ?? r.events?.[0]?.submitterName ?? null,
        targetType: r.events?.[0]?.putActive ?? null,
        createdAt: r.createdAt ?? null,
      })),
    };
  },
});

// ---------- 积分申请 ----------

const listPointRequests = defineTool({
  name: "list_point_requests",
  description:
    "查询积分申请记录。scope=mine 我提交的（登录即可）；scope=pending 待审核、scope=reviewed 已审核（需审核权限）。",
  permission: ["org.point.request", "org.point.review"],
  schema: schema({
    scope: { type: "string", enum: ["mine", "pending", "reviewed"], description: "默认 mine" },
    status: { type: "string", enum: ["approved", "rejected"], description: "仅 scope=reviewed 时有效" },
    limit: { type: "number", description: "默认 20，最多 50" },
  }),
  async handler(args, deps) {
    const limit = clampInt(args.limit, 1, 50, 20);
    const scope = args.scope === "pending" || args.scope === "reviewed" ? args.scope : "mine";
    const params = { page: 1, pageSize: limit };
    const d =
      scope === "pending"
        ? await pointRequestApi.pending(deps.orgId, params)
        : scope === "reviewed"
          ? await pointRequestApi.reviewed(deps.orgId, {
              ...params,
              ...(args.status === "approved" || args.status === "rejected" ? { status: args.status } : {}),
            })
          : await pointRequestApi.mine(deps.orgId, params);
    return {
      scope,
      total: d.total,
      requests: d.list.map((r) => ({
        id: r.id,
        member: r.orgMember?.name ?? null,
        status: r.status,
        point: r.point,
        issuedPoint: r.issuedPoint,
        template: r.pointTemplate?.name ?? null,
        content: r.content ?? null,
        reviewContent: r.reviewContent ?? null,
        reviewer: r.reviewer?.name ?? null,
        createdAt: r.createdAt,
      })),
    };
  },
});

// ---------- 考勤 ----------

const listAttendance = defineTool({
  name: "list_attendance",
  description:
    "查询考勤记录（打卡/缺卡/迟到/审核状态）。可按日期或日期范围筛选。用于“谁没打卡/谁迟到/今天出勤”等需要考勤数据的需求。需要考勤管理或审核权限。",
  permission: ["org.attendance.manage", "org.attendance.review"],
  schema: schema({
    date: { type: "string", description: "某一天 YYYY-MM-DD；不传则默认今天" },
    startDate: dateSchema,
    endDate: dateSchema,
    reviewStatus: { type: "string", description: "pending/done/questioned" },
    memberName: { type: "string", description: "限定某个成员（可选）" },
    limit: { type: "number" },
  }),
  async handler(args, deps) {
    const limit = clampInt(args.limit, 1, 100, 40);
    const date = validDate(args.date);
    const startDate = validDate(args.startDate);
    const endDate = validDate(args.endDate);
    const memberName = String(args.memberName ?? "").trim();
    let orgMemberIds: string | undefined;
    if (memberName) {
      const member = await findMember(memberName, deps);
      if (!member) return { error: `没有找到成员「${memberName}」`, candidates: [] };
      orgMemberIds = member.id;
    }
    const range = date
      ? { date }
      : startDate || endDate
        ? { start: startDate ?? endDate!, end: endDate ?? startDate! }
        : { date: localDate() };
    const d = await attendanceApi.records(deps.orgId, {
      ...range,
      ...(typeof args.reviewStatus === "string" && args.reviewStatus ? { reviewStatus: args.reviewStatus } : {}),
      ...(orgMemberIds && { orgMemberIds }),
    });
    const records = (d.records ?? []).slice(0, limit).map((r) => ({
      date: r.date,
      member: r.orgMember?.name ?? d.members?.find((m) => m.id === r.orgMemberId)?.name ?? "",
      slot: r.slotName ?? null,
      status: r.absent ? "absent" : r.status,
      clockIn: r.clockInAt,
      clockOut: r.clockOutAt,
      reviewStatus: r.reviewStatus ?? null,
      by: r.clockInBy?.name ?? r.clockOutBy?.name ?? null,
    }));
    const byStatus: Record<string, number> = {};
    for (const r of records) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
    return {
      range: { start: d.start, end: d.end },
      settingEnabled: !!d.setting?.enabled,
      total: d.records?.length ?? 0,
      summary: byStatus,
      records,
    };
  },
});

const getMyAttendance = defineTool({
  name: "get_my_attendance",
  description:
    "查询当前登录成员自己的考勤（今天记录 + 本月记录 + 时段列表 + 打卡验证要求）。不需要管理权限。",
  schema: schema({ month: { type: "string", description: "月份 YYYY-MM；不传则当前月" } }),
  async handler(args, deps) {
    const month = typeof args.month === "string" && /^\d{4}-\d{2}$/.test(args.month) ? args.month : undefined;
    const d = await attendanceApi.me(deps.orgId, month);
    return {
      today: d.today,
      month: d.month,
      member: d.member ? { name: d.member.name, canProxy: d.member.canProxy } : null,
      todayRecords: (d.todayRecords ?? []).map((r) => ({
        date: r.date,
        slot: r.slotName ?? null,
        status: r.absent ? "absent" : r.status,
        clockIn: r.clockInAt,
        clockOut: r.clockOutAt,
      })),
      monthRecords: (d.records ?? []).slice(-40).map((r) => ({
        date: r.date,
        slot: r.slotName ?? null,
        status: r.absent ? "absent" : r.status,
        clockIn: r.clockInAt,
        clockOut: r.clockOutAt,
        reviewStatus: r.reviewStatus ?? null,
      })),
      slots: (d.slots ?? []).map((s) => ({ name: s.name, startTime: s.startTime, endTime: s.endTime })),
      verifyRequired: d.verify?.required ?? false,
    };
  },
});

const getAttendanceSetting = defineTool({
  name: "get_attendance_setting",
  description: "查询当前组织的考勤规则配置：是否启用、工作日、上下班时间、迟到/早退阈值、补卡天数、发分模板。",
  permission: ["org.attendance.manage", "org.attendance.review"],
  schema: schema({}),
  async handler(_args, deps) {
    const d = await attendanceApi.getSetting(deps.orgId);
    if (!d) return { enabled: false, note: "该组织尚未配置考勤" };
    return {
      enabled: d.enabled,
      workdays: d.workdays,
      workStart: d.workStart,
      workEnd: d.workEnd,
      lateAfterMin: d.lateAfterMin,
      earlyLeaveMin: d.earlyLeaveMin,
      retroDays: d.retroDays,
      useTimeSlots: d.useTimeSlots,
      requireNote: d.requireNote,
      outTemplateId: d.outTemplateId,
      outQuestionedTemplateId: d.outQuestionedTemplateId,
    };
  },
});

const listAttendanceEvents = defineTool({
  name: "list_attendance_events",
  description:
    "查询考勤事件流水（谁替谁打了卡、打卡时间、审核发放了多少分）。scope=mine 我的代打卡历史；scope=all 全员流水（需考勤审核权限）。",
  permission: ["org.attendance.manage", "org.attendance.review"],
  schema: schema({
    scope: { type: "string", enum: ["mine", "all"], description: "默认 all" },
    startDate: dateSchema,
    endDate: dateSchema,
    memberName: { type: "string", description: "限定某个成员（可选）" },
    limit: { type: "number", description: "默认 20，最多 50" },
  }),
  async handler(args, deps) {
    const limit = clampInt(args.limit, 1, 50, 20);
    const memberName = String(args.memberName ?? "").trim();
    let orgMemberId: string | undefined;
    if (memberName) {
      const member = await findMember(memberName, deps);
      if (!member) return { error: `没有找到成员「${memberName}」`, candidates: [] };
      orgMemberId = member.id;
    }
    const d = await attendanceApi.eventLog(deps.orgId, {
      scope: args.scope === "mine" ? "mine" : "all",
      ...(validDate(args.startDate) && { start: validDate(args.startDate) }),
      ...(validDate(args.endDate) && { end: validDate(args.endDate) }),
      ...(orgMemberId && { orgMemberId }),
      page: 1,
      pageSize: limit,
    });
    return {
      scope: d.scope,
      range: { start: d.start, end: d.end },
      total: d.total,
      events: (d.events ?? []).map((e) => ({
        date: e.date,
        member: e.memberName,
        slot: e.slotName,
        action: e.action,
        at: e.at,
        proxy: e.proxy,
        operator: e.operatorName,
        note: e.note,
        status: e.status,
      })),
    };
  },
});

// ---------- 分组 / 工作模板 ----------

const listGroups = defineTool({
  name: "list_groups",
  description: "查询组织分组及其成员，用于“周一/某组”这类目标。",
  schema: schema({}),
  async handler(_args, deps) {
    return {
      groups: (deps.ctx.groups ?? []).map((g) => ({
        id: g.id,
        name: g.name,
        members: g.members.map((m) => ({ id: m.id, name: m.name, work: m.work ?? null })),
      })),
    };
  },
});

const listWorks = defineTool({
  name: "list_works",
  description: "列出当前组织的工作模板（门卫/文员等，用于分组时指定成员做什么工作）。",
  permission: ["org.work.manage", "org.member.manage", "org.schedule.manage"],
  schema: schema({}),
  async handler(_args, deps) {
    const d = await orgApi.listWorks(deps.orgId, { page: 1, pageSize: 100 });
    return {
      total: d.total,
      works: d.list.map((w) => ({ id: w.id, name: w.name, description: w.description ?? null, active: w.active })),
    };
  },
});

// ---------- 公告 ----------

const listAlerts = defineTool({
  name: "list_alerts",
  description: "查询公告。scope=system 系统公告；scope=org 当前组织公告。返回内容、是否弹窗、发布时间。",
  schema: schema({
    scope: { type: "string", enum: ["system", "org"], description: "默认 org（当前组织）" },
    limit: { type: "number", description: "默认 10，最多 30" },
  }),
  async handler(args, deps) {
    const limit = clampInt(args.limit, 1, 30, 10);
    const scope = args.scope === "system" ? "system" : "org";
    const d = await (scope === "system"
      ? alertApi.list({ page: 1, pageSize: limit })
      : orgApi.listAlerts(deps.orgId, { page: 1, pageSize: limit }));
    return {
      scope,
      total: d.total,
      alerts: d.list.map((a) => ({
        id: a.id,
        content: a.content,
        isPopup: a.isPopup,
        active: a.active,
        createdAt: a.createdAt,
      })),
    };
  },
});

const listMyOrgs = defineTool({
  name: "list_my_orgs",
  description: "查询当前登录用户参与的组织列表（含名称、说明、是否启用、当前组织标记）。",
  schema: schema({ limit: { type: "number", description: "默认 50，最多 100" } }),
  async handler(args, deps) {
    const limit = clampInt(args.limit, 1, 100, 50);
    const d = await orgApi.myOrgs({ page: 1, pageSize: limit });
    return {
      total: d.total,
      currentOrgId: deps.orgId,
      orgs: d.list.map((o) => ({
        id: o.id,
        name: o.name,
        description: o.description ?? null,
        active: o.active,
        isCurrent: o.id === deps.orgId,
      })),
    };
  },
});

// ---------- 定时任务 ----------

const listScheduledTasks = defineTool({
  name: "list_scheduled_tasks",
  description:
    "查询当前组织的定时任务（自动生成日程/发放积分的计划），含触发类型、下次执行时间、是否启用。需要任务管理权限。",
  permission: ["org.task.manage"],
  schema: schema({ includeArchived: { type: "boolean", description: "true=含已归档，默认 false" }, limit: { type: "number" } }),
  async handler(args, deps) {
    const limit = clampInt(args.limit, 1, 50, 30);
    const d = await orgApi.scheduleTask.list(deps.orgId, {
      page: 1,
      pageSize: limit,
      ...(args.includeArchived === true ? { active: "false" } : {}),
    });
    return {
      total: d.total,
      tasks: d.list.map((t) => ({
        id: t.id,
        name: t.name,
        actionType: t.actionType,
        triggerType: t.triggerType,
        runTime: t.runTime,
        nextRunAt: t.nextRunAt,
        active: t.active,
      })),
    };
  },
});

const getTaskRuns = defineTool({
  name: "get_task_runs",
  description: "查询某个定时任务的历史执行记录（计划时间、实际时间、状态、结果摘要）。需要任务管理权限。",
  permission: ["org.task.manage"],
  schema: schema({ taskId: { type: "string" }, limit: { type: "number", description: "默认 10，最多 30" } }, ["taskId"]),
  async handler({ taskId, limit }) {
    const id = String(taskId ?? "").trim();
    if (!id) return { error: "缺少 taskId" };
    const lim = clampInt(limit, 1, 30, 10);
    const d = await orgApi.scheduleTask.runs(id, { page: 1, pageSize: lim });
    return {
      total: d.total,
      runs: d.list.map((r) => ({
        id: r.id,
        result: r.result,
        scheduledAt: r.scheduledAt,
        executedAt: r.executedAt,
        summary: r.detail?.error ?? null,
        active: r.active,
      })),
    };
  },
});

// ---------- 审计 ----------

const listAuditLogs = defineTool({
  name: "list_audit_logs",
  description:
    "查询操作审计日志（谁在什么时候做了什么、影响了哪条记录）。可按操作类型、操作人、关键词、日期范围筛选。需要审计查看权限。",
  permission: ["org.audit.view", "org.settings.manage"],
  schema: schema({
    action: { type: "string", description: "操作类型（如 execPoint/createSchedule），可选" },
    q: { type: "string", description: "关键词，可选" },
    operatorName: { type: "string", description: "操作人姓名，可选" },
    startDate: dateSchema,
    endDate: dateSchema,
    limit: { type: "number", description: "默认 20，最多 50" },
  }),
  async handler(args, deps) {
    const limit = clampInt(args.limit, 1, 50, 20);
    // 按操作人姓名过滤：审计 actors 接口不返回 name，只能在结果集里筛。
    // 拉满一页再本地过滤，保证「这个人做了什么」这类问题不会因分页而漏。
    const operatorName = String(args.operatorName ?? "").trim();
    const fetchLimit = operatorName ? 200 : limit;
    const d = await auditApi.list({
      orgId: deps.orgId,
      ...(typeof args.action === "string" && args.action.trim() ? { action: args.action.trim() } : {}),
      ...(typeof args.q === "string" && args.q.trim() ? { q: args.q.trim() } : {}),
      ...(validDate(args.startDate) && { startDate: validDate(args.startDate) }),
      ...(validDate(args.endDate) && { endDate: validDate(args.endDate) }),
      page: 1,
      pageSize: fetchLimit,
    });
    const filtered = operatorName
      ? d.list.filter((l) => normalizeName(l.operatorName ?? "") === normalizeName(operatorName))
      : d.list;
    return {
      total: d.total,
      logs: filtered.slice(0, limit).map((l) => ({
        id: l.id,
        scope: l.scope,
        action: l.action,
        targetType: l.targetType,
        targetLabel: l.targetLabel,
        operator: l.operatorName,
        detail: l.detail,
        createdAt: l.createdAt,
      })),
    };
  },
});

// ---------- 系统（仅超管） ----------

const getSystemStatus = defineTool({
  name: "get_system_status",
  description: "查询系统运行状态总览：运行时长、请求计数、数据统计（用户/组织/成员/流水数）。仅系统管理员可用。",
  permission: ["org.settings.manage"],
  schema: schema({}),
  async handler(_args, deps) {
    if (!deps.ctx.canManageUsers) return { error: "仅系统管理员可查看系统状态" };
    const d = await systemApi.getStatus();
    return { runtime: d.runtime, requests: d.requests, logins: d.logins, stats: d.stats };
  },
});

// ---------- 注册表 ----------

/**
 * 注册表：加新工具只需在下面 push，分发逻辑自动生效。
 * 这里是**全量**工具；实际下发给模型的子集由 visibleAgentTools(ctx) 按权限裁剪。
 */
const TOOL_REGISTRY: ToolDef[] = [
  searchMembers,
  listMembers,
  getMemberDetail,
  getMemberStats,
  getOrgRanking,
  getPointLogs,
  getMyPointLogs,
  getMySummary,
  getPointStats,
  analyzePoints,
  listTemplates,
  listTimeSlots,
  listMySchedules,
  listOrgSchedules,
  getScheduleDetail,
  listPendingScheduleReviews,
  listPointRequests,
  listAttendance,
  getMyAttendance,
  getAttendanceSetting,
  listAttendanceEvents,
  listGroups,
  listWorks,
  listAlerts,
  listMyOrgs,
  listScheduledTasks,
  getTaskRuns,
  listAuditLogs,
  getSystemStatus,
];

// ============================================================
// 注册表 API（给模型的 function 数组 + 带权限预检的统一分发）
// ============================================================

export function defineTool<A extends Record<string, unknown>>(def: ToolDef<A>): ToolDef<A> {
  return def;
}

/** 全量工具（调试/测试用；不要直接下发给模型） */
export const AGENT_TOOLS: AgentTool[] = TOOL_REGISTRY.map(toAgentTool);

export function toolNames(): string[] {
  return TOOL_REGISTRY.map((t) => t.name);
}

/**
 * 按当前用户权限裁剪后下发给模型的工具子集。
 *
 * 为什么裁剪：
 * - 每个 function 定义都占 prompt token，全量下发对普通成员既浪费又会诱导模型去调
 *   一堆必然 403 的管理员工具；
 * - `permission` 与 runAgentTool 的预检同源，这里裁剪的正是预检会放行的那部分。
 *
 * 注意：裁剪只是省 token，不是安全边界——runAgentTool 仍会逐次预检。
 */
export function visibleAgentTools(ctx: AgentContext): AgentTool[] {
  return TOOL_REGISTRY.filter((t) => hasAnyPerm(ctx, t.permission ?? [])).map(toAgentTool);
}

/** 当前用户可见的工具名（调试/测试用） */
export function visibleToolNames(ctx: AgentContext): string[] {
  return TOOL_REGISTRY.filter((t) => hasAnyPerm(ctx, t.permission ?? [])).map((t) => t.name);
}

function toAgentTool(t: ToolDef): AgentTool {
  return { type: "function", function: { name: t.name, description: t.description, parameters: t.schema } };
}

/**
 * 统一分发：先做权限预检，再跑 handler，统一把异常转成 { error }。
 * 模型拿到 { error } 后据实告知用户，不假装查到数据。
 */
export async function runAgentTool(name: string, args: Record<string, unknown>, deps: ToolDeps): Promise<unknown> {
  const tool = TOOL_REGISTRY.find((t) => t.name === name);
  if (!tool) return { error: `未知工具：${name}` };

  if (tool.permission?.length && !hasAnyPerm(deps.ctx, tool.permission)) {
    return deniedToolResult(tool.permission);
  }

  try {
    return await tool.handler(args, deps);
  } catch (e) {
    return { error: `工具执行失败：${errText(e)}` };
  }
}

// ============================================================
// 工具内部共享的辅助函数
// ============================================================

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function localDate(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function validDate(v: unknown): string | undefined {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  return v;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e ?? "未知错误");
}

function dayOf(value?: string | null): string {
  return String(value ?? "").slice(0, 10);
}

async function findMember(name: string, deps: ToolDeps): Promise<{ id: string; name: string } | null> {
  const hit = resolveMember(name, deps.ctx.members);
  if (hit.status === "ok" && hit.member) return { id: hit.member.id, name: hit.member.name };
  const d = await orgApi.pointMembers(deps.orgId, { page: 1, pageSize: 10, q: name });
  const exact = d.list.find((m) => normalizeName(m.name) === normalizeName(name));
  const first = exact ?? (d.list.length === 1 ? d.list[0] : null);
  return first ? { id: first.id, name: first.name } : null;
}

function summarizeSchedule(s: any) {
  return {
    id: s.id,
    title: s.title,
    status: s.status,
    slots: (s.slots ?? []).map((x: any) => x.timeSlot?.name).filter(Boolean),
    expired: s.expireTime ? new Date(s.expireTime).getTime() < Date.now() : undefined,
  };
}
