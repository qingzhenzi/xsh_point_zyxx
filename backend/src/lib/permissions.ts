/**
 * RBAC 权限目录（单一事实来源）：
 * - 系统级：挂在 User.permissions（JSON 数组）；superadmin 天然全有（忽略权限表）
 * - 组织级：挂在 OrgMember.permissions（JSON 数组）；组织 owner / superadmin 天然全有（忽略权限表）
 * - 默认模板：owner 授权时的快捷预设
 */

export interface PermDef {
  key: string;
  label: string;
  desc: string;
}

/** 系统级权限（授予对象：任意用户；admin 角色原有能力不受影响） */
export const SYSTEM_PERMISSIONS: PermDef[] = [
  { key: "org.create", label: "创建组织", desc: "创建新组织并成为所有者（管理员及以上角色无需授权）" },
  { key: "user.manage", label: "用户管理", desc: "系统用户列表、新建、编辑、停用/启用、重置密码" },
  { key: "system.cfg", label: "系统配置", desc: "编辑公开系统配置（站点展示等）" },
  { key: "system.config", label: "敏感系统配置", desc: "SMTP、ALTCHA 密钥等敏感配置读写" },
  { key: "alert.manage", label: "系统公告", desc: "发布、编辑、归档系统公告" },
  { key: "audit.system", label: "全局审计", desc: "查看全局审计日志（用户/系统/公告操作）" },
];

/** 组织级权限（授予对象：组织用户 OrgUser 或绑定账号的组织成员；owner / superadmin 全有） */
export const ORG_PERMISSIONS: PermDef[] = [
  { key: "org.attendance.manage", label: "考勤管理", desc: "上班打卡配置与全员考勤记录查看" },
  { key: "org.attendance.review", label: "考勤审核", desc: "审核打卡记录：标记完成/未完成并按积分模板发分" },
  { key: "member.attendance.proxy", label: "上班代打卡", desc: "为组织内成员上班打卡（组员无手机时由管理员/组长代打）" },
  { key: "org.member.manage", label: "成员管理", desc: "添加/编辑/删除成员、绑定账号、查看成员统计" },
  { key: "org.member.export", label: "成员导出", desc: "查看成员列表并导出 CSV" },
  { key: "org.point.exec", label: "积分发放", desc: "发放/扣减积分（写入流水）" },
  { key: "org.point.log", label: "流水管理", desc: "查看全部流水、归档/还原/删除流水" },
  { key: "org.point.log.export", label: "流水导出", desc: "导出积分流水 CSV" },
  { key: "org.point.template", label: "积分模板", desc: "积分模板的创建/编辑/删除" },
  { key: "org.point.request", label: "积分申请", desc: "自助提交积分申请（默认未授予；授权后移动端显示申请入口）" },
  { key: "org.point.review", label: "积分审核", desc: "审核成员提交的积分申请（通过与发放、驳回）" },
  { key: "org.schedule.manage", label: "日程管理", desc: "日程创建/编辑/删除/归档" },
  { key: "org.schedule.submit", label: "日程代提", desc: "为其他成员提交、创建日程申请" },
  { key: "org.schedule.review", label: "日程审核", desc: "直接审核、查看与审核成员申请" },
  { key: "org.group.manage", label: "分组管理", desc: "分组与组员配置的创建/编辑/删除" },
  { key: "org.work.manage", label: "工作模板", desc: "工作内容模板的创建/编辑/删除" },
  { key: "org.timeslot.manage", label: "时段管理", desc: "时间段配置的创建/编辑/删除" },
  { key: "org.task.manage", label: "定时任务", desc: "定时任务的创建/编辑/执行/删除" },
  { key: "org.settings.manage", label: "组织设置", desc: "组织名称/描述/公示开关等设置编辑" },
  { key: "org.audit.view", label: "组织审计", desc: "查看本组织操作审计日志" },
  { key: "org.stats.view", label: "统计分析", desc: "查看积分统计与流水分析" },
];

export const SYSTEM_PERM_KEYS = SYSTEM_PERMISSIONS.map((p) => p.key);
export const ORG_PERM_KEYS = ORG_PERMISSIONS.map((p) => p.key);

