import { prisma } from "@/lib/prisma";
import { toCsv } from "@/lib/csv";

/**
 * 数据导出核心：把组织/系统/公共/存档数据拍平为「表」集合，再按格式渲染。
 *
 * - 每张表 = { name 表名(英文，用于 CSV dataset 选择), title 中文名(XLSX sheet 名/展示), rows 扁平行 }
 * - 时间段过滤：point_logs / point_log_attachments / schedules / schedule_events 按 createdAt
 * - includeArchived：仅影响 scope=org（是否包含 active=false 的归档行）；scope=archive 本身只导归档
 * - 所有数据表均带 orgName 便于跨组织阅读；users 表不含密码哈希
 */

export type ExportScope = "all" | "org" | "users" | "public" | "archive";
export type ExportFormat = "json" | "csv" | "xlsx";

export interface ExportOpts {
  scope: ExportScope;
  orgId?: string;
  start?: Date;
  end?: Date;
  includeArchived: boolean;
}

export interface ExportTable {
  name: string;
  title: string;
  rows: Record<string, unknown>[];
}

export interface ExportBundle {
  meta: {
    exportedAt: string;
    scope: ExportScope;
    orgId?: string | null;
    orgName?: string | null;
    range: { start: string | null; end: string | null };
    includeArchived: boolean;
    counts: Record<string, number>;
  };
  tables: ExportTable[];
}

type Row = Record<string, unknown>;

const dt = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const iso = (d: Date | null | undefined) => dt(d) ?? "";
const str = (v: unknown): string | number | null =>
  v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : (v as string | number);

function safeJson(v: unknown): Record<string, unknown> {
  if (v && typeof v === "object" && !Array.isArray(v)) return v as Record<string, unknown>;
  return {};
}

function rangeWhere(start?: Date, end?: Date): { gte?: Date; lte?: Date } | undefined {
  if (!start && !end) return undefined;
  const w: { gte?: Date; lte?: Date } = {};
  if (start) w.gte = start;
  if (end) w.lte = end;
  return w;
}

/** 常用字段中文表头（XLSX/CSV 渲染用；未覆盖的键原样展示） */
export const HEADER_MAP: Record<string, string> = {
  id: "ID",
  orgId: "组织ID",
  orgName: "组织",
  name: "名称",
  title: "标题",
  content: "内容",
  description: "描述",
  email: "邮箱",
  phone: "手机号",
  prems: "角色",
  active: "是否启用",
  archiveReason: "归档原因",
  createdAt: "创建时间",
  updatedAt: "更新时间",
  ownerName: "所有者",
  memberCount: "成员数",
  balance: "余额",
  earned: "累计获得",
  spent: "累计扣除",
  userName: "绑定用户",
  userEmail: "用户邮箱",
  permissions: "权限",
  startTime: "开始",
  endTime: "结束",
  sort: "排序",
  point: "分值",
  minPoint: "最小分",
  maxPoint: "最大分",
  workTemplateName: "工作模板",
  groupName: "分组",
  memberName: "成员",
  note: "备注",
  templateName: "积分模板",
  slotName: "时段",
  balanceBefore: "变动前余额",
  balanceAfter: "变动后余额",
  operatorName: "操作人",
  fileName: "文件名",
  fileSize: "文件大小",
  mimeType: "文件类型",
  status: "状态",
  batchId: "批次ID",
  expireTime: "过期时间",
  scheduleTitle: "日程",
  type: "类型",
  statusNote: "状态说明",
  reviewContent: "审核备注",
  issuedPoint: "实发积分",
  submitterName: "提交人",
  reviewerName: "审核人",
  gender: "性别",
  rank: "排名",
  logCount: "流水数",
  publicStats: "公开分析",
  totalBalance: "总积分",
  putActive: "主张",
  getActive: "结论",
  pointLogId: "流水ID",
};

const TABLE_CAP = 200_000; // 单表行数上限（防极端数据撑爆内存）

/* ================= 组织数据集（单/多组织通用） ================= */

