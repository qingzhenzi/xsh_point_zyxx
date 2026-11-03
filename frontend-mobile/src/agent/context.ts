import { orgApi } from "@/api";
import type { useAuthStore } from "@/stores/auth";
import type { useOrgCtx } from "@app/stores/orgctx";
import type { AgentContext, AgentGroup, AgentMember, AgentScheduleLite, AgentSlot, AgentTemplate } from "./types";

type OrgCtx = ReturnType<typeof useOrgCtx>;
type AuthStore = ReturnType<typeof useAuthStore>;

const MEMBER_PAGE_SIZE = 500;

/**
 * 构建助手可见的本机上下文。
 * 只读取当前用户在当前组织本来就有权读取的数据；任何请求失败都降级为空，
 * 不阻塞助手（例如普通成员没有成员列表权限时，积分指令会提示无权限）。
 */
export async function loadAgentContext(ctx: OrgCtx, auth: AuthStore): Promise<AgentContext> {
  const orgId = ctx.orgId;
  if (!orgId || !ctx.org) throw new Error("请先在「我的」中选择一个组织");

  const record = ctx.permsMap[orgId];
  const perms = record?.perms ?? [];
  const isOwner = ctx.isSuper || !!record?.owner;
  const canExecPoint = ctx.perm("org.point.exec");
  const canSubmitSchedule = ctx.perm("org.schedule.submit") || ctx.perm("org.schedule.manage");
  const canReadSchedule = canSubmitSchedule || ctx.perm("org.schedule.review") || ctx.perm("org.schedule.manage");

  // 先确认当前用户在该组织是否有成员档案：
  // 管理员/超管可能只拥有组织、并不是记分成员，此时 /org/my 与 /org/schedule 会 403/404，
  // 没必要发这两个请求（避免控制台噪音，也让助手明确知道“没有个人日程”）。
  let self: AgentContext["self"] = null;
  try {
    const d = await (await import("@app/api/my")).myApi.summary(orgId);
    self = {
      id: d.member.id,
      name: d.member.name,
      balance: d.member.balance,
      logCount: d.member.logCount,
      pendingSchedules: d.member.pendingSchedules,
    };
  } catch {
    self = null;
  }

  const [membersRes, tplRes, slotRes, scheduleRes, groupRes] = await Promise.allSettled([
    canExecPoint
      ? orgApi.pointMembers(orgId, { page: 1, pageSize: MEMBER_PAGE_SIZE })
      : Promise.resolve(null),
    canExecPoint
      ? orgApi.listTemplates(orgId, { page: 1, pageSize: 100, active: true })
      : Promise.resolve(null),
    canExecPoint
      ? orgApi.listTimeSlots(orgId, { page: 1, pageSize: 100, active: true })
      : Promise.resolve(null),
    self
      ? orgApi.mySchedule.list(orgId, { page: 1, pageSize: 50, status: "pending" })
      : Promise.resolve(null),
    canExecPoint
      ? orgApi.listGroups(orgId, { page: 1, pageSize: 100, active: true })
      : Promise.resolve(null),
  ]);

  let members: AgentMember[] = [];
  let membersComplete = true;
  if (membersRes.status === "fulfilled" && membersRes.value) {
    members = membersRes.value.list.map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description,
      balance: m.balance,
    }));
    membersComplete = members.length >= membersRes.value.total;
  }

  const templates: AgentTemplate[] =
    tplRes.status === "fulfilled" && tplRes.value
      ? tplRes.value.list.map((t) => ({
          id: t.id,
          name: t.name,
          point: t.point,
          minPoint: t.minPoint,
          maxPoint: t.maxPoint,
        }))
      : [];

  const slots: AgentSlot[] =
    slotRes.status === "fulfilled" && slotRes.value
      ? slotRes.value.list.map((s) => ({ id: s.id, name: s.name }))
      : [];

  const groups: AgentGroup[] =
    groupRes.status === "fulfilled" && groupRes.value
      ? groupRes.value.list.map((g) => ({
          id: g.id,
          name: g.name,
          members: (g.groupMembers ?? []).map((gm) => ({
            id: gm.orgMember?.id ?? gm.orgMemberId,
            name: gm.orgMember?.name ?? "",
            work: gm.workTemplate?.name ?? null,
          })).filter((m) => m.id && m.name),
        }))
      : [];

  let schedules: AgentScheduleLite[] = [];
  let schedulesLoaded = !self; // 没有成员档案 = 没有个人日程，直接算“已加载”
  if (scheduleRes.status === "fulfilled" && scheduleRes.value) {
    schedulesLoaded = true;
    schedules = scheduleRes.value.list.map((s) => ({
      id: s.id,
      title: s.title,
      status: s.status,
      createdAt: s.createdAt,
      expired: s.expireTime ? new Date(s.expireTime).getTime() < Date.now() : undefined,
      slots: s.slots?.map((slot) => ({
        id: slot.id,
        timeSlot: slot.timeSlot ? { id: slot.timeSlot.id, name: slot.timeSlot.name } : null,
        rewardIssuedAt: slot.rewardIssuedAt,
        punishIssuedAt: slot.punishIssuedAt,
      })),
    }));
  }

  return {
    orgId,
    orgName: ctx.org.name,
    userName: auth.user?.name ?? "",
    self,
    canExecPoint,
    canSubmitSchedule,
    canReadSchedule,
    perms,
    isOwner,
    isOwnerAnywhere: ctx.isOwnerAnywhere,
    canManageUsers: auth.canManageUsers,
    isManager: ctx.isAdminHere,
    members,
    membersComplete,
    groups,
    templates,
    slots,
    schedules,
    schedulesLoaded,
    now: new Date(),
  };
}

/** 成员列表未完整加载时，按姓名远程补查（只读，走发分成员接口） */
export async function searchMissingMembers(ctx: OrgCtx, context: AgentContext, query: string): Promise<AgentMember[]> {
  if (!context.canExecPoint || !query.trim()) return [];
  try {
    const d = await orgApi.pointMembers(ctx.orgId, { page: 1, pageSize: 20, q: query.trim() });
    const found = d.list.map((m) => ({ id: m.id, name: m.name, description: m.description, balance: m.balance }));
    for (const m of found) {
      if (!context.members.some((x) => x.id === m.id)) context.members.push(m);
    }
    if (found.length) context.membersComplete = true;
    return found;
  } catch {
    return [];
  }
}
