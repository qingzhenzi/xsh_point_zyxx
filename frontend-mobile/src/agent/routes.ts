import type { AgentContext } from "./types";

export interface AgentRoute {
  path: string;
  label: string;
  keywords: string[];
  /** 任一权限满足即可见；空数组 = 登录即可 */
  perms?: string[];
  /** 仅 owner / 超管 */
  ownerOnly?: boolean;
  /** 系统管理员 */
  systemOnly?: boolean;
}

/**
 * 助手可建议打开的页面白名单。
 * 模型输出 route 后必须在这里匹配；不在白名单的路径一律拒绝，
 * 防止模型被图片/文本注入后诱导跳转到站外或未知路由。
 */
export const AGENT_ROUTES: AgentRoute[] = [
  { path: "/home", label: "首页", keywords: ["首页", "主页"] },
  { path: "/schedule", label: "我的日程", keywords: ["日程", "待办", "安排"] },
  { path: "/points", label: "我的积分", keywords: ["积分", "余额", "流水"] },
  { path: "/profile", label: "我的", keywords: ["我的", "个人", "账号", "设置"] },
  { path: "/notices", label: "公告", keywords: ["公告", "通知"] },
  { path: "/attendance", label: "上班打卡", keywords: ["打卡", "考勤", "上班"] },
  {
    path: "/quick-points",
    label: "快速发分",
    keywords: ["发分", "加分", "扣分", "发积分"],
    perms: ["org.point.exec"],
  },
  {
    path: "/review",
    label: "日程审核",
    keywords: ["审核日程", "日程审核", "审批"],
    perms: ["org.schedule.review"],
  },
  {
    path: "/members",
    label: "成员管理",
    keywords: ["成员", "人员"],
    perms: ["org.member.manage", "org.member.export"],
  },
  {
    path: "/org-logs",
    label: "积分流水",
    keywords: ["积分流水", "流水查询", "记录"],
    perms: ["org.point.log"],
  },
  {
    path: "/analytics",
    label: "流水分析",
    keywords: ["分析", "统计", "趋势"],
    perms: ["org.stats.view"],
  },
  {
    path: "/schedule-manage",
    label: "日程管理",
    keywords: ["日程管理", "新建日程", "创建日程"],
    perms: ["org.schedule.manage", "org.schedule.submit"],
  },
  {
    path: "/point-request",
    label: "积分申请",
    keywords: ["积分申请", "申请积分"],
    perms: ["org.point.request"],
  },
  {
    path: "/point-review",
    label: "积分审核",
    keywords: ["积分审核", "审核积分"],
    perms: ["org.point.review"],
  },
  {
    path: "/tasks",
    label: "定时任务",
    keywords: ["定时任务", "任务"],
    perms: ["org.task.manage"],
  },
  {
    path: "/config",
    label: "组织配置",
    keywords: ["配置", "模板", "时段", "分组"],
    perms: ["org.timeslot.manage", "org.point.template", "org.work.manage", "org.group.manage"],
  },
  {
    path: "/audit",
    label: "操作审计",
    keywords: ["审计", "日志"],
    perms: ["org.audit.view"],
  },
  { path: "/archive", label: "归档数据", keywords: ["归档"], ownerOnly: true },
  { path: "/orgusers", label: "组织用户", keywords: ["组织用户", "邀请"], ownerOnly: true },
  { path: "/orgs", label: "组织管理", keywords: ["组织"], ownerOnly: true },
  { path: "/system", label: "系统管理", keywords: ["系统", "设置"], systemOnly: true },
];

export function routeAllowed(route: AgentRoute, ctx: AgentContext): boolean {
  if (route.ownerOnly && !ctx.isOwner && !ctx.isOwnerAnywhere) return false;
  if (route.systemOnly && !ctx.canManageUsers) return false;
  if (route.perms?.length) {
    if (ctx.isOwner) return true;
    if (!route.perms.some((p) => ctx.perms.includes(p))) return false;
  }
  return true;
}

export function allowedRoutes(ctx: AgentContext): AgentRoute[] {
  return AGENT_ROUTES.filter((r) => routeAllowed(r, ctx));
}

/** 根据模型返回的路径/关键词匹配白名单路由 */
export function resolveRoute(raw: string, ctx: AgentContext): AgentRoute | null {
  const input = String(raw ?? "").trim().toLowerCase();
  if (!input) return null;
  const routes = allowedRoutes(ctx);
  const byPath = routes.find((r) => r.path.toLowerCase() === input);
  if (byPath) return byPath;

  // 精确关键词优先
  const exact = routes.find((r) => r.keywords.some((k) => k.toLowerCase() === input));
  if (exact) return exact;
  // 包含匹配：优先关键词（比 label 更具体），关键词越长越优先；同长取出现更早的
  let best: AgentRoute | null = null;
  let bestKeyLen = 0;
  let bestKeyPos = Number.POSITIVE_INFINITY;
  let bestLabelLen = 0;
  for (const r of routes) {
    let keyLen = 0;
    let keyPos = Number.POSITIVE_INFINITY;
    for (const k of r.keywords) {
      const idx = input.indexOf(k.toLowerCase());
      if (idx >= 0 && (k.length > keyLen || (k.length === keyLen && idx < keyPos))) {
        keyLen = k.length;
        keyPos = idx;
      }
    }
    if (keyLen > bestKeyLen || (keyLen === bestKeyLen && keyLen > 0 && keyPos < bestKeyPos)) {
      best = r;
      bestKeyLen = keyLen;
      bestKeyPos = keyPos;
      continue;
    }
    if (keyLen === 0 && input.includes(r.label) && r.label.length > bestLabelLen) {
      best = r;
      bestLabelLen = r.label.length;
    }
  }
  return best;
}