async function orgTables(orgIds: string[], opts: ExportOpts, includeSystemAlerts = false): Promise<ExportTable[]> {
  const { start, end } = opts;
  const inOrg = { orgId: { in: orgIds } };
  const liveFilter = opts.includeArchived ? {} : { active: true };

  const orgs = await prisma.org.findMany({
    where: { id: { in: orgIds } },
    select: { id: true, name: true, description: true, ownerUserId: true, active: true, archiveReason: true, publicStats: true, createdAt: true, updatedAt: true },
  });
  const orgNames = new Map(orgs.map((o) => [o.id, o.name]));
  const ownerIds = [...new Set(orgs.map((o) => o.ownerUserId))];
  const owners = await prisma.user.findMany({ where: { id: { in: ownerIds } }, select: { id: true, name: true } });
  const ownerNames = new Map(owners.map((u) => [u.id, u.name]));
  const orgNameOf = (id: string) => orgNames.get(id) ?? "";

  const tables: ExportTable[] = [];

  /* ---- 组织信息 ---- */
  tables.push({
    name: "org_info",
    title: "组织信息",
    rows: orgs.map((o) => ({
      id: o.id,
      name: o.name,
      description: o.description ?? "",
      ownerName: ownerNames.get(o.ownerUserId) ?? o.ownerUserId,
      active: o.active,
      archiveReason: o.archiveReason ?? "",
      publicStats: o.publicStats,
      createdAt: iso(o.createdAt),
      updatedAt: iso(o.updatedAt),
    })),
  });

  /* ---- 成员（含余额） ---- */
  const members = await prisma.orgMember.findMany({
    where: { ...inOrg, ...(opts.includeArchived ? {} : { active: true }) },
    include: { point: { select: { point: true } }, user: { select: { name: true } } },
    orderBy: { createdAt: "asc" },
    take: TABLE_CAP,
  });
  const memberNames = new Map(members.map((m) => [m.id, m.name]));
  tables.push({
    name: "members",
    title: "成员",
    rows: members.map((m) => ({
      id: m.id,
      orgName: orgNameOf(m.orgId),
      name: m.name,
      userName: m.user?.name ?? "",
      gender: m.gender ?? "",
      phone: m.phone ?? "",
      email: m.email ?? "",
      balance: m.point?.point ?? 0,
      active: m.active,
      createdAt: iso(m.createdAt),
    })),
  });

  /* ---- 组织用户 ---- */
  const orgUsers = await prisma.orgUser.findMany({
    where: { ...inOrg, ...liveFilter },
    include: { user: { select: { name: true, email: true } } },
    orderBy: { createdAt: "asc" },
    take: TABLE_CAP,
  });
  tables.push({
    name: "org_users",
    title: "组织用户",
    rows: orgUsers.map((ou) => ({
      id: ou.id,
      orgName: orgNameOf(ou.orgId),
      userName: ou.user?.name ?? "",
      userEmail: ou.user?.email ?? "",
      permissions: ou.permissions ?? "",
      active: ou.active,
      createdAt: iso(ou.createdAt),
    })),
  });

  /* ---- 时段 ---- */
  const slots = await prisma.timeSlot.findMany({
    where: { ...inOrg, ...liveFilter },
    orderBy: [{ orgId: "asc" }, { sort: "asc" }],
    take: TABLE_CAP,
  });
  tables.push({
    name: "time_slots",
    title: "时段",
    rows: slots.map((s) => ({
      id: s.id,
      orgName: orgNameOf(s.orgId),
      name: s.name,
      startTime: s.startTime ?? "",
      endTime: s.endTime ?? "",
      sort: s.sort,
      active: s.active,
      createdAt: iso(s.createdAt),
    })),
  });

  /* ---- 积分模板 / 工作模板 ---- */
  const [tpls, works] = await Promise.all([
    prisma.pointTemplate.findMany({
      where: { ...inOrg, ...liveFilter },
      include: { workTemplate: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
      take: TABLE_CAP,
    }),
    prisma.workTemplate.findMany({ where: { ...inOrg, ...liveFilter }, orderBy: { createdAt: "asc" }, take: TABLE_CAP }),
  ]);
  const workNames = new Map(works.map((w) => [w.id, w.name]));
  tables.push(
    {
      name: "point_templates",
      title: "积分模板",
      rows: tpls.map((t) => ({
        id: t.id,
        orgName: orgNameOf(t.orgId),
        name: t.name,
        point: t.point,
        minPoint: t.minPoint ?? "",
        maxPoint: t.maxPoint ?? "",
        description: t.description ?? "",
        workTemplateName: t.workTemplate?.name ?? "",
        active: t.active,
        createdAt: iso(t.createdAt),
      })),
    },
    {
      name: "work_templates",
      title: "工作模板",
      rows: works.map((w) => ({
        id: w.id,
        orgName: orgNameOf(w.orgId),
        name: w.name,
        description: w.description ?? "",
        active: w.active,
        createdAt: iso(w.createdAt),
      })),
    }
  );

  /* ---- 分组 / 组成员 ---- */
  const [groups, gms] = await Promise.all([
    prisma.groupPreset.findMany({ where: { ...inOrg, ...liveFilter }, orderBy: { createdAt: "asc" }, take: TABLE_CAP }),
    prisma.groupMember.findMany({
      where: { ...inOrg, ...(opts.includeArchived ? {} : { groupPreset: { active: true }, orgMember: { active: true } }) },
      include: { groupPreset: { select: { name: true } }, orgMember: { select: { name: true } }, workTemplate: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
      take: TABLE_CAP,
    }),
  ]);
  tables.push(
    {
      name: "groups",
      title: "分组",
      rows: groups.map((g) => ({
        id: g.id,
        orgName: orgNameOf(g.orgId),
        name: g.name,
        description: g.description ?? "",
        active: g.active,
        createdAt: iso(g.createdAt),
      })),
    },
    {
      name: "group_members",
      title: "组成员",
      rows: gms.map((gm) => ({
        id: gm.id,
        orgName: orgNameOf(gm.orgId),
        groupName: gm.groupPreset.name,
        memberName: gm.orgMember.name,
        workTemplateName: gm.workTemplate.name,
        createdAt: iso(gm.createdAt),
      })),
    }
  );

  /* ---- 积分流水（时间段过滤） + 附件 ---- */
  const logWhere = { ...inOrg, ...(opts.includeArchived ? {} : { active: true }), ...(rangeWhere(start, end) ? { createdAt: rangeWhere(start, end) } : {}) };
  const logs = await prisma.pointLog.findMany({
    where: logWhere,
    include: {
      orgMember: { select: { name: true } },
      pointTemplate: { select: { name: true } },
      timeSlot: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
    take: TABLE_CAP,
  });
  tables.push({
    name: "point_logs",
    title: "积分流水",
    rows: logs.map((l) => {
      const snap = safeJson(l.snapshot);
      const op = safeJson(snap.operator);
      return {
        id: l.id,
        orgName: orgNameOf(l.orgId),
        memberName: (snap.memberName as string) ?? l.orgMember.name,
        point: l.point,
        note: l.note ?? "",
        templateName: (snap.templateName as string) ?? l.pointTemplate?.name ?? "",
        slotName: (snap.timeSlotName as string) ?? l.timeSlot?.name ?? "",
        balanceBefore: typeof snap.balanceBefore === "number" ? snap.balanceBefore : "",
        balanceAfter: typeof snap.balanceAfter === "number" ? snap.balanceAfter : "",
        operatorName: (op.name as string) ?? "",
        active: l.active,
        archiveReason: l.archiveReason ?? "",
        createdAt: iso(l.createdAt),
      };
    }),
  });

  const atts = await prisma.pointLogAttachment.findMany({
    where: { ...inOrg, ...(rangeWhere(start, end) ? { createdAt: rangeWhere(start, end) } : {}) },
    orderBy: { createdAt: "desc" },
    take: TABLE_CAP,
  });
  tables.push({
    name: "point_log_attachments",
    title: "流水附件",
    rows: atts.map((a) => ({
      id: a.id,
      orgName: orgNameOf(a.orgId),
      pointLogId: a.pointLogId,
      fileName: a.fileName,
      fileSize: a.fileSize,
      mimeType: a.mimeType,
      createdAt: iso(a.createdAt),
    })),
  });

  /* ---- 日程（时间段过滤） + 事件 + 申请 ---- */
  const schWhere = { ...inOrg, ...(opts.includeArchived ? {} : { active: true }), ...(rangeWhere(start, end) ? { createdAt: rangeWhere(start, end) } : {}) };
  const schedules = await prisma.schedule.findMany({
    where: schWhere,
    include: {
      orgMember: { select: { name: true } },
      timeSlot: { select: { name: true } },
      workTemplate: { select: { name: true } },
      pointTemplate: { select: { name: true } },
      failPointTemplate: { select: { name: true } },
    },
    orderBy: { createdAt: "desc" },
    take: TABLE_CAP,
  });
  const schTitles = new Map(schedules.map((s) => [s.id, s.title]));
  tables.push({
    name: "schedules",
    title: "日程",
    rows: schedules.map((s) => ({
      id: s.id,
      orgName: orgNameOf(s.orgId),
      title: s.title,
      content: s.content ?? "",
      status: s.status,
      memberName: s.orgMember?.name ?? "",
      slotName: s.timeSlot?.name ?? "",
      workTemplateName: s.workTemplate?.name ?? "",
      pointTemplateName: s.pointTemplate?.name ?? "",
      failPointTemplateName: s.failPointTemplate?.name ?? "",
      batchId: s.batchId ?? "",
      expireTime: dt(s.expireTime) ?? "",
      active: s.active,
      archiveReason: s.archiveReason ?? "",
      createdAt: iso(s.createdAt),
    })),
  });

  const events = await prisma.scheduleEvent.findMany({
    where: { ...inOrg, ...(rangeWhere(start, end) ? { createdAt: rangeWhere(start, end) } : {}) },
    include: { schedule: { select: { title: true } } },
    orderBy: { createdAt: "desc" },
    take: TABLE_CAP,
  });
  const slotNames = new Map(slots.map((s) => [s.id, s.name]));
  tables.push({
    name: "schedule_events",
    title: "日程事件",
    rows: events.map((e) => ({
      id: e.id,
      orgName: orgNameOf(e.orgId),
      scheduleTitle: e.schedule?.title ?? schTitles.get(e.scheduleId) ?? e.scheduleId,
      type: e.type,
      title: e.title,
      content: e.content ?? "",
      memberName: e.orgMemberId ? (memberNames.get(e.orgMemberId) ?? "") : "",
      slotName: e.timeSlotId ? (slotNames.get(e.timeSlotId) ?? "") : "",
      status: e.status,
      statusNote: e.statusNote ?? "",
      operatorName: e.operatorName ?? "",
      createdAt: iso(e.createdAt),
    })),
  });

  const crs = await prisma.scheduleChangeRequest.findMany({
    where: { ...inOrg, ...(opts.includeArchived ? {} : { active: true }) },
    include: { schedule: { select: { title: true } } },
    orderBy: { createdAt: "desc" },
    take: TABLE_CAP,
  });
  tables.push({
    name: "change_requests",
    title: "日程申请",
    rows: crs.map((c) => ({
      id: c.id,
      orgName: orgNameOf(c.orgId),
      scheduleTitle: c.schedule.title,
      status: c.status,
      active: c.active,
      archiveReason: c.archiveReason ?? "",
      createdAt: iso(c.createdAt),
    })),
  });

  /* ---- 公告（本组织；scope=all 时附带系统公告） ---- */
  const alerts = await prisma.alert.findMany({
    where: includeSystemAlerts ? { OR: [{ orgId: { in: orgIds } }, { orgId: null }] } : { orgId: { in: orgIds }, ...liveFilter },
    orderBy: { createdAt: "desc" },
    take: TABLE_CAP,
  });
  tables.push({
    name: "notices",
    title: "公告",
    rows: alerts.map((a) => ({
      id: a.id,
      orgName: a.orgId ? orgNameOf(a.orgId) : "（系统）",
      content: a.content,
      active: a.active,
      createdAt: iso(a.createdAt),
    })),
  });

  return tables;
}

/* ================= 存档数据集（仅 active=false 行） ================= */

async function archiveTables(orgIds: string[] | null, opts: ExportOpts): Promise<ExportTable[]> {
  // 复用组织数据集构建，但强制 includeArchived=true 后只保留 active=false 行
  const ids = orgIds ?? (await prisma.org.findMany({ select: { id: true } })).map((o) => o.id);
  const tables = await orgTables(ids, { ...opts, includeArchived: true });
  return tables
    .map((t) => ({ ...t, rows: t.rows.filter((r) => r.active === false) }))
    .filter((t) => t.name !== "org_info" || t.rows.length > 0);
}

/* ================= 系统用户 ================= */

async function usersTable(): Promise<ExportTable[]> {
  const users = await prisma.user.findMany({ orderBy: { createdAt: "asc" }, take: TABLE_CAP });
  return [
    {
      name: "users",
      title: "系统用户",
      rows: users.map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        phone: u.phone ?? "",
        prems: u.prems,
        active: u.active,
        description: u.description ?? "",
        createdAt: iso(u.createdAt),
        updatedAt: iso(u.updatedAt),
      })),
    },
  ];
}

