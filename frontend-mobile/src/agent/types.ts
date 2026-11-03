/**
 * 移动端本机 AI 助手：核心类型。
 *
 * 设计约束（务必保持）：
 * 1. 所有自然语言/图片理解都在浏览器本机完成（Chrome 内置 Gemini Nano 或本地规则/OCR），
 *    不请求任何 AI 服务端；只复用现有业务 API 执行用户明确确认过的操作。
 * 2. AI 永远不能直接执行写操作。它只能产出 AgentPlan，由 UI 展示给用户，
 *    用户点「确认执行」后才交给 executor。
 * 3. Plan 在执行前必须经过 validate 层（权限、成员存在性、日程归属、路由白名单），
 *    不信任模型输出。
 */

export type AgentEngineKind = "builtin-ai" | "external-api" | "local-rules";

/** 助手能力（端侧模型/OCR），用于 UI 状态展示 */
export interface AgentCapabilities {
  /** 浏览器是否暴露 Prompt API */
  promptApi: boolean;
  /** 文本模型可用状态 */
  text: "available" | "downloadable" | "downloading" | "unavailable";
  /** 图片输入可用状态 */
  image: "available" | "downloadable" | "downloading" | "unavailable";
  /** 本机 OCR 资源是否可用（public/ocr 是否部署） */
  ocr: boolean;
  /** 当前最终会使用的引擎 */
  engine: AgentEngineKind;
  /** 浏览器/运行环境说明（用于 UI 提示） */
  reason?: string;
  /** 用户选择的模型模式 */
  mode: AgentModelMode;
  /** 最终实际会使用的引擎 */
  effective: "server" | "device" | "external" | "rules";
  /** 外部 OpenAI 兼容接口状态（不包含 Key） */
  external: {
    enabled: boolean;
    configured: boolean;
    model: string;
    baseUrl: string;
    supportsVision: boolean;
  };
}

export interface AgentMember {
  id: string;
  name: string;
  description?: string | null;
  balance?: number;
}

export interface AgentTemplate {
  id: string;
  name: string;
  point: number;
  minPoint?: number | null;
  maxPoint?: number | null;
}

export interface AgentSlot {
  id: string;
  name: string;
}

/** 组织分组（组预设 + 成员；用于「给周一加 2 分」这类复杂指令） */
export interface AgentGroup {
  id: string;
  name: string;
  members: { id: string; name: string; work?: string | null }[];
}

export interface AgentScheduleLite {
  id: string;
  title: string;
  status: string;
  createdAt?: string;
  expired?: boolean | null;
  slots?: { id: string; timeSlot?: { id: string; name: string } | null; rewardIssuedAt?: string | null; punishIssuedAt?: string | null }[];
}

export interface AgentSelf {
  id: string;
  name: string;
  balance: number;
  logCount: number;
  pendingSchedules: number;
}

/** 构建 Plan 时可见的本机上下文（不含任何密钥；仅当前组织/当前用户可见数据） */
export interface AgentContext {
  orgId: string;
  orgName: string;
  userName: string;
  self: AgentSelf | null;
  canExecPoint: boolean;
  canSubmitSchedule: boolean;
  canReadSchedule: boolean;
  /** 当前组织的权限键（owner/superadmin 为空数组但 isOwner=true 视为全权） */
  perms: string[];
  isOwner: boolean;
  /** 任一组织 owner（组织管理入口） */
  isOwnerAnywhere: boolean;
  /** 系统用户管理权限 */
  canManageUsers: boolean;
  /** 是否具备任一管理权限（决定管理页入口） */
  isManager: boolean;
  members: AgentMember[];
  membersComplete: boolean;
  /** 分组（可选；未加载时为空，模型不得臆造组名） */
  groups?: AgentGroup[];
  templates: AgentTemplate[];
  slots: AgentSlot[];
  schedules: AgentScheduleLite[];
  schedulesLoaded: boolean;
  now: Date;
}

export interface PointEntry {
  memberId: string;
  memberName: string;
  point: number;
  /** 该成员独立的备注（优先于方案级 note）；用于「每个人备注不一样」的场景 */
  note?: string;
  /** 解析时的置信度（0~1），用于 UI 提示低置信匹配 */
  confidence?: number;
}

/** 积分调整（可批量、可每人不同分） */
export interface PointAdjustPlan {
  kind: "point.adjust";
  entries: PointEntry[];
  note?: string;
  template?: { id: string; name: string; point: number } | null;
  slot?: { id: string; name: string } | null;
  /** 用户原始指令（审计/展示用，不发送到外网） */
  instruction: string;
}

/** 提交日程完成/失败申请 */
export interface ScheduleSubmitPlan {
  kind: "schedule.submit";
  scheduleId: string;
  scheduleTitle: string;
  targetType: "done" | "failed";
  slot?: { id: string; name: string } | null;
  note?: string;
  point?: number;
  instruction: string;
}

/** 批量提交多个日程（完成/失败）；确认后逐个提交，逐条回显 */
export interface ScheduleBatchPlan {
  kind: "schedule.batchSubmit";
  items: {
    scheduleId: string;
    scheduleTitle: string;
    targetType: "done" | "failed";
    slot?: { id: string; name: string } | null;
    note?: string;
    point?: number;
  }[];
  instruction: string;
}