/**
 * 成员级权限白名单（挂在 OrgMember.permissions，JSON 数组）。
 * 与组织用户（OrgUser）共用组织级权限键（org.*），另含成员专属键（member.*）。
 * 仅绑定系统账号且启用中的成员生效；owner / superadmin 天然全有。
 */
export const MEMBER_PERMISSIONS: PermDef[] = [
  { key: "org.schedule.submit", label: "日程创建", desc: "为组织内成员创建日程（可配置时段/模板/代打卡人）" },
  { key: "org.schedule.review", label: "日程审核", desc: "查看与审核成员提交的日程申请" },
  { key: "org.point.request", label: "积分申请", desc: "自助提交积分申请" },
  { key: "org.point.review", label: "积分审核", desc: "审核成员提交的积分申请" },
  { key: "member.attendance.proxy", label: "上班代打卡", desc: "为组织内成员上班打卡（组员无手机时由组长代打）" },
  { key: "org.attendance.review", label: "考勤审核", desc: "审核打卡记录：标记完成/未完成并按积分模板发分" },
];

export const MEMBER_PERM_KEYS = MEMBER_PERMISSIONS.map((p) => p.key);

/** 组织权限默认模板（owner 授权快捷预设） */
export const ORG_PERM_TEMPLATES: { key: string; name: string; description: string; permissions: string[] }[] = [
  {
    key: "org_admin",
    name: "组织管理员",
    description: "全部管理权限（组织归档仍仅限所有者）",
    permissions: [...ORG_PERM_KEYS],
  },
  {
    key: "point_operator",
    name: "积分操作员",
    description: "发分、模板与流水管理",
    permissions: ["org.point.exec", "org.point.log", "org.point.log.export", "org.point.template", "org.stats.view"],
  },
  {
    key: "schedule_submitter",
    name: "日程提交员",
    description: "为其他成员提交、创建日程申请",
    permissions: ["org.schedule.submit"],
  },
  {
    key: "schedule_reviewer",
    name: "日程审核员",
    description: "日程管理与审核",
    permissions: ["org.schedule.manage", "org.schedule.review", "org.stats.view"],
  },
  {
    key: "group_editor",
    name: "组编辑",
    description: "编辑组成员与分组配置",
    permissions: ["org.group.manage"],
  },
  {
    key: "verifier",
    name: "核查员",
    description: "审核日程提交申请、积分操作、组功能",
    permissions: ["org.schedule.review", "org.point.exec", "org.group.manage"],
  },
  {
    key: "auditor",
    name: "审计查看",
    description: "审计日志与统计只读",
    permissions: ["org.audit.view", "org.stats.view"],
  },
];

export const SYSTEM_PERM_TEMPLATES: { key: string; name: string; description: string; permissions: string[] }[] = [
  {
    key: "ops",
    name: "系统运维",
    description: "公告 + 系统配置（不含敏感配置与用户管理）",
    permissions: ["system.cfg", "alert.manage"],
  },
  {
    key: "regulator",
    name: "监察员",
    description: "全局审计 + 用户管理只读维护",
    permissions: ["audit.system", "user.manage"],
  },
];

/** 解析 JSON 权限串（脏数据容错） */
export function parsePerms(json: string | null | undefined): string[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** 成员级权限判定：仅白名单内键有效 */
export function memberPermsAllow(permsJson: string | null | undefined, key: string): boolean {
  if (!permsJson) return false;
  return parsePerms(permsJson).includes(key) && MEMBER_PERM_KEYS.includes(key);
}

/** 系统级权限判定：superadmin 忽略权限表全有 */
export function userHasPerm(user: { prems: string; permissions?: string | null }, key: string): boolean {
  if (user.prems === "superadmin") return true;
  return parsePerms(user.permissions).includes(key);
}

/** 组织级权限判定：owner/superadmin 由 canWriteOrg/canReadOrg 处理，这里只查成员权限表 */
export function permsAllow(permsJson: string | null | undefined, key: string): boolean {
  return parsePerms(permsJson).includes(key);
}

/** 校验权限数组：白名单内、去重 */
export function sanitizePerms(input: unknown, validKeys: string[]): string[] {
  if (!Array.isArray(input)) return [];
  return [...new Set(input.filter((x) => typeof x === "string" && validKeys.includes(x)))];
}