/* ================= 公共统计 ================= */

async function publicTables(orgId: string | undefined): Promise<ExportTable[]> {
  const orgs = await prisma.org.findMany({
    where: orgId ? { id: orgId } : { publicStats: true, active: true },
    include: { _count: { select: { orgMembers: true, pointLogs: true } } },
  });
  const ids = orgs.map((o) => o.id);
  const points = ids.length ? await prisma.point.findMany({ where: { orgId: { in: ids } }, include: { orgMember: { select: { name: true } } } }) : [];
  const logAgg = ids.length
    ? await prisma.pointLog.groupBy({ by: ["orgId"], where: { orgId: { in: ids } }, _count: { _all: true }, _sum: { point: true } })
    : [];
  const logCounts = new Map(logAgg.map((g) => [g.orgId, g._count._all]));

  const summary: Row[] = [];
  const memberRows: Row[] = [];
  for (const o of orgs) {
    const bal = points.filter((p) => p.orgId === o.id);
    summary.push({
      orgId: o.id,
      orgName: o.name,
      description: o.description ?? "",
      publicStats: o.publicStats,
      memberCount: o._count.orgMembers,
      logCount: logCounts.get(o.id) ?? 0,
      totalBalance: bal.reduce((s, p) => s + p.point, 0),
    });
    bal
      .sort((a, b) => b.point - a.point)
      .forEach((p, i) => {
        memberRows.push({ orgName: o.name, memberName: p.orgMember.name, balance: p.point, rank: i + 1 });
      });
  }
  return [
    { name: "public_summary", title: "公共统计", rows: summary },
    { name: "public_members", title: "公共排行", rows: memberRows },
  ];
}