/**
 * 代打卡：走系统内置的考勤打卡功能（attendanceApi.clockFor / clockBatch）。
 *
 * 只用于**代他人打卡**（需要 member.attendance.proxy）。本人打卡必须去打卡页手动完成
 * （可能要邮件验证码 / 定位 / 附件），助手不绕过这条校验。
 */
export interface AttendanceClockPlan {
  kind: "attendance.clock";
  action: "in" | "out";
  /** 打卡日期 YYYY-MM-DD；不填 = 今天（后端默认） */
  date?: string;
  entries: { memberId: string; memberName: string }[];
  slot?: { id: string; name: string } | null;
  note?: string;
  instruction: string;
}

/** 页面跳转（只展示按钮，点击才跳转） */
export interface NavigatePlan {
  kind: "navigate";
  path: string;
  label: string;
  reason?: string;
}

/** 只读查询：结果在生成阶段直接算好，不需要二次确认 */
export interface QueryPlan {
  kind: "query";
  query: "my_points" | "member_points" | "my_schedules";
  memberId?: string;
  memberName?: string;
}

/** 需要用户补充信息 */
export interface ClarifyPlan {
  kind: "clarify";
  question: string;
  /** 候选成员/日程，供用户点选 */
  options: { id: string; label: string; value: string }[];
}

export type AgentPlan =
  | PointAdjustPlan
  | ScheduleSubmitPlan
  | ScheduleBatchPlan
  | AttendanceClockPlan
  | NavigatePlan
  | QueryPlan
  | ClarifyPlan;

export type PlanStatus = "pending" | "running" | "done" | "failed" | "cancelled";

export type AgentModelMode = "server" | "auto" | "device" | "external" | "rules";

export interface AgentImage {
  id: string;
  name: string;
  type: string;
  size: number;
  /** 原始 Blob（仅内存/IndexedDB 保存，不上传） */
  blob: Blob;
  /** 会话内的 object URL（加载历史时重新生成） */
  url: string;
}

/** 助手消息（会话持久化到 IndexedDB） */
export interface AgentMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  at: number;
  engine?: AgentEngineKind;
  /** 图片理解来源（内置模型/外部接口/本机 OCR） */
  visionSource?: "builtin-ai" | "external-api" | "local-ocr" | null;
  images?: AgentImage[];
  plan?: AgentPlan;
  planStatus?: PlanStatus;
  /** 执行结果摘要（确认后） */
  resultText?: string;
  /** 错误样式 */
  error?: boolean;
  /** 低置信/降级提示 */
  warning?: string;
  /** 该条回复的模型用量 */
  usage?: AgentUsage;
}

/** 一次对话的模型用量（工具循环会累加多轮；缓存字段来自 DeepSeek 上下文缓存） */
export interface AgentUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  /** prompt_cache_hit_tokens：命中前缀缓存的 token 数 */
  cacheHitTokens?: number;
  /** prompt_cache_miss_tokens */
  cacheMissTokens?: number;
  /** 本次工具循环轮数（1 = 没有调工具） */
  rounds?: number;
}

/** 引擎返回的草案：尚未经过 UI 展示 */
export interface AgentDraft {
  reply: string;
  plan?: AgentPlan;
  engine: AgentEngineKind;
  confidence: number;
  imageText?: string;
  visionSource?: "builtin-ai" | "external-api" | "local-ocr" | null;
  warning?: string;
  /** 查询结果直接作为 reply 返回 */
  done?: boolean;
  /** 同一条消息里识别出的后续操作（分开确认；不写入 followups） */
  followups?: AgentDraft[];
  /** 解析过程中记住的成员，用于下一分句/下一轮指代（不展示） */
  memory?: { memberName?: string; memberId?: string };
  /** 本次调用的 token 用量（含缓存命中，用于前端展示） */
  usage?: AgentUsage;
}

/** 模型输出（原始 JSON）——只信任字段名，不信任值，必须二次校验 */
export interface RawModelPlan {
  intent?: string;
  reply?: string;
  confidence?: number;
  memberNames?: string[];
  entries?: { name?: string; memberName?: string; point?: number | string; note?: string }[];
  point?: number | string;
  note?: string;
  templateName?: string;
  slotName?: string;
  /** 代打卡：in=上班 / out=下班 */
  clockAction?: string;
  /** 打卡/操作日期 YYYY-MM-DD（不填 = 今天） */
  date?: string;
  scheduleTitle?: string;
  targetType?: string;
  scheduleTitles?: string[];
  route?: string;
  query?: string;
  question?: string;
  options?: string[];
  limit?: number | string;
  /** 模型一次识别出的多个动作（按顺序）；单个动作时可以省略 */
  operations?: RawModelPlan[];
}

export interface AgentHistoryTurn {
  role: "user" | "assistant";
  text: string;
  /** 上一轮生成的方案（用于“改成3分/不是他，是B”这类修正） */
  plan?: AgentPlan;
}

export interface ExecuteResult {
  ok: boolean;
  text: string;
}
