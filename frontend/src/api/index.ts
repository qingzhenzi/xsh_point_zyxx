import { request } from "./http";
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

export interface Org {
  id: string;
  name: string;
  description: string | null;
  ownerUserId: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  owner?: { id: string; name: string; email: string };
  /** 组织详情接口返回统计；列表接口仅含 orgUsers */
  _count?: {
    orgUsers?: number;
    workTemplates?: number;
    groupPresets?: number;
    alerts?: number;
  };
}

export interface Point {
  id: string;
  orgId: string;
  orgUserId: string;
  point: number;
}

/** 组织成员 */
export interface OrgUser {
  id: string;
  userId: string | null;
  orgId: string;
  name: string;
  description: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  point?: Point | null;
  user?: { id: string; email: string } | null;
}

/** 公告（orgId 为空表示系统公告） */
export interface Alert {
  id: string;
  orgId: string | null;
  content: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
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
  orgUserId: string;
  groupId: string;
  workTemplateId: string;
  createdAt: string;
  updatedAt: string;
  orgUser?: { id: string; name: string };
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
  orgUserId: string;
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

export interface PointLog {
  id: string;
  orgId: string;
  orgUserId: string;
  point: number;
  note: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  orgUser?: { id: string; name: string };
  pointTemplate?: { id: string; name: string; point: number } | null;
  timeSlot?: { id: string; name: string; startTime: string | null; endTime: string | null } | null;
  attachments?: PointLogAttachment[];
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
  list: (params: { page?: number; pageSize?: number; q?: string }) =>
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
  /** 注意：后端不支持修改 email */
  update: (
    id: string,
    data: {
      name?: string;
      phone?: string | null;
      description?: string | null;
      password?: string;
      prems?: "superadmin" | "admin" | "user";
      active?: boolean;
    }
  ) => request<User>({ method: "PATCH", url: `/user/manage/${id}`, data }),
  remove: (id: string) => request<null>({ method: "DELETE", url: `/user/manage/${id}` }),
};

// ===== 系统公告（GET 公开，仅返回启用中的；写操作 admin+） =====
export const alertApi = {
  list: (params?: { page?: number; pageSize?: number }) =>
    request<Paged<Alert>>({ method: "GET", url: "/alert", params }),
  create: (content: string, active = true) =>
    request<Alert>({ method: "POST", url: "/alert", data: { content, active } }),
  update: (id: string, data: { content?: string; active?: boolean }) =>
    request<Alert>({ method: "PATCH", url: `/alert/${id}`, data }),
  remove: (id: string) => request<null>({ method: "DELETE", url: `/alert/${id}` }),
};

/** 流水列表 / 导出共用的筛选参数 */
export interface PointLogQuery {
  orgUserId?: string;
  startDate?: string;
  endDate?: string;
  type?: "active" | "archive";
  timeSlotId?: string;
}

// ===== 组织 =====
export const orgApi = {
  /** 我相关的组织（我是 owner 或成员） */
  myOrgs: (params?: { page?: number; pageSize?: number }) =>
    request<Paged<Org>>({ method: "GET", url: "/org/info", params }),
  /** 组织详情（owner / superadmin / 组织成员可见，含统计） */
  detail: (id: string) => request<Org>({ method: "GET", url: "/org/info", params: { id } }),
  create: (name: string, description?: string) =>
    request<Org>({ method: "POST", url: "/org/info", data: { name, description } }),
  update: (id: string, data: { name?: string; description?: string | null; active?: boolean }) =>
    request<Org>({ method: "PATCH", url: "/org/info", params: { id }, data }),

  // ---- 组织公告（GET 仅登录即可读启用中的，POST owner/superadmin） ----
  listAlerts: (orgId: string, params?: { page?: number; pageSize?: number }) =>
    request<Paged<Alert>>({ method: "GET", url: "/org/alert", params: { orgId, ...params } }),
  createAlert: (orgId: string, content: string) =>
    request<Alert>({ method: "POST", url: "/org/alert", data: { orgId, content } }),

  // ---- 组织成员 ----
  /** 成员列表筛选参数（与导出共用） */
  listUsers: (
    orgId: string,
    params?: {
      page?: number;
      pageSize?: number;
      /** 关键词：姓名/描述/绑定邮箱 */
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
  ) =>
    request<Paged<OrgUser>>({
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
  }) => request<OrgUser>({ method: "POST", url: "/org/manage/user", data }),
  updateUser: (
    id: string,
    data: { name?: string; description?: string | null; userId?: string | null; active?: boolean }
  ) => request<OrgUser>({ method: "PATCH", url: `/org/manage/user/${id}`, data }),
  removeUser: (id: string) => request<null>({ method: "DELETE", url: `/org/manage/user/${id}` }),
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

  // ---- 积分操作 ----
  /**
   * action=add（point 可正可负）| archive（当前余额归档清零）；可选关联积分模板与时段。
   * files：可选附件（每个 ≤ 5MB，≤ 5 个）；有附件时走 multipart，无附件保持 JSON。
   */
  execPoint: (
    data: {
      orgId: string;
      orgUserId: string;
      action: "add" | "archive";
      point?: number;
      note?: string;
      pointTemplateId?: string;
      timeSlotId?: string;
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

  listPointLogs: (
    orgId: string,
    params?: PointLogQuery & { page?: number; pageSize?: number }
  ) =>
    request<Paged<PointLog>>({
      method: "GET",
      url: "/org/manage/point/log",
      params: { orgId, ...params },
    }),
  /** 流水 CSV 导出（与列表相同的筛选条件） */
  exportPointLogsUrl: (orgId: string, params?: PointLogQuery) => {
    const sp = new URLSearchParams({ orgId });
    if (params?.orgUserId) sp.set("orgUserId", params.orgUserId);
    if (params?.startDate) sp.set("startDate", params.startDate);
    if (params?.endDate) sp.set("endDate", params.endDate);
    if (params?.type) sp.set("type", params.type);
    if (params?.timeSlotId) sp.set("timeSlotId", params.timeSlotId);
    return `/api/org/manage/point/log/export?${sp.toString()}`;
  },
  /** 单条流水详情（含成员/模板/时段/附件） */
  getPointLog: (id: string) =>
    request<PointLog>({ method: "GET", url: `/org/manage/point/log/${id}` }),
  /** 附件下载/预览地址（cookie 鉴权，图片 inline 预览，?download=1 强制下载） */
  attachmentUrl: (id: string, download = false) =>
    `/api/org/manage/point/attachment/${id}${download ? "?download=1" : ""}`,

  // ---- 积分模板 ----
  listTemplates: (orgId: string, params?: { page?: number; pageSize?: number }) =>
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
      name?: string;
      point?: number;
      minPoint?: number | null;
      maxPoint?: number | null;
      description?: string | null;
      workTemplateId?: string | null;
      active?: boolean;
    }
  ) => request<PointTemplate>({ method: "PATCH", url: `/org/manage/point/template/${id}`, data }),
  removeTemplate: (id: string) =>
    request<null>({ method: "DELETE", url: `/org/manage/point/template/${id}` }),

  // ---- 时段配置 ----
  listTimeSlots: (orgId: string, params?: { page?: number; pageSize?: number }) =>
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
      name?: string;
      startTime?: string | null;
      endTime?: string | null;
      sort?: number;
      active?: boolean;
    }
  ) => request<TimeSlot>({ method: "PATCH", url: `/org/manage/timeslot/${id}`, data }),
  removeTimeSlot: (id: string) =>
    request<null>({ method: "DELETE", url: `/org/manage/timeslot/${id}` }),