/* ================= 汇总入口 ================= */

export async function buildBundle(opts: ExportOpts): Promise<ExportBundle> {
  const tables: ExportTable[] = [];

  if (opts.scope === "users") {
    tables.push(...(await usersTable()));
  } else if (opts.scope === "public") {
    tables.push(...(await publicTables(opts.orgId)));
  } else if (opts.scope === "archive") {
    tables.push(...(await archiveTables(opts.orgId ? [opts.orgId] : null, opts)));
  } else if (opts.scope === "org") {
    tables.push(...(await orgTables([opts.orgId!], opts)));
  } else {
    // all：全部组织完整数据 + 系统用户 + 公共统计 + 存档行（组织表本身含归档行，无需另出存档表）
    const allIds = (await prisma.org.findMany({ select: { id: true } })).map((o) => o.id);
    tables.push(...(await orgTables(allIds, { ...opts, includeArchived: true }, true)));
    tables.push(...(await usersTable()));
    tables.push(...(await publicTables(undefined)));
  }

  let orgName: string | null = null;
  if (opts.orgId) {
    const o = await prisma.org.findUnique({ where: { id: opts.orgId }, select: { name: true } });
    orgName = o?.name ?? null;
  }

  const counts: Record<string, number> = {};
  for (const t of tables) counts[t.name] = t.rows.length;

  return {
    meta: {
      exportedAt: new Date().toISOString(),
      scope: opts.scope,
      orgId: opts.orgId ?? null,
      orgName,
      range: { start: opts.start ? opts.start.toISOString() : null, end: opts.end ? opts.end.toISOString() : null },
      includeArchived: opts.includeArchived,
      counts,
    },
    tables,
  };
}

