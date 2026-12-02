import { request, download } from "./http";
export { ApiError } from "./http";

// ===== 类型定义（与后端 prisma schema / 路由返回严格对应） =====

/** 系统用户 */
export interface User {
  id: string;
  name: string;
  description: string | null;
  email: string;
  phone: string | null;
  prems: "superadmin" | "admin" | "user";
  /** 系统级 RBAC 权限（原始 JSON 串；/user/info 返回解析后数组） */
  permissions?: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 登录返回的精简用户 */
export interface LoginUser {
  id: string;
  name: string;
  email: string;
  prems: "superadmin" | "admin" | "user";
}

export interface PublicLogEventItem {
  type: string;
  content: string | null;
  createdAt: string;
}

export interface PublicMemberLogsData {
  member: { name: string; description: string | null; active: boolean; balance: number };
  total: number;
  page: number;
  pageSize: number;
  list: {
    point: number;
    active: boolean;
    createdAt: string;
    note: string | null;
    /** 业务发生日期 */
    logDate?: string | null;
    /** 变动前后余额（历史快照；空 = 老数据无快照） */
    balanceBefore?: number | null;
    balanceAfter?: number | null;
    archiveReason: string | null;
    templateName: string | null;
    slotName: string | null;
    slotTime: string | null;
    /** 公示事件留痕（归档/恢复/修正） */
    events?: PublicLogEventItem[];
  }[];
}

export interface PublicMemberRankItem {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
  balance: number;
  rangeNet: number;
  /** 同分同名次（并列，跨分页一致）；升序/降序皆按排序键编名次 */
  rank: number | null;
}

export interface PublicPointLogItem {
  point: number;
  createdAt: string;
  note: string | null;
  /** 业务发生日期（考勤=打卡日、日程=提交日、积分申请=申请日） */
  logDate?: string | null;
  /** 变动前后余额（历史快照；空 = 老数据无快照） */
  balanceBefore?: number | null;
  balanceAfter?: number | null;
  memberName: string;
  templateName: string | null;
  slotName: string | null;
  slotTime: string | null;
  /** 公示事件留痕（归档/恢复/修正） */
  events?: PublicLogEventItem[];
}

export interface PublicLogsData {
  total: number;
  page: number;
  pageSize: number;
  list: PublicPointLogItem[];
}

export interface PublicMemberRankData {
  total: number;
  page: number;
  pageSize: number;
  list: PublicMemberRankItem[];
}

/** 公示页访问令牌（altcha 验证后签发） */
export interface PublicAccess {
  token: string;
  /** 过期时间（ISO 字符串） */
  expiresAt: string;
}

/** 公示页筛选分类目录 */
export interface PublicCategories {
  groups: { id: string; name: string }[];
  works: { id: string; name: string }[];
  templates: { id: string; name: string }[];
  slots: { id: string; name: string }[];
}

/** 公示页单人详情（高级查询） */
export interface PublicMemberDetail {
  member: { name: string; description: string | null; active: boolean; balance: number; rank: number; totalActive: number; rangeNet: number };
  total: number;
  page: number;
  pageSize: number;
  list: {
    point: number;
    active: boolean;
    createdAt: string;
    /** 业务发生日期（补记时与 createdAt 不同） */
    logDate?: string | null;
    note: string | null;
    archiveReason: string | null;
    /** 历史余额快照（旧数据可能为空） */
    balanceBefore?: number | null;
    balanceAfter?: number | null;
    templateName: string | null;
    slotName: string | null;
    slotTime: string | null;
    events?: PublicLogEventItem[];
  }[];
}

/** 公示页单条流水详情（/org/public/:orgId/log/:logId） */
export interface PublicLogDetail {
  point: number;
  active: boolean;
  createdAt: string;
  note: string | null;
  logDate?: string | null;
  balanceBefore?: number | null;
  balanceAfter?: number | null;
  archiveReason: string | null;
  memberName: string;
  memberActive: boolean;
  templateName: string | null;
  slotName: string | null;
  slotTime: string | null;
  events?: PublicLogEventItem[];
}

/** 系统设置项视图 */
export interface SystemSettingItem {
  key: string;
  label: string;
  type: "string" | "password" | "number" | "bool" | "info" | "orglist" | "timezone";
  description: string;
  group: "mail" | "site" | "security" | "monitor";
  value: string;
  hasValue: boolean;
  source: "db" | "env" | "unset";
  /** 枚举可选值（string 类型专属）：存在时前端渲染为选择器 */
  options?: string[];
}

/** 首页公开组织（免登录接口） */
export interface PublicOrgItem {
  id: string;
  name: string;
  description: string | null;
  publicStats: boolean;
  memberCount: number;
}

export interface PublicOrgStatsData {
  org: { name: string; description: string | null; createdAt: string };
  stats: {
    memberTotal: number;
    memberActive: number;
    totalBalance: number;
    totalEarned: number;
    totalSpent: number;
    monthEarned: number;
    monthSpent: number;
    logCount: number;
  };
  trend: { date: string; delta: number; cumulative: number }[];
  templateRank: { name: string; earned: number; spent: number; count: number }[];
  slotRank: { name: string; count: number; points: number }[];
  /** 筛选范围内的统计（无筛选时=全部 active 流水） */
  range: { hasFilter: boolean; startDate: string | null; endDate: string | null; earned: number; spent: number; net: number; logCount: number; memberCount: number };
}

export interface Org {
  id: string;
  name: string;
  description: string | null;
  ownerUserId: string;
  active: boolean;
  /** 归档原因（归档时必填，还原时清除） */
  archiveReason?: string | null;
  /** 是否公开完整分析页（公示） */
  publicStats: boolean;
  /** 公示页人机验证难度（1-5；null = 跟随系统设置） */
  altchaStrength: number | null;
  /** 公示页验证有效期（分钟，null = 跟随系统设置） */
  publicVerifyTtlMin: number | null;
  /** 公开页是否已设置访问密码（服务端不回传哈希） */
  publicAccessCodeSet?: boolean;
  /** 公开页访问提示文案（访客端验证门展示；null = 默认文案） */
  publicAccessHint?: string | null;
  createdAt: string;
  updatedAt: string;
  owner?: { id: string; name: string; email: string };
  /** 组织详情接口返回统计；列表接口仅含 orgMembers */
  _count?: {
    orgMembers?: number;
    workTemplates?: number;
    groupPresets?: number;
    alerts?: number;
  };
}

export interface Point {
  id: string;
  orgId: string;
  orgMemberId: string;
  point: number;
}

/** 组织成员（被记分/参与日程的人；user_id 可空；无管理权限概念） */
export interface OrgMember {
  id: string;
  userId: string | null;
  orgId: string;
  name: string;
  description: string | null;
  /** 性别（male/female；null = 未设置；仅编辑页展示） */
  gender: string | null;
  /** 手机号（仅编辑页展示） */
  phone: string | null;
  /** 邮箱（仅编辑页展示） */
  email: string | null;
  /** 成员级权限（原始 JSON 串；白名单见 systemApi.getPermissions().member；仅绑定账号的成员生效） */
  permissions?: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  point?: Point | null;
  user?: { id: string; email: string } | null;
}

/** 发分成员选择器条目（/org/manage/point/members，仅需 org.point.exec） */
export interface PointMemberOption {
  id: string;
  name: string;
  description: string | null;
  /** 当前余额（Point.point；无记录为 0） */
  balance: number;
}

/** 组织用户（邀请加入的系统用户，持组织级 RBAC 权限；不参与记分） */
export interface OrgUser {
  id: string;
  userId: string;
  orgId: string;
  /** 组织级 RBAC 权限（原始 JSON 串；owner/superadmin 忽略此表） */
  permissions?: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  user: { id: string; email: string; name: string; prems: string };
}

/** 公告附件（系统/组织公告通用；系统公告附件公开可下载） */
export interface AlertAttachment {
  id: string;
  alertId: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  /** 是否公开：false 仅管理员 / 组织内成员可下载 */
  isPublic: boolean;
}

/** 公告（orgId 为空表示系统公告） */
export interface Alert {
  id: string;
  orgId: string | null;
  content: string;
  active: boolean;
  /** 弹窗公告：进入时弹窗展示 */
  isPopup: boolean;
  /** 当前用户已读时间（未登录/未读为 null；仅登录后返回） */
  readAt?: string | null;
  createdAt: string;
  updatedAt: string;
  attachments?: AlertAttachment[];
}

/** 公告已读统计（完整记录：应读/已读/未读名单） */
export interface AlertReadItem {
  userId: string;
  name: string;
  email: string;
  /** 已读时间（未读名单无此字段） */
  readAt?: string;
}
export interface AlertReadStats {
  total: number;
  readCount: number;
  unreadCount: number;
  read: AlertReadItem[];
  unread: AlertReadItem[];
}

/** 工作模板（描述人员做什么工作） */
export interface WorkTemplate {
  id: string;
  orgId: string;
  name: string;
  description: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 积分模板（可关联工作模板） */
export interface PointTemplate {
  id: string;
  orgId: string;
  name: string;
  /** 默认/预设分值（带符号，扣分为负；范围模式下作为默认值） */
  point: number;
  /** 范围分下限（带符号），null 表示固定分模板 */
  minPoint: number | null;
  /** 范围分上限（带符号），null 表示固定分模板 */
  maxPoint: number | null;
  description: string | null;
  workTemplateId: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  workTemplate?: { id: string; name: string } | null;
}

/** 组成员（成员 + 工作模板） */
export interface GroupMember {
  id: string;
  orgId: string;
  orgMemberId: string;
  groupId: string;
  workTemplateId: string;
  createdAt: string;
  updatedAt: string;
  orgMember?: { id: string; name: string };
  workTemplate?: { id: string; name: string };
}

/** 组预设 */
export interface GroupPreset {
  id: string;
  orgId: string;
  name: string;
  description: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  groupMembers?: GroupMember[];
}

/** 积分（每成员一条余额） */
export interface PointBalance {
  id: string;
  orgId: string;
  orgMemberId: string;
  point: number;
  createdAt: string;
  updatedAt: string;
}

/** 积分流水（point 为变动值，正负；active=false 表示归档） */
/** 时段配置（组织自定义，如上午/中午/下午） */
export interface TimeSlot {
  id: string;
  orgId: string;
  name: string;
  startTime: string | null;
  endTime: string | null;
  sort: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 流水产生时的状态快照（详情页优先展示快照，旧流水为 null 回退实时关联） */
export interface PointLogSnapshot {
  memberName: string;
  groups: { name: string; work: string | null }[];
  templateName?: string;
  templatePoint?: number;
  timeSlotName?: string;
  timeSlotRange?: string;
  balanceBefore: number;
  balanceAfter: number;
  /** 操作人（用户 or 系统；历史流水无此字段） */
  operator?: { id: string | null; name: string | null };
}

export interface PointLogEvent {
  id: string;
  /** archive 归档 / restore 恢复 */
  type: "archive" | "restore";
  /** 原因（归档原因 / 恢复原因） */
  content: string | null;
  operatorName: string | null;
  createdAt: string;
}

export interface PointLog {
  id: string;
  orgId: string;
  orgMemberId: string;
  point: number;
  note: string | null;
  /** 业务发生日期（考勤=打卡日、日程=提交日、积分申请=申请日；空 = 入账时间即发生时间） */
  logDate?: string | null;
  active: boolean;
  /** 归档原因（归档流水才有，恢复时清空） */
  archiveReason?: string | null;
  /** 产生时的状态快照（组/工作/模板/时段/前后余额） */
  snapshot?: PointLogSnapshot | null;
  createdAt: string;
  updatedAt: string;
  orgMember?: { id: string; name: string } | null;
  pointTemplate?: { id: string; name: string; point: number } | null;
  timeSlot?: { id: string; name: string; startTime: string | null; endTime: string | null } | null;
  attachments?: PointLogAttachment[];
  /** 变动事件流（归档/恢复留痕；仅详情接口返回，时间倒序） */
  events?: PointLogEvent[];
}

/** 积分流水附件元数据 */
export interface PointLogAttachment {
  id: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  createdAt?: string;
}

export interface Paged<T> {
  total: number;
  page: number;
  pageSize: number;
  list: T[];
}

/** 积分操作结果 */
export interface ExecPointResult {
  balance: number;
  log: PointLog;
}

/** 批量积分操作结果（集合提交，单请求） */
export interface ExecPointBatchResult {
  results: { orgMemberId: string; name: string; balance: number; logId: string }[];
  skipped: { orgMemberId: string; name: string | null; reason: string }[];
}

// ===== 日程系统 =====

/** 日程总表（状态靠申请流或管理者推进） */
/** 日程时段信息（每时段独立发奖励/负奖励各一次） */
export interface ScheduleSlotInfo {
  id: string;
  timeSlotId: string;
  rewardIssuedAt: string | null;
  punishIssuedAt: string | null;
  timeSlot?: { id: string; name: string; startTime: string | null; endTime: string | null };
}

export interface Schedule {
  id: string;
  orgId: string;
  status: "pending" | "done" | "failed" | "error";
  active: boolean;
  archiveReason: string | null;
  title: string;
  content: string | null;
  timeSlotId: string | null;
  orgMemberId: string | null;
  workTemplateId: string | null;
  pointTemplateId: string | null;
  failPointTemplateId: string | null;
  expireTime: string | null;
  createdAt: string;
  updatedAt: string;
  orgMember?: { id: string; name: string; active: boolean } | null;
  timeSlot?: { id: string; name: string; startTime: string | null; endTime: string | null } | null;
  /** 日程多时段（每时段独立发奖励/负奖励各一次） */
  slots?: ScheduleSlotInfo[];
  workTemplate?: { id: string; name: string } | null;
  pointTemplate?: { id: string; name: string; point: number; minPoint: number | null; maxPoint: number | null } | null;
  failPointTemplate?: { id: string; name: string; point: number; minPoint: number | null; maxPoint: number | null } | null;
  /** 受理中的申请数（列表用） */
  _count?: { changeRequests: number };
  /** 批次 id：同一次创建（多选池/组）产生的行共用；管理端按批次聚合为“组日程” */
  batchId?: string | null;
  /** 最新申请已被驳回待重提（列表用，仅 pending 时可能为 true） */
  openRejected?: boolean;
  /** 有状态申请待审核（列表用，仅 pending 时可能为 true） */
  openAwaiting?: boolean;
  /** 日程内配置的代打卡人（管理端详情返回；拍平后 { id, orgMemberId, name }） */
  proxySubmitters?: { id: string; orgMemberId: string; name: string }[];
  /** 成员端详情返回：是否日程归属成员本人 */
  canSelf?: boolean;
  /** 成员端详情返回：是否被授权代打卡 */
  canProxy?: boolean;
  /** 受理中的申请单 id（列表用；驳回需走该申请） */
  openRequestId?: string | null;
  /** 待审核提交对应的时段 id 集合（多时段日程锁粒度为时段，其余时段可单独打卡） */
  pendingSlotIds?: string[];
}

/** 日程事件（创建/修改/状态变更/任务生成的快照流水） */
export interface ScheduleEvent {
  id: string;
  orgId: string;
  scheduleId: string;
  type: "create" | "edit" | "status" | "task";
  title: string;
  content: string | null;
  timeSlotId: string | null;
  orgMemberId: string | null;
  workTemplateId: string | null;
  pointTemplateId: string | null;
  failPointTemplateId: string | null;
  expireTime: string | null;
  status: string;
  statusNote: string | null;
  /** 时段快照（多时段日程事件） */
  slots?: { timeSlotId: string; name: string; range: string | null }[] | null;
  snapshot: {
    memberName?: string | null;
    timeSlotName?: string | null;
    timeSlotRange?: string | null;
    workTemplateName?: string | null;
    pointTemplateName?: string | null;
    pointTemplatePoint?: number | null;
    failPointTemplateName?: string | null;
    failPointTemplatePoint?: number | null;
  } | null;
  operatorUserId: string | null;
  operatorName: string | null;
  /** 结评时段（管理者按时段结评时挂的日程时段） */
  scheduleSlot?: { id: string; timeSlot?: { id: string; name: string; startTime: string | null; endTime: string | null } } | null;
  createdAt: string;
}

/** 日程状态变化事件附件 */
export interface ScheduleAttachment {
  id: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  createdAt: string;
}

/** 日程状态变化事件（提交 + 审核结论） */
export interface ScheduleChangeEvent {
  id: string;
  orgId: string;
  requestId: string;
  /** 申请针对的日程时段（多时段日程提交时选择） */
  scheduleSlotId?: string | null;
  scheduleSlot?: { id: string; timeSlotId: string; timeSlot: { id: string; name: string } } | null;
  /** 申请人主张 */
  putActive: "done" | "failed";
  /** 审核结论：done 通过 / failed 驳回 / close 关闭；null 待审核 */
  getActive: "done" | "failed" | "close" | null;
  title: string | null;
  content: string | null;
  reviewContent: string | null;
  /** 期望分值（成员主张，仅作参考） */
  point: number | null;
  /** 实际发放分值（审核通过/直审落地时回写；空 = 未涉及积分） */
  issuedPoint?: number | null;
  active: boolean;
  archiveReason: string | null;
  submitterUserId: string | null;
  submitterName: string | null;
  reviewerUserId: string | null;
  reviewerName: string | null;
  createdAt: string;
  attachments?: ScheduleAttachment[];
}

/** 日程场景轻量目标（kind=group 时带组内成员；详情见后端 /org/manage/schedule/targets） */
export interface ScheduleTarget {
  id: string;
  name: string;
  description?: string | null;
  members?: { id: string; name: string }[];
}

/** 日程状态变化申请 */
export interface ScheduleChangeRequest {
  id: string;
  orgId: string;
  scheduleId: string;
  /** 申请针对的时段（多时段日程每时段一条独立申请；空 = 日程无时段） */
  scheduleSlotId?: string | null;
  scheduleSlot?: { id: string; timeSlot?: { id: string; name: string } | null } | null;
  status: "open" | "closed";
  active: boolean;
  archiveReason: string | null;
  createdAt: string;
  schedule?: {
    id: string;
    title: string;
    status: string;
    content: string | null;
    expireTime: string | null;
    orgMember?: { id: string; name: string } | null;
    timeSlot?: { id: string; name: string; startTime: string | null; endTime: string | null } | null;
  };
  events: ScheduleChangeEvent[];
}

/** 独立上传附件（带进度回调 loaded/total 字节数；hash 用于秒传去重）；返回暂存附件 id */
export function uploadAttachment(orgId: string, file: File, onProgress?: (loaded: number, total: number) => void, hash?: string): Promise<{ id: string; fileName: string; fileSize: number; mimeType: string; instant?: boolean }> {
  const fd = new FormData();
  fd.append("orgId", orgId);
  fd.append("file", file);
  if (hash) fd.append("hash", hash);
  return request<{ id: string; fileName: string; fileSize: number; mimeType: string; instant?: boolean }>({
    method: "POST",
    url: "/org/attachment/upload",
    data: fd,
    timeout: 120000,
    // axios 进度回调（已传字节 / 总字节）
    onUploadProgress: (e: { loaded?: number; total?: number }) => {
      if (onProgress && e.total) onProgress(e.loaded ?? 0, e.total);
    },
  });
}

/** 删除暂存附件（取消选择时调用；幂等） */
export function deleteStagingAttachment(id: string): Promise<{ removed: boolean }> {
  return request<{ removed: boolean }>({ method: "DELETE", url: `/org/attachment/upload?id=${encodeURIComponent(id)}` });
}

/** 定时触发任务 */
export interface ScheduledTask {
  id: string;
  orgId: string | null;
  name: string;
  triggerType: "once" | "daily" | "weekly" | "monthly" | "yearly" | "member_created";
  runTime: string | null;
  weekday: number | null;
  dayOfMonth: number | null;
  month: number | null;
  onceAt: string | null;
  actionType: "schedule" | "point" | "backup";
  targetType: "user" | "group" | "all";
  targetUserId: string | null;
  targetGroupId: string | null;
  title: string | null;
  content: string | null;
  timeSlotId: string | null;
  workTemplateId: string | null;
  pointTemplateId: string | null;
  failPointTemplateId: string | null;
  /** actionType=point：实际发放分值（空 = 模板默认分） */
  point: number | null;
  expireHours: number | null;
  /** actionType=schedule：触发生成的日程统一写入的代打卡授权（orgMemberId 列表） */
  proxyMemberIds?: string[] | null;
  /** 代打卡人名字（后端拼装，供表单回显） */
  proxySubmitters?: { id: string; name: string }[];
  // ---- 邮件备份（actionType=backup）----
  backupScope?: "all" | "org" | "users" | "public" | "archive" | null;
  backupFormat?: "xlsx" | "json" | "csv" | null;
  backupOrgId?: string | null;
  backupDataset?: string | null;
  backupTargetScope?: "system" | "org" | "both" | null;
  nextRunAt: string | null;
  active: boolean;
  archiveReason: string | null;
  createdAt: string;
  targetUser?: { id: string; name: string } | null;
  targetGroup?: { id: string; name: string } | null;
  /** 多目标池（成员+动态组混合；组执行时展开；旧任务为空） */
  targets?: {
    id: string;
    kind: "member" | "group";
    orgMemberId?: string | null;
    groupId?: string | null;
    workTemplateId?: string | null;
    pointTemplateId?: string | null;
    failPointTemplateId?: string | null;
    orgMember?: { id: string; name: string; active: boolean } | null;
    group?: { id: string; name: string } | null;
  }[];
  timeSlot?: { id: string; name: string; startTime: string | null; endTime: string | null } | null;
  /** 任务多时段（生成日程时展开） */
  slots?: { id: string; timeSlotId: string; timeSlot: { id: string; name: string; startTime: string | null; endTime: string | null } }[];
  workTemplate?: { id: string; name: string } | null;
  pointTemplate?: { id: string; name: string; point: number } | null;
  failPointTemplate?: { id: string; name: string; point: number } | null;
  _count?: { runs: number };
}

/** 任务执行记录 */
export interface ScheduledTaskRun {
  id: string;
  orgId: string | null;
  taskId: string;
  scheduledAt: string;
  executedAt: string;
  result: "success" | "error";
  detail: { action?: string; created?: number; issued?: number; total?: number; errors?: string[]; error?: string; trigger?: string; memberName?: string; scope?: string; format?: string; filename?: string; bytes?: number; recipients?: number } | null;
  active: boolean;
  archiveReason: string | null;
  createdAt: string;
}

// ===== 认证 =====
export const authApi = {
  login: (email: string, password: string, altcha: string) =>
    request<LoginUser>({ method: "POST", url: "/user/login", data: { email, password, altcha } }),
  logout: () => request<null>({ method: "POST", url: "/user/logout" }),
  info: () => request<User>({ method: "GET", url: "/user/info" }),
  /** 发送重置密码验证码 */
  sendResetCode: (email: string, altcha: string) =>
    request<null>({ method: "POST", url: "/user/reset", data: { email, altcha } }),
  /** 验证码确认重置 */
  confirmReset: (email: string, code: string, newPassword: string) =>
    request<null>({
      method: "POST",
      url: "/user/reset/confirm",
      data: { email, code, newPassword },
    }),
};

// ===== 用户管理（admin+） =====
export const userApi = {
  /** 登录用户修改自己的密码（个人设置；校验旧密码） */
  changePassword: (oldPassword: string, newPassword: string) =>
    request<{ changed: boolean }>({ method: "POST", url: "/user/change-password", data: { oldPassword, newPassword } }),
  /** 发送修改邮箱验证码（发到新邮箱验证所有权；altcha 防刷；每日次数由系统设置 email_change_daily_limit 控制） */
  sendEmailChangeCode: (email: string, altcha: string) =>
    request<null>({ method: "POST", url: "/user/info/email/code", data: { email, altcha } }),
  /** 确认修改邮箱（校验新邮箱收到的 6 位验证码） */
  updateMyEmail: (email: string, code: string) =>
    request<{ email: string }>({ method: "POST", url: "/user/info/email", data: { email, code } }),
  /** 修改自己的姓名（个人页；管理员/超管可自改，普通用户 403 由管理员在用户管理中改） */
  updateMyName: (name: string) =>
    request<{ name: string; changed: boolean }>({ method: "PATCH", url: "/user/info/name", data: { name } }),
  list: (params: { page?: number; pageSize?: number; q?: string; prems?: string; active?: string }) =>
    request<Paged<User>>({ method: "GET", url: "/user/manage", params }),
  create: (data: {
    name: string;
    email: string;
    password: string;
    phone?: string;
    description?: string;
    prems?: "superadmin" | "admin" | "user";
    active?: boolean;
  }) => request<User>({ method: "POST", url: "/user/manage", data }),
  /** 注意：email 修改会同步登录身份，需唯一；自助修改请用 updateMyEmail */
  update: (
    id: string,
    data: {
      name?: string;
      email?: string;
      phone?: string | null;
      description?: string | null;
      password?: string;
      prems?: "superadmin" | "admin" | "user";
      /** 系统级 RBAC 权限（仅 superadmin 可编辑） */
      permissions?: string[];
      active?: boolean;
    }
  ) => request<User>({ method: "PATCH", url: `/user/manage/${id}`, data }),
  remove: (id: string) => request<null>({ method: "DELETE", url: `/user/manage/${id}` }),
  /** 我的通知订阅 */
  getNotifyPrefs: () => request<NotifyPref>({ method: "GET", url: "/user/notify-prefs" }),
  updateNotifyPrefs: (data: Partial<{ pointChange: "0" | "1"; schedule: "0" | "1"; reviewPending: "0" | "1"; reviewResult: "0" | "1"; notice: "0" | "1"; clockProxy: "0" | "1"; quietStart: string | null; quietEnd: string | null }>) =>
    request<NotifyPref>({ method: "PUT", url: "/user/notify-prefs", data }),
};

// ===== 系统公告（GET 公开，仅返回启用中的；写操作 admin+） =====
export const alertApi = {
  list: (params?: { page?: number; pageSize?: number }) =>
    request<Paged<Alert>>({ method: "GET", url: "/alert", params }),
  create: (content: string, active = true, isPopup = false) =>
    request<Alert>({ method: "POST", url: "/alert", data: { content, active, isPopup } }),
  update: (id: string, data: { content?: string; active?: boolean; isPopup?: boolean }) =>
    request<Alert>({ method: "PATCH", url: `/alert/${id}`, data }),
  remove: (id: string) => request<null>({ method: "DELETE", url: `/alert/${id}` }),
  /** 标记公告已读（当前用户；幂等） */
  markRead: (ids: string[]) =>
    request<{ marked: number }>({ method: "POST", url: "/alert/read", data: { ids } }),
  /** 未读弹窗公告（系统 + 指定组织；登录后可用） */
  popups: (orgId?: string) =>
    request<{ total: number; list: Alert[] }>({ method: "GET", url: "/alert/popup", params: orgId ? { orgId } : undefined }),
  /** 已读统计（完整记录：应读/已读/未读名单；系统公告 admin+，组织公告 owner/superadmin） */
  reads: (id: string) => request<AlertReadStats>({ method: "GET", url: `/alert/${id}/reads` }),
  /** 附件下载/预览地址（公开附件免登录；非公开附件返回错误页） */
  attachmentUrl: (id: string, download = false) => `/api/alert/attachment/${id}${download ? "?download=1" : ""}`,
  /** 上传附件（multipart；isPublic 控制是否免登录可下载） */
  uploadAttachments: (alertId: string, files: File[], isPublic?: boolean) => {
    const fd = new FormData();
    fd.append("alertId", alertId);
    if (typeof isPublic === "boolean") fd.append("public", isPublic ? "1" : "0");
    for (const f of files) fd.append("files", f);
    return request<AlertAttachment[]>({ method: "POST", url: "/alert/attachment", data: fd, timeout: 60000 });
  },
  removeAttachment: (id: string) => request<null>({ method: "DELETE", url: `/alert/attachment/${id}` }),
};

/** 流水列表 / 导出共用的筛选参数 */
export interface PointLogQuery {
  orgMemberId?: string;
  startDate?: string;
  endDate?: string;
  type?: "active" | "archive";
  timeSlotId?: string;
  templateId?: string;
  /** 加分/扣分：plus（point > 0）/ minus（point < 0） */
  direction?: "plus" | "minus";
  /**
   * 日期筛选口径：logDate = 业务发生日期（为空时后端回退 createdAt）/ createdAt = 入账日期。
   * 不传 = createdAt（兼容旧调用）。
   */
  dateField?: "logDate" | "createdAt";
  /** 浏览器 IANA 时区（如 Asia/Shanghai），用于按用户设备自然日切分入账时间 */
  tz?: string;
}

// ===== 流水分析 =====
export interface AnalyzeBucket {
  plus: number;
  minus: number;
  net: number;
  count: number;
}
export interface AnalyzeMember extends AnalyzeBucket {
  id: string;
  name: string;
  /** 模板 id → 净分 */
  byTemplate: Record<string, number>;
}
export interface AnalyzeTemplate extends AnalyzeBucket {
  id: string;
  name: string;
}
export interface AnalyzeSlot extends AnalyzeBucket {
  id: string | null;
  name: string;
}
export interface AnalyzeTrend extends AnalyzeBucket {
  bucket: string;
}

export interface AnalyzeResult {
  summary: AnalyzeBucket & { memberCount: number };
  members: AnalyzeMember[];
  templates: AnalyzeTemplate[];
  slots: AnalyzeSlot[];
  trend: AnalyzeTrend[];
  trendInterval: "day" | "month";
}

// ===== 组织 =====
export const orgApi = {
  /** 我相关的组织（我是 owner 或成员） */
  /** 当前用户在各组织的管理权限快照：owner/superadmin → perms=["*"]；组织用户 → 授权键数组 */
  myPerms: () =>
    request<{ superadmin: boolean; orgs: Record<string, { owner: boolean; perms: string[] }> }>({
      method: "GET",
      url: "/org/my/perms",
    }),
  myOrgs: (params?: { page?: number; pageSize?: number }) =>
    request<Paged<Org>>({ method: "GET", url: "/org/info", params }),
  /** 全部组织（仅 superadmin；关键词/状态筛选，分页） */
  allOrgs: (params?: { keyword?: string; active?: "1" | "0"; page?: number; pageSize?: number }) =>
    request<Paged<Org>>({ method: "GET", url: "/org/all", params }),
  /** 组织批量归档/还原（仅 superadmin）：逐个执行，返回成功数与失败明细 */
  batchOrgs: (data: { ids: string[]; action: "archive" | "restore"; archiveReason?: string }) =>
    request<{ total: number; succeeded: number; failed: { id: string; error: string }[] }>({
      method: "POST",
      url: "/org/all/batch",
      data,
    }),
  /** 组织详情（owner / superadmin / 组织成员可见，含统计） */
  detail: (id: string) => request<Org>({ method: "GET", url: "/org/info", params: { id } }),
  create: (name: string, description?: string) =>
    request<Org>({ method: "POST", url: "/org/info", data: { name, description } }),
  update: (id: string, data: { name?: string; description?: string | null; active?: boolean; archiveReason?: string; publicStats?: boolean; altchaStrength?: number | null; publicVerifyTtlMin?: number | null; /** 访问密码明文（服务端哈希存储；null = 清除；不传 = 不变） */ publicAccessCode?: string | null; /** 访问提示文案（null = 恢复默认） */ publicAccessHint?: string | null }) =>
    request<Org>({ method: "PATCH", url: "/org/info", params: { id }, data }),
  /** 公示页：人机验证通过后凭 altcha payload 换取短时访问令牌（x-public-token） */
  publicAccess: (orgId: string, altcha: string, code?: string) =>
    request<PublicAccess>({ method: "POST", url: `/org/public/${orgId}/access`, data: { altcha, ...(code ? { code } : {}) } }),
  /** 公示分析页（免登录，仅当组织开启 publicStats）；startDate/endDate 可选（不传 = 全部） */
  publicStats: (orgId: string, params?: { startDate?: string; endDate?: string; dateField?: "createdAt" | "logDate" }) =>
    request<PublicOrgStatsData>({ method: "GET", url: `/org/public/${orgId}`, params }),
  /** 公示页：成员积分榜（免登录，分页）；sort=rangeNet 范围净分 / balance 累计余额 */
  publicMemberRank: (
    orgId: string,
    params?: {
      page?: number;
      pageSize?: number;
      sort?: "rangeNet" | "balance";
      order?: "asc" | "desc";
      startDate?: string;
      endDate?: string;
      dateField?: "createdAt" | "logDate";
      q?: string;
      groupId?: string;
      workId?: string;
      template?: string;
      slot?: string;
    }
  ) => request<PublicMemberRankData>({ method: "GET", url: `/org/public/${orgId}/members`, params }),
  /** 公示页：筛选分类目录（分组/工作/模板/时段，免登录） */
  publicCategories: (orgId: string) => request<PublicCategories>({ method: "GET", url: `/org/public/${orgId}/categories` }),
  /** 公示页：成员详细流水（免登录，仅当组织开启 publicStats） */
  publicMemberLogs: (
    orgId: string,
    orgMemberId: string,
    params?: {
      page?: number;
      pageSize?: number;
      startDate?: string;
      endDate?: string;
      dateField?: "createdAt" | "logDate";
      template?: string;
      slot?: string;
    }
  ) => request<PublicMemberDetail>({ method: "GET", url: `/org/public/${orgId}/member/${orgMemberId}`, params }),
  /** 公示页：单条流水详情（免登录；按 id 取完整备注/原因，供列表点击进详情） */
  publicLogDetail: (orgId: string, logId: string) =>
    request<PublicLogDetail>({ method: "GET", url: `/org/public/${orgId}/log/${logId}` }),
  /** 公示页：全组织积分记录流（免登录，分页，仅 active 流水） */
  publicLogs: (
    orgId: string,
    params?: {
      page?: number;
      pageSize?: number;
      startDate?: string;
      endDate?: string;
      dateField?: "createdAt" | "logDate";
      q?: string;
      groupId?: string;
      workId?: string;
      template?: string;
      slot?: string;
    }
  ) => request<PublicLogsData>({ method: "GET", url: `/org/public/${orgId}/logs`, params }),
  /** 公示页：组织公告（免登录，需 public token；已读由客户端 localStorage 按公告 id 记录） */
  publicAlerts: (orgId: string) => request<{ list: Alert[] }>({ method: "GET", url: `/org/public/${orgId}/alerts` }),
  /** 公示页：XLSX 导出元信息（服务器缓存表格的生成时间；不触发生成） */
  publicExportMeta: (orgId: string) =>
    request<{ generatedAt: string | null; sizeBytes: number | null; ttlHours: number }>({
      method: "GET",
      url: `/org/public/${orgId}/export`,
      params: { meta: 1 },
    }),
  /** 公示页：下载 XLSX 公示表格（服务器定期缓存的整表，不支持自选时间范围） */
  publicExportDownload: (orgId: string) => download(`/org/public/${orgId}/export`, {}, 120_000),

  // ---- 组织公告（GET 仅登录即可读启用中的，POST owner/superadmin） ----
  listAlerts: (orgId: string, params?: { page?: number; pageSize?: number }) =>
    request<Paged<Alert>>({ method: "GET", url: "/org/alert", params: { orgId, ...params } }),
  createAlert: (orgId: string, content: string, opts?: { isPopup?: boolean }) =>
    request<Alert>({ method: "POST", url: "/org/alert", data: { orgId, content, isPopup: opts?.isPopup ?? false } }),

  // ---- 组织成员 ----
  /** 成员列表筛选参数（与导出共用） */
  listUsers: (
    orgId: string,
    params?: {
      page?: number;
      pageSize?: number;
      /** 关键词：姓名/描述/绑定邮箱 */
      q?: string;
      /** true 未归档（默认）/ false 已归档 / all 含归档 */
      active?: boolean | "all";
      bound?: "yes" | "no";
      groupId?: string;
      workTemplateId?: string;
      minPoint?: number;
      maxPoint?: number;
      sort?: "createdAt" | "name" | "point";
      order?: "asc" | "desc";
    }
  ) =>
    request<Paged<OrgMember>>({
      method: "GET",
      url: "/org/manage/user",
      params: { orgId, ...params },
    }),
  createUser: (data: {
    orgId: string;
    name: string;
    description?: string;
    userId?: string | null;
    active?: boolean;
    /** 成员级权限键（白名单见 systemApi.getPermissions().member） */
    permissions?: string[] | null;
  }) => request<OrgMember>({ method: "POST", url: "/org/manage/user", data }),
  /** 批量添加成员（姓名用空格/换行分隔，后端再去重/跳重）；返回创建与跳过明细 */
  createUsersBatch: (data: { orgId: string; names: string[]; description?: string; active?: boolean }) =>
    request<{ created: { id: string; name: string }[]; skipped: { name: string; reason: string }[] }>({
      method: "POST",
      url: "/org/manage/user/batch",
      data,
    }),
  updateUser: (
    id: string,
    data: {
      orgId?: string;
      archiveReason?: string | null;
      name?: string;
      description?: string | null;
      userId?: string | null;
      active?: boolean;
      gender?: "male" | "female" | null;
      phone?: string | null;
      email?: string | null;
      /** 成员级权限键（白名单见 systemApi.getPermissions().member；null/[] = 清空） */
      permissions?: string[] | null;
    }
  ) => request<OrgMember>({ method: "PATCH", url: `/org/manage/user/${id}`, data }),
  /** 组织用户列表（邀请加入、持 RBAC 权限；查看需 member.manage，编辑仅 owner/超管） */
  listOrgUsers: (orgId: string, params?: { page?: number; pageSize?: number }) =>
    request<Paged<OrgUser>>({ method: "GET", url: "/org/manage/orguser", params: { orgId, ...params } }),
  /** 可邀请的系统用户候选（owner/超管门；排除已是组织用户的账号） */
  candidates: (orgId: string, q?: string) =>
    request<{ list: { id: string; name: string; email: string; prems: string }[] }>({
      method: "GET",
      url: "/org/manage/orguser/candidates",
      params: { orgId, q },
    }),
  /** 成员绑定账号的候选（member.manage 门，非 owner 可用；排除已绑定本组织的账号） */
  bindCandidates: (orgId: string, q?: string) =>
    request<{ list: { id: string; name: string; email: string }[] }>({
      method: "GET",
      url: "/org/manage/user/bind-candidates",
      params: { orgId, q },
    }),
  /** 邀请系统用户加入组织（仅 owner/超管） */
  inviteOrgUser: (orgId: string, userId: string, permissions?: string[]) =>
    request<OrgUser>({ method: "POST", url: "/org/manage/orguser", data: { orgId, userId, permissions } }),
  /** 更新组织用户权限/启停（仅 owner/超管） */
  updateOrgUser: (id: string, data: { permissions?: string[]; active?: boolean }) =>
    request<OrgUser>({ method: "PATCH", url: `/org/manage/orguser/${id}`, data }),
  /** 移除组织用户（仅 owner/超管） */
  removeOrgUser: (id: string) => request<null>({ method: "DELETE", url: `/org/manage/orguser/${id}` }),
  /** 成员 + 余额 CSV 导出（与列表相同的筛选条件） */
  exportUsersUrl: (
    orgId: string,
    params?: {
      q?: string;
      active?: boolean;
      bound?: "yes" | "no";
      groupId?: string;
      workTemplateId?: string;
      minPoint?: number;
      maxPoint?: number;
      sort?: "createdAt" | "name" | "point";
      order?: "asc" | "desc";
    }
  ) => {
    const sp = new URLSearchParams({ orgId });
    if (params?.q) sp.set("q", params.q);
    if (params?.active !== undefined) sp.set("active", String(params.active));
    if (params?.bound) sp.set("bound", params.bound);
    if (params?.groupId) sp.set("groupId", params.groupId);
    if (params?.workTemplateId) sp.set("workTemplateId", params.workTemplateId);
    if (params?.minPoint !== undefined) sp.set("minPoint", String(params.minPoint));
    if (params?.maxPoint !== undefined) sp.set("maxPoint", String(params.maxPoint));
    if (params?.sort) sp.set("sort", params.sort);
    if (params?.order) sp.set("order", params.order);
    return `/api/org/manage/user/export?${sp.toString()}`;
  },

  /** 按流水重算组织全部成员余额（修复历史余额与流水不一致） */
  recalcPointBalance: (orgId: string) =>
    request<{
      scanned: number;
      fixed: number;
      orphanRemoved: number;
      changed: { name: string; before: number; after: number }[];
    }>({ method: "POST", url: "/org/manage/point/recalc", data: { orgId } }),

  // ---- 积分操作 ----
  /**
   * 发分成员选择器（轻量只读，仅需 org.point.exec）。
   * 只返回 id/姓名/描述/当前余额，不暴露手机号、邮箱、绑定账号等成员管理字段。
   */
  pointMembers: (
    orgId: string,
    params?: { page?: number; pageSize?: number; q?: string }
  ) =>
    request<Paged<PointMemberOption>>({
      method: "GET",
      url: "/org/manage/point/members",
      params: { orgId, ...params },
    }),

  /**
   * 积分操作（加分/扣分，point 可正可负）；可选关联积分模板与时段。
   * files：可选附件（每个 ≤ 5MB，≤ 5 个）；有附件时走 multipart，无附件保持 JSON。
   * 流水归档/恢复请用 archivePointLog。
   */
  execPoint: (
    data: {
      orgId: string;
      orgMemberId: string;
      action: "add";
      point: number;
      note?: string;
      pointTemplateId?: string;
      timeSlotId?: string;
      /** 业务发生日期（ISO 字符串，如 2026-11-04；空 = 入账时间） */
      logDate?: string | null;
    },
    files?: File[]
  ) => {
    if (!files?.length) {
      return request<ExecPointResult>({ method: "POST", url: "/org/manage/point/exec", data });
    }
    const fd = new FormData();
    fd.append("data", JSON.stringify(data));
    for (const f of files) fd.append("files", f);
    return request<ExecPointResult>({
      method: "POST",
      url: "/org/manage/point/exec",
      data: fd,
      timeout: 60000,
    });
  },

  /**
   * 批量积分操作（集合提交，单请求完成整批）：全员同一分值/模板/时段/备注/附件。
   * files：可选附件（每个 ≤ 5MB，≤ 5 个），同一组附件会挂到每名成员的流水。
   * 返回成功明细与跳过明细（不存在/已归档的成员被跳过，不影响其余成员）。
   */
  execPointBatch: (
    data: {
      orgId: string;
      orgMemberIds: string[];
      action: "add";
      point: number;
      note?: string;
      pointTemplateId?: string;
      timeSlotId?: string;
      /** 业务发生日期（ISO 字符串，如 2026-11-04；空 = 入账时间） */
      logDate?: string | null;
    },
    files?: File[]
  ) => {
    if (!files?.length) {
      return request<ExecPointBatchResult>({ method: "POST", url: "/org/manage/point/exec-batch", data, timeout: 60000 });
    }
    const fd = new FormData();
    fd.append("data", JSON.stringify(data));
    for (const f of files) fd.append("files", f);
    return request<ExecPointBatchResult>({
      method: "POST",
      url: "/org/manage/point/exec-batch",
      data: fd,
      timeout: 60000,
    });
  },

  /** 组织积分统计（成员数/总余额/本月发放扣除/今日操作数） */
  orgPointStats: (orgId: string) =>
    request<{
      memberTotal: number;
      memberActive: number;
      memberDisabled: number;
      totalBalance: number;
      monthEarned: number;
      monthSpent: number;
      monthNet: number;
      todayCount: number;
    }>({ method: "GET", url: "/org/manage/point/stats", params: { orgId } }),
  /** 成员个人统计：汇总 + 按日趋势 + 模板分布 */
  memberStats: (id: string) =>
    request<{
      user: {
        id: string;
        name: string;
        description: string | null;
        active: boolean;
        createdAt: string;
        boundEmail: string | null;
        /** Prisma 全字段返回（仅部分端使用） */
        phone?: string | null;
        email?: string | null;
        gender?: string | null;
        /** 成员级权限（原始 JSON 串；仅绑定账号的成员生效） */
        permissions?: string | null;
      };
      balance: number;
      summary: {
        logCount: number;
        activeCount: number;
        earned: number;
        spent: number;
        archiveCount: number;
        archiveTotal: number;
        firstLogAt: string | null;
        lastLogAt: string | null;
        activeDays: number;
      };
      trend: { date: string; delta: number; cumulative: number }[];
      templateStats: { id: string | null; name: string; earned: number; spent: number; count: number }[];
      slotStats?: { id: string | null; name: string; earned: number; spent: number; count: number }[];
    }>({ method: "GET", url: `/org/manage/user/${id}/stats` }),

  listPointLogs: (
    orgId: string,
    params?: PointLogQuery & { page?: number; pageSize?: number; /** 入账时间排序 */ order?: "asc" | "desc" }
  ) =>
    request<Paged<PointLog>>({
      method: "GET",
      url: "/org/manage/point/log",
      params: { orgId, ...params },
    }),
  /** 流水分析聚合（排行/透视/构成/趋势一次返回） */
  analyze: (orgId: string, params?: PointLogQuery) =>
    request<AnalyzeResult>({
      method: "GET",
      url: "/org/manage/point/analyze",
      params: { orgId, ...params },
    }),
  /**
   * 归档/恢复单条积分流水（事务，余额同步）。
   * 归档必须填写原因（archiveReason）；恢复时原因自动清空。
   * 余额 = 全部 active 流水之和；归档该笔退出计算，恢复重新计入。
   * overrides（仅恢复时有效）：可选传入 point/pointTemplateId/timeSlotId/note 对分值、模板、时段、备注进行更正。
   */
  archivePointLog: (
    id: string,
    active: boolean,
    reason?: string,
    overrides?: { point?: number; pointTemplateId?: string; timeSlotId?: string; note?: string; logDate?: string }
  ) =>
    request<{ log: PointLog; balance: number }>({
      method: "PATCH",
      url: `/org/manage/point/log/${id}`,
      data: active ? { active, restoreReason: reason, ...overrides } : { active, archiveReason: reason },
    }),
  /**
   * 批量归档/恢复/修正（一次请求，逐条可带覆盖字段）。
   * 修正遇到并发归档的流水会自动按「恢复 + 更正」处理，结果里 autoRestored 计数。
   */
  batchAdjustPointLogs: (data: {
    action: "archive" | "restore" | "correct";
    reason?: string;
    items: Array<{
      id: string;
      point?: number;
      pointTemplateId?: string;
      timeSlotId?: string;
      note?: string;
      logDate?: string;
    }>;
  }) =>
    request<{
      results: { id: string; ok: boolean; skipped?: boolean; eventType?: string; error?: string }[];
      okCount: number;
      failCount: number;
      autoRestored?: number;
    }>({ method: "POST", url: "/org/manage/point/log/batch", data }),
  /** 批量归档/恢复流水（旧协议；逐条独立、统一原因） */
  batchArchivePointLog: (ids: string[], active: boolean, reason: string) =>
    request<{ results: { id: string; ok: boolean; skipped?: boolean; error?: string }[]; okCount: number; failCount: number }>({
      method: "POST",
      url: "/org/manage/point/log/batch",
      data: { ids, active, reason },
    }),
  /**
   * 流水 CSV 导出（与列表完全相同的筛选条件）。
   * 注意：direction/templateId/dateField/order 必须一并带上，否则导出内容会比页面多/少，
   * 出现「页面只剩加分，导出的表里却有扣分」这类对不上的问题。
   */
  exportPointLogsUrl: (orgId: string, params?: PointLogQuery & { order?: "asc" | "desc" }) => {
    const sp = new URLSearchParams({ orgId });
    if (params?.orgMemberId) sp.set("orgMemberId", params.orgMemberId);
    if (params?.startDate) sp.set("startDate", params.startDate);
    if (params?.endDate) sp.set("endDate", params.endDate);
    if (params?.type) sp.set("type", params.type);
    if (params?.timeSlotId) sp.set("timeSlotId", params.timeSlotId);
    if (params?.templateId) sp.set("templateId", params.templateId);
    if (params?.direction) sp.set("direction", params.direction);
    if (params?.dateField) sp.set("dateField", params.dateField);
    if (params?.tz) sp.set("tz", params.tz);
    if (params?.order) sp.set("order", params.order);
    return `/api/org/manage/point/log/export?${sp.toString()}`;
  },
  /** 流水 CSV 导出为 Blob（带页面级错误处理；参数与列表筛选完全一致） */
  downloadPointLogs: (orgId: string, params?: PointLogQuery & { order?: "asc" | "desc" }) =>
    download("/org/manage/point/log/export", {
      orgId,
      ...(params?.orgMemberId ? { orgMemberId: params.orgMemberId } : {}),
      ...(params?.startDate ? { startDate: params.startDate } : {}),
      ...(params?.endDate ? { endDate: params.endDate } : {}),
      ...(params?.type ? { type: params.type } : {}),
      ...(params?.timeSlotId ? { timeSlotId: params.timeSlotId } : {}),
      ...(params?.templateId ? { templateId: params.templateId } : {}),
      ...(params?.direction ? { direction: params.direction } : {}),
      ...(params?.dateField ? { dateField: params.dateField } : {}),
      ...(params?.tz ? { tz: params.tz } : {}),
      ...(params?.order ? { order: params.order } : {}),
    }),
  /** 单条流水详情（含成员/模板/时段/附件） */
  getPointLog: (id: string) =>
    request<PointLog>({ method: "GET", url: `/org/manage/point/log/${id}` }),
  /** 附件下载/预览地址（cookie 鉴权，图片 inline 预览，?download=1 强制下载） */
  attachmentUrl: (id: string, download = false) =>
    `/api/org/manage/point/attachment/${id}${download ? "?download=1" : ""}`,

  // ---- 积分模板 ----
  listTemplates: (orgId: string, params?: { page?: number; pageSize?: number; /** true 未归档（默认）/ false 已归档 */ active?: boolean }) =>
    request<Paged<PointTemplate>>({
      method: "GET",
      url: "/org/manage/point/template",
      params: { orgId, ...params },
    }),
  createTemplate: (data: {
    orgId: string;
    name: string;
    point: number;
    minPoint?: number | null;
    maxPoint?: number | null;
    description?: string;
    workTemplateId?: string | null;
  }) => request<PointTemplate>({ method: "POST", url: "/org/manage/point/template", data }),
  updateTemplate: (
    id: string,
    data: {
      orgId?: string;
      archiveReason?: string | null;
      name?: string;
      point?: number;
      minPoint?: number | null;
      maxPoint?: number | null;
      description?: string | null;
      workTemplateId?: string | null;
      active?: boolean;
    }
  ) => request<PointTemplate>({ method: "PATCH", url: `/org/manage/point/template/${id}`, data }),
  // ---- 时段配置 ----
  listTimeSlots: (orgId: string, params?: { page?: number; pageSize?: number; /** true 未归档（默认）/ false 已归档 */ active?: boolean }) =>
    request<Paged<TimeSlot>>({
      method: "GET",
      url: "/org/manage/timeslot",
      params: { orgId, ...params },
    }),
  createTimeSlot: (data: {
    orgId: string;
    name: string;
    startTime?: string | null;
    endTime?: string | null;
    sort?: number;
    active?: boolean;
  }) => request<TimeSlot>({ method: "POST", url: "/org/manage/timeslot", data }),
  updateTimeSlot: (
    id: string,
    data: {
      orgId?: string;
      archiveReason?: string | null;
      name?: string;
      startTime?: string | null;
      endTime?: string | null;
      sort?: number;
      active?: boolean;
    }
  ) => request<TimeSlot>({ method: "PATCH", url: `/org/manage/timeslot/${id}`, data }),
  // ---- 工作模板 ----
  listWorks: (orgId: string, params?: { page?: number; pageSize?: number; /** true 未归档（默认）/ false 已归档 */ active?: boolean }) =>
    request<Paged<WorkTemplate>>({
      method: "GET",
      url: "/org/manage/work",
      params: { orgId, ...params },
    }),
  createWork: (data: { orgId: string; name: string; description?: string; active?: boolean }) =>
    request<WorkTemplate>({ method: "POST", url: "/org/manage/work", data }),
  updateWork: (
    id: string,
    data: { orgId?: string; archiveReason?: string | null; name?: string; description?: string | null; active?: boolean }
  ) => request<WorkTemplate>({ method: "PATCH", url: `/org/manage/work/${id}`, data }),
  // ---- 组预设 ----
  listGroups: (orgId: string, params?: { page?: number; pageSize?: number; /** true 未归档（默认）/ false 已归档 */ active?: boolean }) =>
    request<Paged<GroupPreset>>({
      method: "GET",
      url: "/org/manage/group",
      params: { orgId, ...params },
    }),
  createGroup: (data: { orgId: string; name: string; description?: string; active?: boolean }) =>
    request<GroupPreset>({ method: "POST", url: "/org/manage/group", data }),
  updateGroup: (
    id: string,
    data: { orgId?: string; archiveReason?: string | null; name?: string; description?: string | null; active?: boolean }
  ) => request<GroupPreset>({ method: "PATCH", url: `/org/manage/group/${id}`, data }),
  /** 添加组成员（成员 + 工作模板） */
  addGroupMember: (groupId: string, orgMemberId: string, workTemplateId: string) =>
    request<GroupMember>({
      method: "POST",
      url: `/org/manage/group/${groupId}/member`,
      data: { orgMemberId, workTemplateId },
    }),
  removeGroupMember: (groupId: string, memberId: string) =>
    request<null>({ method: "DELETE", url: `/org/manage/group/${groupId}/member/${memberId}` }),
  /**
   * 更新组成员：仅改 workTemplateId 为原地编辑；
   * groupId 与当前不同即为迁移（后端事务内移出原组并加入新组）
   */
  updateGroupMember: (groupId: string, memberId: string, data: { groupId?: string; workTemplateId?: string }) =>
    request<GroupMember>({
      method: "PATCH",
      url: `/org/manage/group/${groupId}/member/${memberId}`,
      data,
    }),

  // ---- 日程（管理端） ----
  schedule: {
    list: (
      orgId: string,
      params?: {
        page?: number;
        pageSize?: number;
        status?: string;
        /** 1 = 仅未处理且已过期 */
        expired?: string;
        orgMemberId?: string;
        timeSlotId?: string;
        q?: string;
        /** false = 已归档 */
        active?: string;
      }
    ) => request<Paged<Schedule>>({ method: "GET", url: "/org/manage/schedule", params: { orgId, ...params } }),
    create: (data: {
      orgId: string;
      title: string;
      content?: string | null;
      /** 主时段（兼容；与 timeSlotIds 合并去重） */
      timeSlotId?: string | null;
      /** 多时段：一条日程可含多个时段，每时段独立发奖励/负奖励各一次 */
      timeSlotIds?: string[];
      orgMemberId?: string | null;
      /** 多选池：批量目标成员（组已在前端展开） */
      orgMemberIds?: string[];
      /** 批次 id：向既有“组日程”追加成员时传入 */
      batchId?: string | null;
      /** 逐成员模板覆盖（key = orgMemberId） */
      memberOverrides?: Record<string, { workTemplateId?: string; pointTemplateId?: string; failPointTemplateId?: string }>;
      /** 代打卡人：允许代本次创建的全部日程提交申请的组织成员 id（可选） */
      proxyMemberIds?: string[];
      groupId?: string | null;
      workTemplateId?: string | null;
      pointTemplateId?: string | null;
      failPointTemplateId?: string | null;
      expireTime?: string | null;
    }) =>
      request<{ created: number; list: Schedule[] }>({
        method: "POST",
        url: "/org/manage/schedule",
        data,
      }),
    detail: (id: string) =>
      request<
        Schedule & { events: ScheduleEvent[]; changeRequests: ScheduleChangeRequest[] }
      >({ method: "GET", url: `/org/manage/schedule/${id}` }),
    update: (
      id: string,
      data: {
        title?: string;
        content?: string | null;
        timeSlotId?: string | null;
        /** 多时段重建（undefined = 不变；[] = 清空全部时段） */
        timeSlotIds?: string[];
        /** 批次 id（为单条日程补批次；null = 清除） */
        batchId?: string | null;
        /** 代打卡授权全量覆盖（undefined = 不变；[] = 清空） */
        proxyMemberIds?: string[];
        orgMemberId?: string | null;
        workTemplateId?: string | null;
        pointTemplateId?: string | null;
        failPointTemplateId?: string | null;
        expireTime?: string | null;
      }
    ) => request<Schedule>({ method: "PATCH", url: `/org/manage/schedule/${id}`, data }),
    archive: (id: string, active: boolean, archiveReason?: string) =>
      request<Schedule>({ method: "PATCH", url: `/org/manage/schedule/${id}/archive`, data: { active, archiveReason } }),
    /** 管理者直接标记完成/失败；若有待审申请则回写结论并关闭（closedRequests） */
    review: (
      id: string,
      data: {
        targetType: "done" | "failed";
        point?: number;
        content?: string;
        timeSlotIds?: string[];
        /** 直接标记状态但不结评发分：不按模板发放任何积分、不产生积分流水（仅整条结评支持） */
        noPoint?: boolean;
        /** 直审附件（先传后提的暂存附件 id，挂到申请事件上，成员端申请记录可见） */
        attachmentIds?: string[];
        /** 业务发生日期（YYYY-MM-DD；空 = 提交日） */
        logDate?: string;
      }
    ) =>
      request<{
        schedule: Schedule;
        issuedPoint: number | null;
        closedRequests?: number;
        /** 整条结评时：已有时段级发分 → 不再重复发分 */
        skippedPoints?: boolean;
        /** 时段级结评：所选时段全部处理完毕后日程自动完成 */
        autoCompleted?: boolean;
        /** 时段级结评：已发放过分值而被跳过的时段名 */
        skippedSlotNames?: string[];
      }>({
        method: "POST",
        url: `/org/manage/schedule/${id}/review`,
        data,
      }),
  },

  /** 日程状态变化申请（管理端队列） */
  scheduleRequest: {
    list: (
      orgId: string,
      params?: { page?: number; pageSize?: number; status?: string; active?: string }
    ) =>
      request<Paged<ScheduleChangeRequest>>({
        method: "GET",
        url: "/org/manage/schedule/request",
        params: { orgId, ...params },
      }),
    /** 审核：done 通过 / failed 驳回 / close 关闭 */
    review: (
      id: string,
      data: { result: "done" | "failed" | "close"; point?: number; content?: string; logDate?: string }
    ) =>
      request<{
        action: "done" | "failed" | "close";
        schedule?: Schedule;
        issuedPoint?: number | null;
      }>({ method: "POST", url: `/org/manage/schedule/request/${id}/review`, data }),
    archive: (id: string, active: boolean, archiveReason?: string) =>
      request<ScheduleChangeRequest>({
        method: "PATCH",
        url: `/org/manage/schedule/request/${id}`,
        data: { active, archiveReason },
      }),
  },

  // ---- 定时任务（管理端） ----
  scheduleTask: {
    list: (orgId: string, params?: { page?: number; pageSize?: number; active?: string }) =>
      request<Paged<ScheduledTask>>({
        method: "GET",
        url: "/org/manage/task",
        params: { orgId, ...params },
      }),
    detail: (id: string) =>
      request<ScheduledTask>({ method: "GET", url: `/org/manage/task/${id}` }),
    create: (data: Omit<TaskPayload, "orgId"> & { orgId: string }) =>
      request<ScheduledTask>({ method: "POST", url: "/org/manage/task", data }),
    update: (id: string, data: TaskPayload) =>
      request<ScheduledTask>({ method: "PATCH", url: `/org/manage/task/${id}`, data }),
    archive: (id: string, active: boolean, archiveReason?: string) =>
      request<ScheduledTask>({
        method: "PATCH",
        url: `/org/manage/task/${id}/archive`,
        data: { active, archiveReason },
      }),
    runNow: (id: string) =>
      request<{ run: ScheduledTaskRun; nextRunAt: string | null }>({
        method: "POST",
        url: `/org/manage/task/${id}/run`,
      }),
    runs: (id: string, params?: { page?: number; pageSize?: number; active?: string }) =>
      request<Paged<ScheduledTaskRun>>({
        method: "GET",
        url: `/org/manage/task/${id}/runs`,
        params,
      }),
    archiveRun: (taskId: string, runId: string, active: boolean, archiveReason?: string) =>
      request<ScheduledTaskRun>({
        method: "PATCH",
        url: `/org/manage/task/${taskId}/runs/${runId}`,
        data: { active, archiveReason },
      }),
  },

  // ---- 邮件投递目标（组织级） ----
  mailTargetList: (orgId: string) =>
    request<{ list: MailTarget[] }>({ method: "GET", url: "/org/manage/mailtarget", params: { orgId } }),
  mailTargetCreate: (data: { orgId: string; email: string; label?: string; categories?: string; reportMode?: string; active?: boolean }) =>
    request<MailTarget>({ method: "POST", url: "/org/manage/mailtarget", data }),
  mailTargetUpdate: (id: string, data: { email?: string; label?: string | null; categories?: string; reportMode?: string; active?: boolean }) =>
    request<MailTarget>({ method: "PATCH", url: `/org/manage/mailtarget/${id}`, data }),
  mailTargetRemove: (id: string) => request<{ deleted: boolean }>({ method: "DELETE", url: `/org/manage/mailtarget/${id}` }),
  mailTargetTest: (orgId: string) =>
    request<{ queued: number }>({ method: "POST", url: "/org/manage/mailtarget/test", data: { orgId } }),

  // ---- 我的日程（成员端） ----
  mySchedule: {
    list: (
      orgId: string,
      params?: { page?: number; pageSize?: number; status?: string; expired?: string; q?: string; /** 1 = 我被授权代打卡的日程 */ proxy?: string }
    ) =>
      request<Paged<Schedule> & { memberName: string }>({
        method: "GET",
        url: "/org/schedule",
        params: { orgId, ...params },
      }),
    detail: (id: string) =>
      request<
        Schedule & { events: ScheduleEvent[]; changeRequests: ScheduleChangeRequest[] }
      >({ method: "GET", url: `/org/schedule/${id}` }),
    /** 提交完成/失败申请（带附件时走 multipart） */
    submit: (
      id: string,
      data: { targetType: "done" | "failed"; scheduleSlotId?: string; title?: string; content?: string; point?: number },
      files?: File[]
    ) => {
      if (!files?.length) {
        return request<ScheduleChangeRequest>({
          method: "POST",
          url: `/org/schedule/${id}/request`,
          data,
        });
      }
      const fd = new FormData();
      fd.append("data", JSON.stringify(data));
      for (const f of files) fd.append("files", f);
      return request<ScheduleChangeRequest>({
        method: "POST",
        url: `/org/schedule/${id}/request`,
        data: fd,
        timeout: 60000,
      });
    },
  },

  /** 日程申请附件下载/预览地址（管理者/提交人/目标成员可访问） */
  scheduleAttachmentUrl: (id: string, download = false) =>
    `/api/org/schedule/attachment/${id}${download ? "?download=1" : ""}`,

  /** 日程场景轻量目标列表（成员/分组；仅需日程读权限，供日程创建/换人选择器使用） */
  scheduleTargets: (
    orgId: string,
    params?: { kind?: "member" | "group"; q?: string; page?: number; pageSize?: number }
  ) =>
    request<Paged<ScheduleTarget>>({
      method: "GET",
      url: "/org/manage/schedule/targets",
      params: { orgId, kind: "member", ...params },
    }),
};

/** 定时任务创建/编辑载荷 */
export interface TaskTargetInput {
  kind: "member" | "group";
  orgMemberId?: string | null;
  groupId?: string | null;
  /** 逐目标模板覆盖（空 = 跟随任务全局） */
  workTemplateId?: string | null;
  pointTemplateId?: string | null;
  failPointTemplateId?: string | null;
}

export interface TaskPayload {
  name: string;
  triggerType: "once" | "daily" | "weekly" | "monthly" | "yearly" | "member_created";
  runTime?: string | null;
  weekday?: number | null;
  dayOfMonth?: number | null;
  month?: number | null;
  onceAt?: string | null;
  actionType: "schedule" | "point" | "backup";
  /** 系统级任务可省略（仅超管，仅 backup 动作） */
  orgId?: string | null;
  /** 旧单目标（兼容）；多选池提交 targets 时可省略 */
  targetType?: "user" | "group" | "all";
  targetUserId?: string | null;
  targetGroupId?: string | null;
  /** 多目标池：固定成员 + 动态组混合（组执行时展开） */
  targets?: TaskTargetInput[];
  title?: string | null;
  content?: string | null;
  timeSlotId?: string | null;
  /** 多时段：生成日程包含多个时段，每时段独立发奖励/负奖励各一次 */
  timeSlotIds?: string[];
  workTemplateId?: string | null;
  pointTemplateId?: string | null;
  failPointTemplateId?: string | null;
  /** actionType=point：实际发放分值（空 = 模板默认分；0 = 仅记录） */
  point?: number | null;
  expireHours?: number | null;
  /** actionType=schedule：触发生成的日程统一写入的代打卡授权（多个，可选） */
  proxyMemberIds?: string[];
  // ---- 邮件备份（actionType=backup）----
  backupScope?: "all" | "org" | "users" | "public" | "archive";
  backupFormat?: "xlsx" | "json" | "csv";
  backupOrgId?: string | null;
  backupDataset?: string;
  backupTargetScope?: "system" | "org" | "both";
}

/** 邮件投递目标 */
export interface MailTarget {
  id: string;
  scope: "system" | "org";
  orgId: string | null;
  email: string;
  label: string | null;
  categories: string;
  reportMode: "realtime" | "digest" | "off";
  active: boolean;
  createdAt: string;
}

// ===== 系统配置 =====
/** 系统状态总览（仅 superadmin）：运行时资源/请求计数/登录计数/数据统计 */
export interface SystemStatus {
  runtime: {
    uptimeSec: number;
    startedAt: string;
    nodeVersion: string;
    platform: string;
    cpuCount: number;
    loadavg: number[];
    memory: { rssMB: number; heapUsedMB: number; totalMB: number; freeMB: number };
  };
  requests: { total: number; ok: number; clientError: number; serverError: number };
  logins: { success: number; failed: number };
  stats: {
    users: number;
    activeUsers: number;
    orgs: number;
    activeOrgs: number;
    orgMembers: number;
    activeOrgUsers: number;
    pointLogs: number;
    activePointLogs: number;
    schedules: number;
    auditLogs: number;
    loginAudit: number;
  };
}

// ===== RBAC 权限目录 =====
export interface PermDef {
  key: string;
  label: string;
  desc: string;
}
export interface PermTemplate {
  key: string;
  name: string;
  description: string;
  permissions: string[];
}
export interface PermissionCatalog {
  system: PermDef[];
  org: PermDef[];
  /** 成员级权限白名单（授予对象：绑定账号的组织成员） */
  member: PermDef[];
  templates: { system: PermTemplate[]; org: PermTemplate[] };
}

export const systemApi = {
  /** RBAC 权限目录 + 默认模板（登录即可读） */
  getPermissions: () => request<PermissionCatalog>({ method: "GET", url: "/system/permissions" }),
  /** 系统状态总览（仅 superadmin；DB 统计服务端 60s 缓存） */
  getStatus: () => request<SystemStatus>({ method: "GET", url: "/system/status" }),
  /** 系统配置（SMTP、altcha 密钥等敏感项，仅 superadmin） */
  getConfig: () => request<Record<string, string>>({ method: "GET", url: "/system/config" }),
  setConfig: (key: string, value: string) =>
    request<{ id: string; key: string; value: string }>({
      method: "PUT",
      url: "/system/config",
      data: { key, value },
    }),
  /** 公共配置（站点展示等，读取公开，写入 admin+） */
  getCfg: () => request<Record<string, string>>({ method: "GET", url: "/system/cfg" }),
  setCfg: (key: string, value: string) =>
    request<{ id: string; key: string; value: string }>({
      method: "PUT",
      url: "/system/cfg",
      data: { key, value },
    }),
  /** 系统设置（表单化，仅 superadmin）：读视图 / 批量保存 / 测试邮件 */
  getSettings: () => request<{ items: SystemSettingItem[] }>({ method: "GET", url: "/system/settings" }),
  setSettings: (values: Record<string, string>) =>
    request<{ changed: string[] }>({ method: "PUT", url: "/system/settings", data: { values } }),
  testMail: (to?: string) =>
    request<{ dev: boolean; message: string }>({ method: "POST", url: "/system/settings", data: to ? { to } : {} }),
  /** 首页公开组织列表（免登录，登录页可拉取） */
  publicOrgs: () => request<{ list: PublicOrgItem[] }>({ method: "GET", url: "/public/orgs" }),
  /** 上传限制（免登录）：单文件 MB / 单次个数，来自系统设置 */
  uploadLimits: () => request<{ maxSizeMb: number; maxCount: number }>({ method: "GET", url: "/public/upload-limits" }),
  /** 邮件通知队列（仅超管）：列表 + 统计 */
  mailQueue: (params: { status?: string; kind?: string; page?: number; pageSize?: number }) =>
    request<MailQueueResp>({ method: "GET", url: "/system/notify/queue", params }),
  /** 队列操作：retry/delete/clearSent/clearDead/dispatch */
  mailQueueAction: (action: "retry" | "delete" | "clearSent" | "clearDead" | "dispatch", id?: string) =>
    request<{ retried?: number; deleted?: number; dispatched?: { sent: number; failed: number; dead: number } }>({
      method: "POST",
      url: "/system/notify/queue",
      data: { action, ...(id ? { id } : {}) },
    }),
  // ---- 邮件投递目标（系统级，仅超管） ----
  mailTargetList: () => request<{ list: MailTarget[] }>({ method: "GET", url: "/system/mailtarget" }),
  mailTargetCreate: (data: { email: string; label?: string; categories?: string; reportMode?: string; active?: boolean }) =>
    request<MailTarget>({ method: "POST", url: "/system/mailtarget", data }),
  mailTargetUpdate: (id: string, data: { email?: string; label?: string | null; categories?: string; reportMode?: string; active?: boolean }) =>
    request<MailTarget>({ method: "PATCH", url: `/system/mailtarget/${id}`, data }),
  mailTargetRemove: (id: string) => request<{ deleted: boolean }>({ method: "DELETE", url: `/system/mailtarget/${id}` }),
  mailTargetTest: (scope: "system" | "org", orgId?: string) =>
    request<{ queued: number }>({ method: "POST", url: "/system/mailtarget/test", data: { scope, ...(orgId ? { orgId } : {}) } }),
  // ---- 调度器健康（看门狗心跳，仅超管） ----
  schedulerStatus: () =>
    request<{ beatAt: string | null; stale: boolean; staleMs: number; load: LoadSnapshot | null }>({
      method: "GET",
      url: "/system/scheduler",
    }),
  // ---- 系统级定时任务（仅超管，仅 backup 动作） ----
  taskList: (params?: { page?: number; pageSize?: number; active?: string }) =>
    request<Paged<ScheduledTask>>({ method: "GET", url: "/system/task", params }),
  taskCreate: (data: TaskPayload) => request<ScheduledTask>({ method: "POST", url: "/system/task", data }),
  taskUpdate: (id: string, data: TaskPayload) => request<ScheduledTask>({ method: "PATCH", url: `/system/task/${id}`, data }),
  taskArchive: (id: string, active: boolean, archiveReason?: string) =>
    request<ScheduledTask>({ method: "POST", url: `/system/task/${id}/archive`, data: { active, archiveReason } }),
  taskRunNow: (id: string) =>
    request<{ run: ScheduledTaskRun; nextRunAt: string | null }>({ method: "POST", url: `/system/task/${id}/run` }),
  taskRuns: (id: string, params?: { page?: number; pageSize?: number; active?: string }) =>
    request<Paged<ScheduledTaskRun>>({ method: "GET", url: `/system/task/${id}/runs`, params }),
};

export interface LoadSnapshot {
  env: { inContainer: boolean; ctCpuCores: number | null; ctMemLimitMB: number | null; cgroupV2: boolean };
  sampledAt: string;
  host: { cpuPct: number | null; memPct: number; totalMemMB: number };
  container: { cpuPct: number | null; memPct: number | null } | null;
  diskPct: number | null;
  diskPath: string;
  ioMbps: number | null;
}

// ===== 通知订阅（登录用户） =====
export interface NotifyPref {
  id: string;
  userId: string;
  pointChange: string;
  schedule: string;
  reviewPending: string;
  reviewResult: string;
  notice: string;
  /** 被代打提醒 "1"/"0" */
  clockProxy: string;
  quietStart: string | null;
  quietEnd: string | null;
  updatedAt: string;
}

export interface MailJobItem {
  id: string;
  to: string;
  subject: string;
  text: string;
  kind: string;
  orgId: string | null;
  userId: string | null;
  status: string;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string;
  lastError: string | null;
  sentAt: string | null;
  createdAt: string;
  /** 附件（backup 类邮件） */
  attachmentName?: string | null;
}

export interface MailQueueResp {
  stats: { pending: number; sending: number; sent: number; failed: number; dead: number };
  list: MailJobItem[];
  total: number;
  page: number;
  pageSize: number;
}

// ===== 审计日志 =====
/** 审计操作主体：谁在什么环境下操作（同环境去重复用，审计日志引用绑定） */
export interface AuditActor {
  id: string;
  ip: string | null;
  userAgent: string | null;
  browser: string | null;
  os: string | null;
  /** desktop | mobile | tablet | bot */
  device: string | null;
  clientId: string | null;
  referer: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface AuditLog {
  id: string;
  orgId: string | null;
  scope: string;
  action: string;
  targetType: string;
  targetId: string;
  targetLabel: string | null;
  /** user 用户操作 / system 系统执行 */
  operatorType: "user" | "system";
  operatorUserId: string | null;
  operatorName: string | null;
  operatorActor?: AuditActor | null;
  detail?: Record<string, unknown> | null;
  createdAt: string;
}

/** 审计操作环境聚合（主体 + 在该组织/全局的操作统计） */
export interface AuditActorSummary extends AuditActor {
  /** 操作次数 */
  logCount: number;
  /** 最近一次操作时间 */
  lastLogAt: string | null;
  /** 用过该环境的不同用户数 */
  userCount: number;
}

export const auditApi = {
  /** 组织内操作（管理者）；不传 orgId 则查全局（仅 superadmin） */
  list: (
    params: {
      orgId?: string;
      scope?: string;
      action?: string;
      operatorType?: string;
      operatorUserId?: string;
      operatorActorId?: string;
      q?: string;
      startDate?: string;
      endDate?: string;
      page?: number;
      pageSize?: number;
    } = {}
  ) => request<Paged<AuditLog>>({ method: "GET", url: "/audit", params }),
  /** 操作环境聚合视图（最近一次操作时间倒序，最多 200 条） */
  actors: (params: { orgId?: string } = {}) =>
    request<{ total: number; list: AuditActorSummary[] }>({ method: "GET", url: "/audit/actors", params }),
  /** 导出 CSV（与 list 同筛选；后端上限 10000 条） */
  exportCsv: (params: { orgId?: string; scope?: string; operatorType?: string; q?: string; startDate?: string; endDate?: string; operatorActorId?: string } = {}) =>
    download("/audit/export", params),
};

// ===== 积分申请（部长/管理员代成员提交，审核通过落地积分流水） =====

/** 积分申请状态：open 受理中 / approved 已通过 / rejected 已驳回 / cancelled 已撤销 */
export type PointRequestStatus = "open" | "approved" | "rejected" | "cancelled";

export interface PointRequest {
  id: string;
  orgId: string;
  /** 积分对象成员（积分落到该成员头上） */
  orgMember: { id: string; name: string; user?: { id?: string; name?: string } | null };
  status: PointRequestStatus;
  pointTemplateId: string | null;
  pointTemplate?: { id: string; name: string } | null;
  /** 申请分值 */
  point: number;
  /** 业务发生日期（申请人指定；空 = 入账时间） */
  logDate: string | null;
  content: string | null;
  /** 审核意见 */
  reviewContent: string | null;
  /** 实际发放分值（通过后回写） */
  issuedPoint: number | null;
  /** 落地流水 */
  pointLog?: { id: string } | null;
  /** 审核人 */
  reviewer?: { name: string } | null;
  reviewedAt: string | null;
  submitter?: { id: string; name: string } | null;
  createdAt: string;
  updatedAt: string;
  attachments: { id: string; fileName: string; fileSize: number; mimeType: string }[];
}

export interface PointRequestSubmitInput {
  orgId: string;
  /** 积分对象成员（给谁申请） */
  targetOrgMemberId: string;
  pointTemplateId?: string | null;
  point: number;
  content?: string;
  /** 暂存附件 id（JSON 提交时） */
  attachmentIds?: string[];
  /** 业务发生日期（ISO 字符串，如 2026-11-04；空 = 入账时间） */
  logDate?: string | null;
}

export const pointRequestApi = {
  /** 我提交的申请（分页） */
  mine: (orgId: string, params?: { page?: number; pageSize?: number }) =>
    request<Paged<PointRequest>>({ method: "GET", url: "/org/point-request", params: { orgId, scope: "mine", ...params } }),
  /** 待审列表（需 org.point.review；分页） */
  pending: (orgId: string, params?: { page?: number; pageSize?: number }) =>
    request<Paged<PointRequest>>({ method: "GET", url: "/org/point-request", params: { orgId, scope: "pending", ...params } }),
  /** 已审历史（需 org.point.review；分页） */
  reviewed: (orgId: string, params?: { page?: number; pageSize?: number; status?: "approved" | "rejected" }) =>
    request<Paged<PointRequest>>({ method: "GET", url: "/org/point-request", params: { orgId, scope: "reviewed", ...params } }),
  /** 可申请成员（申请页选人用；申请/审核权限均可读） */
  members: (orgId: string, params?: { q?: string }) =>
    request<Paged<{ id: string; name: string; user?: { id: string } | null }>>({
      method: "GET",
      url: "/org/point-request",
      params: { orgId, scope: "members", ...params },
    }),
  /** 详情（提交人 / 积分对象 / 审核者） */
  detail: (id: string) => request<PointRequest>({ method: "GET", url: `/org/point-request/${id}` }),
  /** 提交申请（multipart 附件走 data 字段 + files） */
  submit: (input: PointRequestSubmitInput, files?: File[]) => {
    if (files?.length) {
      const form = new FormData();
      form.append("data", JSON.stringify(input));
      for (const f of files) form.append("files", f);
      return request<{ id: string }>({ method: "POST", url: "/org/point-request", data: form });
    }
    return request<{ id: string }>({ method: "POST", url: "/org/point-request", data: input });
  },
  /** 撤销（提交人本人，仅受理中） */
  cancel: (id: string) => request<{ id: string }>({ method: "PATCH", url: `/org/point-request/${id}`, data: {} }),
  /** 审核（需 org.point.review；通过可调整发放分值） */
  review: (id: string, input: { result: "approved" | "rejected"; point?: number; reviewContent?: string }) =>
    request<{ id: string; result: string; issuedPoint: number | null; balanceAfter: number | null }>({
      method: "POST",
      url: `/org/point-request/${id}/review`,
      data: input,
    }),
  /** 附件地址（移动端 image 预览直接用；下载加 download=1） */
  attachmentUrl: (id: string, download = false) => `/api/org/point-request/attachment/${id}${download ? "?download=1" : ""}`,
};

// ===== 考勤（上班打卡）：固定班次/时间段双模式 + 审核流 + 事件流 =====
/** 考勤配置（每组织一条；date 归属按系统 task_timezone） */
export interface AttendanceSetting {
  id: string;
  orgId: string;
  enabled: boolean;
  /** 时段模式：按组织 TimeSlot 逐段打卡 */
  useTimeSlots: boolean;
  /** 打卡日 CSV "0-6"（0=周日），仅固定班次模式 */
  workdays: string;
  /** 上班时间 HH:MM，仅固定班次模式 */
  workStart: string;
  /** 下班时间 HH:MM，仅固定班次模式 */
  workEnd: string;
  lateAfterMin: number;
  earlyLeaveMin: number;
  /** 允许代打卡补登的过去天数 */
  retroDays: number;
  /** 时段模式：限定可打卡的时段 id（null/空数组 = 全部启用中时段） */
  slotIds: string | null;
  /** 打卡是否必须填写原因 */
  requireNote: boolean;
  /** 默认下班积分模板：下班审核「完成」时按此发放（null = 审核时手动选择） */
  outTemplateId: string | null;
  /** 默认未完成积分模板：下班审核「未完成」时按此模板发放（可配扣分模板；null = 不发放） */
  outQuestionedTemplateId: string | null;
}

/** 考勤时段（时段模式可选项；来自组织 TimeSlot） */
export interface AttendanceSlot {
  id: string;
  name: string;
  startTime: string | null;
  endTime: string | null;
  sort: number;
}

/** 考勤记录（absent 为动态缺卡占位，后端不落库；slotKey="-"=固定模式，否则时段 id） */
export interface AttendanceRecord {
  id?: string;
  orgId?: string;
  orgMemberId: string;
  date: string;
  /** 记录键：固定班次 = "-"；时段模式 = 时段 id */
  slotKey?: string;
  timeSlotId?: string | null;
  /** 时段名快照（时段改名/删除不影响历史） */
  slotName?: string | null;
  clockInAt: string | null;
  clockInByMemberId?: string | null;
  clockOutAt: string | null;
  clockOutByMemberId?: string | null;
  /** normal/late/early/late_early；absent 占位无 id */
  status: string;
  /** 审核状态：pending 待审核 / done 完成 / questioned 未完成 */
  reviewStatus?: string;
  /** 审核针对的打卡：in 上班 / out 下班（空 = 整条记录） */
  reviewTarget?: string | null;
  reviewNote?: string | null;
  reviewedByMemberId?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: string | null;
  /** 审核发放的积分流水（最新一次） */
  pointLogId?: string | null;
  pointLog?: { id: string; point: number; note: string } | null;
  /** 归档状态：false = 已归档（归档原因见 archiveReason） */
  active?: boolean;
  archiveReason?: string | null;
  absent?: true;
  orgMember?: { id: string; name: string; active: boolean };
  clockInBy?: { id: string; name: string } | null;
  clockOutBy?: { id: string; name: string } | null;
}

/** 考勤事件流（打卡/补登/审核全动作留痕） */
export interface AttendanceEvent {
  id: string;
  recordId: string;
  /** clock_in / clock_out / review_done / review_questioned */
  type: string;
  /** 原因/审核意见 */
  content: string | null;
  /** 审核发放积分（review 事件；空 = 未发分） */
  issuedPoint: number | null;
  pointLogId: string | null;
  pointLog?: { id: string; point: number; note: string } | null;
  operatorUserId: string | null;
  operatorMemberId: string | null;
  operatorName: string | null;
  proxy: boolean;
  createdAt: string;
  attachments: { id: string; fileName: string; fileSize: number; mimeType: string }[];
}

export interface AttendanceSettingInput {
  orgId: string;
  enabled?: boolean;
  useTimeSlots?: boolean;
  workdays?: string;
  workStart?: string;
  workEnd?: string;
  lateAfterMin?: number;
  earlyLeaveMin?: number;
  retroDays?: number;
  slotIds?: string[];
  requireNote?: boolean;
  /** 默认下班积分模板（null/空 = 清除） */
  outTemplateId?: string | null;
  outQuestionedTemplateId?: string | null;
}

export const attendanceApi = {
  /** 组织考勤配置（登录成员即可读；未配置返回 null） */
  getSetting: (orgId: string) =>
    request<AttendanceSetting | null>({ method: "GET", url: "/org/attendance/setting", params: { orgId } }),
  /** 保存考勤配置（需 org.attendance.manage） */
  saveSetting: (data: AttendanceSettingInput) =>
    request<AttendanceSetting>({ method: "PUT", url: "/org/attendance/setting", data }),
  /** 上班/下班打卡（本人；orgMemberId 缺省 = 自己；时段模式必传 timeSlotId；attachmentIds = 暂存附件；code = 邮件验证码，豁免者可不传） */
  clock: (data: {
    orgId: string;
    action: "in" | "out";
    date?: string;
    timeSlotId?: string;
    note?: string;
    code?: string;
    attachmentIds?: string[];
  }) =>
    request<AttendanceRecord & { round: number; proxy: boolean; targetName: string | null }>({
      method: "POST",
      url: "/org/attendance/clock",
      data,
    }),
  /** 代打卡（需成员级 member.attendance.proxy）；multipart 直传文件走 clockForForm */
  clockFor: (data: {
    orgId: string;
    orgMemberId: string;
    action: "in" | "out";
    date?: string;
    timeSlotId?: string;
    note?: string;
    code?: string;
    attachmentIds?: string[];
  }) =>
    request<AttendanceRecord & { round: number; proxy: boolean; targetName: string | null }>({
      method: "POST",
      url: "/org/attendance/clock",
      data,
    }),
  /** 发送打卡邮件验证码（发到当前登录用户邮箱；发送冷却 2 分钟，超管/owner/持考勤或代打权限者打卡免验证无需调用） */
  sendClockCode: (orgId: string) =>
    request<{ cooldownSec: number }>({ method: "POST", url: "/org/attendance/clock/code", data: { orgId } }),
  /** 打卡（multipart 直传附件；data 为 JSON 字符串，files 为文件） */
  clockForm: (
    data: { orgId: string; orgMemberId?: string; action: "in" | "out"; date?: string; timeSlotId?: string; note?: string },
    files: File[],
    onProgress?: (loaded: number, total: number) => void
  ) => {
    const fd = new FormData();
    fd.append("data", JSON.stringify(data));
    for (const f of files) fd.append("files", f);
    return request<AttendanceRecord & { proxy: boolean; targetName: string | null }>({
      method: "POST",
      url: "/org/attendance/clock",
      data: fd,
      timeout: 120000,
      onUploadProgress: (e: { loaded?: number; total?: number }) => {
        if (onProgress && e.total) onProgress(e.loaded ?? 0, e.total);
      },
    });
  },
  /** 我的考勤：配置 + 今日记录（时段模式为每时段一条）+ 月记录（含动态缺卡占位）+ 时段列表 + 打卡验证要求 */
  me: (orgId: string, month?: string) =>
    request<{
      setting: AttendanceSetting | null;
      today: string;
      month: string;
      member: { id: string; name: string; canProxy: boolean } | null;
      todayRecords: AttendanceRecord[];
      records: AttendanceRecord[];
      slots: AttendanceSlot[];
      /** 打卡邮件验证：required=当前用户打卡需验证码；cooldownSec=发送冷却秒数 */
      verify?: { required: boolean; cooldownSec: number };
    }>({ method: "GET", url: "/org/attendance/me", params: { orgId, ...(month && { month }) } }),
  /** 全员考勤（考勤管理/审核/代打卡权限）：date 某日全员，或 start/end 区间 + orgMemberIds + reviewStatus 过滤；archived=true 仅看已归档（归档模式下不传日期 = 全量） */
  records: (
    orgId: string,
    params?: { date?: string; start?: string; end?: string; orgMemberIds?: string; reviewStatus?: string; archived?: boolean }
  ) =>
    request<{
      setting: AttendanceSetting | null;
      start: string;
      end: string;
      records: AttendanceRecord[];
      members: { id: string; name: string; userId: string | null; description: string | null }[];
      slots: AttendanceSlot[];
      pointTemplates: { id: string; name: string; point: number; minPoint: number | null; maxPoint: number | null }[];
      /** 每条记录的最新打卡备注（key = recordId；in = 上班原因 / out = 下班原因） */
      notes?: Record<string, { in?: string; out?: string }>;
    }>({ method: "GET", url: "/org/attendance/records", params: { orgId, ...params } }),
  /** 打卡流水（事件流）：scope=mine 我的代打卡历史（代打卡权限）；scope=all 全员流水+成员统计（考勤管理/审核）；按记录归属日过滤，分页返回 */
  eventLog: (
    orgId: string,
    params?: { scope?: "mine" | "all"; start?: string; end?: string; orgMemberId?: string; action?: "in" | "out"; page?: number; pageSize?: number }
  ) =>
    request<{
      scope: "mine" | "all";
      start: string;
      end: string;
      page: number;
      pageSize: number;
      total: number;
      events: {
        id: string;
        action: "in" | "out";
        note: string;
        proxy: boolean;
        operatorName: string;
        at: string;
        batch: boolean;
        recordId: string;
        memberId: string;
        memberName: string;
        date: string;
        status: string;
        slotName: string;
      }[];
      stats:
        | { members: { id: string; name: string; attendDays: number; clocks: number; proxied: number; lastAt: string }[] }
        | { total: number; members: number; lastAt: string }
        | null;
    }>({ method: "GET", url: "/org/attendance/event-log", params: { orgId, ...params } }),
  /** 批量代打卡（需成员级 member.attendance.proxy）：逐人独立落库，返回逐人结果 */
  clockBatch: (data: {
    orgId: string;
    memberIds: string[];
    action: "in" | "out";
    date?: string;
    timeSlotId?: string;
    note?: string;
    code?: string;
  }) =>
    request<{
      created: number;
      total: number;
      results: { memberId: string; name: string; ok: boolean; status?: string; error?: string }[];
    }>({ method: "POST", url: "/org/attendance/clock/batch", data }),
  /** 审核（需 org.attendance.review）：done 完成下班必选模板发分；questioned 未完成可选模板发分（可扣分）；可重复审核覆盖（旧发分自动归档） */
  review: (data: {
    orgId: string;
    recordId: string;
    targetType: "done" | "questioned";
    pointTemplateId?: string;
    point?: number;
    content?: string;
    target?: "in" | "out";
    /** 业务发生日期（YYYY-MM-DD；空 = 考勤日期） */
    logDate?: string;
  }) =>
    request<{ recordId: string; reviewStatus: string; issuedPoint: number | null; eventId: string; archivedPoint: number | null }>({
      method: "POST",
      url: "/org/attendance/review",
      data,
    }),
  /** 批量审核（org.attendance.review）：多选记录按同一结论/模板逐条审核，单条失败不影响其余 */
  reviewBatch: (data: {
    orgId: string;
    recordIds: string[];
    targetType: "done" | "questioned";
    /** 业务发生日期（YYYY-MM-DD；空 = 考勤日期） */
    logDate?: string;
    pointTemplateId?: string;
    point?: number;
    content?: string;
    /** 审核针对的打卡：in 上班 / out 下班（缺省 = 整条记录） */
    target?: "in" | "out";
  }) =>
    request<{ results: { recordId: string; ok: boolean; error?: string; issuedPoint?: number | null }[]; okCount: number; failCount: number }>({
      method: "POST",
      url: "/org/attendance/review/batch",
      data,
    }),
  /** 批量归档/恢复考勤记录（org.attendance.review；归档同步归档其积分流水，恢复原因写入流水备注） */
  recordBatch: (data: { orgId: string; recordIds: string[]; active: boolean; reason: string }) =>
    request<{ results: { recordId: string; ok: boolean; skipped?: boolean; error?: string }[]; okCount: number; failCount: number }>({
      method: "POST",
      url: "/org/attendance/record/batch",
      data,
    }),
  /** 考勤事件附件下载/预览地址 */
  attachmentUrl: (id: string, download = false) => `/api/org/attendance/attachment/${id}${download ? "?download=1" : ""}`,
  /** 考勤事件流（单条记录完整动作历史，含附件；普通成员仅本人记录） */
  events: (orgId: string, recordId: string) =>
    request<{ record: AttendanceRecord; today: string; events: AttendanceEvent[] }>({
      method: "GET",
      url: "/org/attendance/events",
      params: { orgId, recordId },
    }),
};