  // ---- 工作模板 ----
  listWorks: (orgId: string, params?: { page?: number; pageSize?: number }) =>
    request<Paged<WorkTemplate>>({
      method: "GET",
      url: "/org/manage/work",
      params: { orgId, ...params },
    }),
  createWork: (data: { orgId: string; name: string; description?: string; active?: boolean }) =>
    request<WorkTemplate>({ method: "POST", url: "/org/manage/work", data }),
  updateWork: (
    id: string,
    data: { name?: string; description?: string | null; active?: boolean }
  ) => request<WorkTemplate>({ method: "PATCH", url: `/org/manage/work/${id}`, data }),
  removeWork: (id: string) => request<null>({ method: "DELETE", url: `/org/manage/work/${id}` }),

  // ---- 组预设 ----
  listGroups: (orgId: string, params?: { page?: number; pageSize?: number }) =>
    request<Paged<GroupPreset>>({
      method: "GET",
      url: "/org/manage/group",
      params: { orgId, ...params },
    }),
  createGroup: (data: { orgId: string; name: string; description?: string; active?: boolean }) =>
    request<GroupPreset>({ method: "POST", url: "/org/manage/group", data }),
  updateGroup: (
    id: string,
    data: { name?: string; description?: string | null; active?: boolean }
  ) => request<GroupPreset>({ method: "PATCH", url: `/org/manage/group/${id}`, data }),
  removeGroup: (id: string) => request<null>({ method: "DELETE", url: `/org/manage/group/${id}` }),
  /** 添加组成员（成员 + 工作模板） */
  addGroupMember: (groupId: string, orgUserId: string, workTemplateId: string) =>
    request<GroupMember>({
      method: "POST",
      url: `/org/manage/group/${groupId}/member`,
      data: { orgUserId, workTemplateId },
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
};

// ===== 系统配置 =====
export const systemApi = {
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
};