/* ================= 渲染 ================= */

export function renderJson(bundle: ExportBundle): string {
  return JSON.stringify(
    {
      ...bundle.meta,
      tables: bundle.tables.map((t) => {
        const columns = unionKeys(t.rows);
        return { name: t.name, title: t.title, columns, rows: t.rows };
      }),
    },
    null,
    2
  );
}

/** 按首现顺序收集所有行字段的并集 */
function unionKeys(rows: Row[]): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    for (const k of Object.keys(r)) {
      if (!seen.has(k)) {
        seen.add(k);
        keys.push(k);
      }
    }
  }
  return keys;
}

function headerOf(key: string): string {
  return HEADER_MAP[key] ?? key;
}

export function renderCsv(table: ExportTable): string {
  const columns = unionKeys(table.rows);
  const headers = columns.map(headerOf);
  const rows = table.rows.map((r) => columns.map((c) => str(r[c])) as (string | number | null | undefined)[]);
  return toCsv(headers, rows);
}

export async function renderXlsx(bundle: ExportBundle): Promise<Buffer> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "积分管理系统";
  wb.created = new Date();

  for (const t of bundle.tables) {
    // sheet 名：中文名，Excel 限制 31 字符且不含 []:*?/\
    const sheetName = (t.title || t.name).replace(/[*?:[\]/\\]/g, "_").slice(0, 31);
    const ws = wb.addWorksheet(sheetName, { views: [{ state: "frozen", ySplit: 1 }] });
    const columns = unionKeys(t.rows);
    ws.addRow(columns.map(headerOf));
    for (const r of t.rows) ws.addRow(columns.map((c) => str(r[c])));
    // 简单列宽（getColumn 恒返回列对象，避免 ws.columns 稀疏数组含 null）
    columns.forEach((key, i) => {
      let max = (headerOf(key) ?? "").length;
      for (const r of t.rows) {
        const v = r[key];
        const len = v === null || v === undefined ? 0 : String(v).length;
        if (len > max) max = len;
      }
      ws.getColumn(i + 1).width = Math.min(40, Math.max(10, max + 2));
    });
    ws.getRow(1).font = { bold: true };
  }
  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf);
}

/** CSV 导出用：按名称找表（找不到返回 null） */
export function findTable(bundle: ExportBundle, name: string): ExportTable | null {
  return bundle.tables.find((t) => t.name === name) ?? null;
}

/** 所有可选数据集目录（供前端展示；key=表名） */
export const DATASET_CATALOG: Record<string, { title: string; scopes: ExportScope[] }> = {
  org_info: { title: "组织信息", scopes: ["all", "org"] },
  members: { title: "成员", scopes: ["all", "org", "archive"] },
  org_users: { title: "组织用户", scopes: ["all", "org", "archive"] },
  time_slots: { title: "时段", scopes: ["all", "org", "archive"] },
  point_templates: { title: "积分模板", scopes: ["all", "org", "archive"] },
  work_templates: { title: "工作模板", scopes: ["all", "org", "archive"] },
  groups: { title: "分组", scopes: ["all", "org", "archive"] },
  group_members: { title: "组成员", scopes: ["all", "org", "archive"] },
  point_logs: { title: "积分流水", scopes: ["all", "org", "archive"] },
  point_log_attachments: { title: "流水附件(元数据)", scopes: ["all", "org"] },
  schedules: { title: "日程", scopes: ["all", "org", "archive"] },
  schedule_events: { title: "日程事件", scopes: ["all", "org"] },
  change_requests: { title: "日程申请", scopes: ["all", "org", "archive"] },
  notices: { title: "公告", scopes: ["all", "org", "archive"] },
  users: { title: "系统用户", scopes: ["all", "users"] },
  public_summary: { title: "公共统计", scopes: ["all", "public"] },
  public_members: { title: "公共排行", scopes: ["all", "public"] },
};
