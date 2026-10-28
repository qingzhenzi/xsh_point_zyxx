<script setup lang="ts">
/** 超管聚合页：系统状态 / 系统配置 / 公共配置 / 全局公告 / 用户管理（含权限编辑，对齐桌面 SystemView + UsersView + AlertsView + SystemPermissionsView） */
import { computed, onMounted, reactive, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { systemApi, alertApi, userApi, orgApi, auditApi, type SystemStatus, type Alert, type User, type PermissionCatalog, type PermDef, type PermTemplate, type MailQueueResp, type MailTarget, type ScheduledTask, type ScheduledTaskRun, type LoadSnapshot, type AuditLog } from "@/api";
import { useAuthStore } from "@/stores/auth";
/** 竞态守卫：系统页多 tab/告警列表快速刷新时旧响应丢弃 */
const L = useLatest();
import { fmtDateTime } from "@app/utils/datetime";
import PermEditor from "@app/components/PermEditor.vue";
import RangeChips from "@app/components/RangeChips.vue";
import ArchiveReasonDialog from "@app/components/ArchiveReasonDialog.vue";
import { useSafeBack } from "@app/composables/navigation";
import { useLatest, withRefresh } from "@app/composables/latest";

const onBack = useSafeBack();

const router = useRouter();
const auth = useAuthStore();
const isSuper = computed(() => auth.user?.prems === "superadmin");
/** 页面内兜底：非授权用户直接输 URL 时显示无权（入口已按 canManageUsers 控制显隐） */
const canAccess = computed(() => auth.loaded && auth.canManageUsers);

const tab = ref(0);

/* ---------- 系统状态 ---------- */
const status = ref<SystemStatus | null>(null);
async function loadStatus() {
  try {
    status.value = await systemApi.getStatus();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  }
}
function fmtUptime(sec: number) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}天${h}时` : h ? `${h}时${m}分` : `${m}分`;
}

/* ---------- 配置（系统 config + 公共 cfg） ---------- */
const configKv = ref<{ key: string; value: string }[]>([]);
const cfgKv = ref<{ key: string; value: string }[]>([]);
const editingKv = ref<{ list: "config" | "cfg"; key: string; value: string; isNew: boolean } | null>(null);

async function loadConfig() {
  try {
    const [c, g] = await Promise.all([systemApi.getConfig(), systemApi.getCfg()]);
    configKv.value = Object.entries(c).map(([key, value]) => ({ key, value }));
    cfgKv.value = Object.entries(g).map(([key, value]) => ({ key, value }));
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  }
}

function openKv(list: "config" | "cfg", key = "", value = "") {
  editingKv.value = { list, key, value, isNew: !key };
}
async function saveKv() {
  if (!editingKv.value) return;
  if (!editingKv.value.key.trim()) return showToast("请输入键名");
  try {
    if (editingKv.value.list === "config") await systemApi.setConfig(editingKv.value.key.trim(), editingKv.value.value);
    else await systemApi.setCfg(editingKv.value.key.trim(), editingKv.value.value);
    showToast({ type: "success", message: "已保存" });
    editingKv.value = null;
    loadConfig();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  }
}

/* ---------- 全局公告 ---------- */
const alerts = ref<Alert[]>([]);
const showAlert = ref(false);
const alertForm = ref({ id: "", content: "" });
async function loadAlerts() {
  try {
    const d = await alertApi.list({ page: 1, pageSize: 50 });
    alerts.value = d.list;
  } catch {
    alerts.value = [];
  }
}
function openAlert(a?: Alert) {
  alertForm.value = a ? { id: a.id, content: a.content } : { id: "", content: "" };
  showAlert.value = true;
}
async function saveAlert() {
  if (!alertForm.value.content.trim()) return showToast("请输入内容");
  try {
    if (alertForm.value.id) await alertApi.update(alertForm.value.id, { content: alertForm.value.content.trim() });
    else await alertApi.create(alertForm.value.content.trim());
    showToast({ type: "success", message: "已保存" });
    showAlert.value = false;
    loadAlerts();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  }
}
async function toggleAlert(a: Alert) {
  try {
    await alertApi.update(a.id, { active: !a.active });
    showToast({ type: "success", message: a.active ? "已停用" : "已启用" });
    loadAlerts();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}

/* ---------- 用户管理 ---------- */
const users = ref<User[]>([]);
const userQ = ref("");
const userPage = ref(1);
const userTotal = ref(0);
const userLoading = ref(false);
const userFinished = ref(false);
const showUser = ref(false);
const userForm = ref({
  id: "",
  email: "",
  name: "",
  password: "",
  phone: "",
  description: "",
  prems: "user" as "user" | "admin" | "superadmin",
  active: true,
  permissions: [] as string[],
});
const userSaving = ref(false);

const userParams = () => ({
  page: userPage.value,
  pageSize: 20,
  q: userQ.value || undefined,
  prems: userFilter.value.prems || undefined,
  active: userFilter.value.active || undefined,
});

async function loadUsers(reset = false) {
  if (reset) {
    userPage.value = 1;
    userFinished.value = false;
  }
  userLoading.value = true;
  try {
    const d = await userApi.list(userParams());
    userTotal.value = d.total;
    users.value = reset ? d.list : [...users.value, ...d.list];
    if (users.value.length >= d.total || d.list.length < 20) userFinished.value = true;
    else userPage.value += 1;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
    userFinished.value = true;
  } finally {
    userLoading.value = false;
  }
}

let userSearchTimer: ReturnType<typeof setTimeout> | undefined;
function onUserSearch() {
  clearTimeout(userSearchTimer);
  userSearchTimer = setTimeout(() => loadUsers(true), 350);
}

/** 筛选（角色/状态，与关键词组合） */
const userFilter = ref<{ prems: string; active: string }>({ prems: "", active: "" });
const USER_PREMS_OPTS = [
  { text: "全部角色", value: "" },
  { text: "超级管理员", value: "superadmin" },
  { text: "管理员", value: "admin" },
  { text: "普通用户", value: "user" },
];
const USER_ACTIVE_OPTS = [
  { text: "全部状态", value: "" },
  { text: "启用", value: "1" },
  { text: "停用", value: "0" },
];
function onUserFilter() {
  loadUsers(true);
}

function openUser(u?: User) {
  userForm.value = u
    ? {
        id: u.id,
        email: u.email,
        name: u.name,
        password: "",
        phone: u.phone ?? "",
        description: u.description ?? "",
        prems: u.prems,
        active: u.active,
        permissions: u.permissions ? (typeof u.permissions === "string" ? (JSON.parse(u.permissions) as string[]) : u.permissions) : [],
      }
    : { id: "", email: "", name: "", password: "", phone: "", description: "", prems: "user", active: true, permissions: [] };
  showUser.value = true;
}

async function saveUser() {
  const f = userForm.value;
  if (!f.id && !f.email.trim()) return showToast("请输入邮箱");
  if (!f.name.trim()) return showToast("请输入姓名");
  if (!f.id && !f.password) return showToast("请设置初始密码");
  userSaving.value = true;
  try {
    if (f.id) {
      await userApi.update(f.id, {
        name: f.name.trim(),
        // 邮箱可改（后端查重 + 忽略未变化）；改动后用户需用新邮箱登录
        email: f.email.trim(),
        phone: f.phone.trim() || null,
        description: f.description.trim() || null,
        // 角色与系统级权限仅超管可改（后端同步强制）：管理员不提交这两个字段
        ...(isSuper.value ? { prems: f.prems, permissions: [...f.permissions] } : {}),
        active: f.active,
        ...(f.password && { password: f.password }),
      });
    } else {
      await userApi.create({
        email: f.email.trim(),
        name: f.name.trim(),
        password: f.password,
        phone: f.phone.trim() || undefined,
        description: f.description.trim() || undefined,
        prems: isSuper.value ? f.prems : "user", // 管理员只能创建普通用户
      });
    }
    navigator.vibrate?.(15);
    showToast({ type: "success", message: f.id ? "已保存" : "已创建" });
    showUser.value = false;
    loadUsers(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    userSaving.value = false;
  }
}

async function removeUser(u: User) {
  try {
    await showConfirmDialog({ title: "删除用户", message: `删除 ${u.email}？该操作不可恢复` });
  } catch {
    return;
  }
  try {
    await userApi.remove(u.id);
    showToast({ type: "success", message: "已删除" });
    loadUsers(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "删除失败");
  }
}

/* ---------- 用户权限编辑 ---------- */
const showPerm = ref(false);
const permTemplates = ref<PermTemplate[]>([]);
const permSaving = ref(false);

async function openPermEditor() {
  showPerm.value = true;
  if (!permCatalog.value) {
    try {
      const c: PermissionCatalog = await systemApi.getPermissions();
      permCatalog.value = c;
      permTemplates.value = c.templates.system ?? [];
    } catch (e) {
      showToast(e instanceof Error ? e.message : "权限目录加载失败");
    }
  }
}

async function savePerms() {
  if (!userForm.value.id) return;
  permSaving.value = true;
  try {
    await userApi.update(userForm.value.id, { permissions: [...userForm.value.permissions] });
    showToast({ type: "success", message: "权限已保存" });
    showPerm.value = false;
    loadUsers(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    permSaving.value = false;
  }
}

const PERM_COUNT = (u: User) => {
  if (!u.permissions) return 0;
  try {
    return typeof u.permissions === "string" ? (JSON.parse(u.permissions) as string[]).length : u.permissions.length;
  } catch {
    return 0;
  }
};

const PREMS_TEXT: Record<string, string> = { superadmin: "超管", admin: "管理员", user: "用户" };

/* ---------- 权限目录 ---------- */
const permCatalog = ref<PermissionCatalog | null>(null);
async function loadPerms() {
  try {
    permCatalog.value = await systemApi.getPermissions();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  }
}

/* ---------- 数据导出 ---------- */
const EX_SCOPES = [
  { value: "all", label: "全部" },
  { value: "org", label: "组织数据" },
  { value: "users", label: "系统用户" },
  { value: "public", label: "公共统计" },
  { value: "archive", label: "存档数据" },
];
const EX_FORMATS = [
  { value: "xlsx", label: "XLSX" },
  { value: "json", label: "JSON" },
  { value: "csv", label: "CSV" },
];
const EX_DATASETS: Record<string, { title: string; scopes: string[] }> = {
  org_info: { title: "组织信息", scopes: ["all", "org"] },
  members: { title: "成员", scopes: ["all", "org", "archive"] },
  org_users: { title: "组织用户", scopes: ["all", "org", "archive"] },
  time_slots: { title: "时段", scopes: ["all", "org", "archive"] },
  point_templates: { title: "积分模板", scopes: ["all", "org", "archive"] },
  work_templates: { title: "工作模板", scopes: ["all", "org", "archive"] },
  groups: { title: "分组", scopes: ["all", "org", "archive"] },
  group_members: { title: "组成员", scopes: ["all", "org", "archive"] },
  point_logs: { title: "积分流水", scopes: ["all", "org", "archive"] },
  point_log_attachments: { title: "流水附件", scopes: ["all", "org"] },
  schedules: { title: "日程", scopes: ["all", "org", "archive"] },
  schedule_events: { title: "日程事件", scopes: ["all", "org"] },
  change_requests: { title: "日程申请", scopes: ["all", "org", "archive"] },
  notices: { title: "公告", scopes: ["all", "org", "archive"] },
  users: { title: "系统用户", scopes: ["all", "users"] },
  public_summary: { title: "公共统计", scopes: ["all", "public"] },
  public_members: { title: "公共排行", scopes: ["all", "public"] },
};
const exScope = ref("org");
const exOrgId = ref("");
const exOrgs = ref<{ id: string; name: string }[]>([]);
const exStart = ref("");
const exEnd = ref("");
const exFormat = ref("xlsx");
const exDataset = ref("point_logs");
const exIncludeArchived = ref(true);
const exOrgNeeded = computed(() => ["org", "public", "archive"].includes(exScope.value));
const exDatasetOptions = computed(() =>
  Object.entries(EX_DATASETS)
    .filter(([, v]) => v.scopes.includes(exScope.value))
    .map(([k, v]) => ({ value: k, label: v.title }))
);
async function loadExportOrgs() {
  if (exOrgs.value.length) return;
  try {
    const d = await orgApi.allOrgs({ pageSize: 100 });
    exOrgs.value = d.list.map((o) => ({ id: o.id, name: o.name }));
  } catch {
    exOrgs.value = [];
  }
}
function onExRange(v: { start: string; end: string }) {
  exStart.value = v.start;
  exEnd.value = v.end;
}
function doExport() {
  if (exOrgNeeded.value && !exOrgId.value) return showToast("请先选择组织");
  if (exFormat.value === "csv" && !exDatasetOptions.value.some((d) => d.value === exDataset.value))
    return showToast("CSV 为单表格式，请选择数据集");
  const p = new URLSearchParams({ scope: exScope.value, format: exFormat.value });
  if (exOrgNeeded.value && exOrgId.value) p.set("orgId", exOrgId.value);
  if (exFormat.value === "csv") p.set("dataset", exDataset.value);
  if (exStart.value) {
    p.set("startDate", exStart.value);
    p.set("endDate", exEnd.value);
  }
  p.set("includeArchived", exIncludeArchived.value ? "1" : "0");
  window.location.href = `/api/system/export?${p.toString()}`;
}

/* ---------- 邮件通知队列 ---------- */
const MAIL_STATUS: Record<string, string> = { pending: "待投递", sending: "发送中", sent: "已发送", failed: "失败", dead: "死信" };
const MAIL_STATUS_COLOR: Record<string, "primary" | "warning" | "success" | "danger"> = { pending: "primary", sending: "warning", sent: "success", failed: "danger", dead: "danger" };
const MAIL_KIND: Record<string, string> = { point: "积分", schedule: "日程", review: "审核", notice: "公告", test: "测试", generic: "通用", backup: "定时备份", report: "变动报告", alert: "异常告警" };
type MailJob = MailQueueResp["list"][number];
const qStats = ref<MailQueueResp["stats"] | null>(null);
const qList = ref<MailJob[]>([]);
const qTotal = ref(0);
const qPage = ref(1);
const qStatus = ref("");
const qLoading = ref(false);
const Q_PAGE_SIZE = 20;

async function loadQueue() {
  qLoading.value = true;
  try {
    const d = await systemApi.mailQueue({ status: qStatus.value || undefined, page: qPage.value, pageSize: Q_PAGE_SIZE });
    qStats.value = d.stats;
    qTotal.value = d.total;
    qList.value = qPage.value === 1 ? d.list : [...qList.value, ...d.list];
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  } finally {
    qLoading.value = false;
  }
}
function setQStatus(s: string) {
  if (qStatus.value === s) return;
  qStatus.value = s;
  qPage.value = 1;
  loadQueue();
}
function qMore() {
  qPage.value += 1;
  loadQueue();
}
/** 单条操作：重试（failed/dead）/ 删除 */
async function jobAction(action: "retry" | "delete", job: MailJob) {
  try {
    await showConfirmDialog({ title: action === "retry" ? "重新投递" : "删除邮件", message: `${job.subject}\n收件人：${job.to}` });
  } catch {
    return;
  }
  try {
    await systemApi.mailQueueAction(action, job.id);
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "已执行" });
    qPage.value = 1;
    loadQueue();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}
/** 批量运维：手动投递 / 清空已发送 / 清空死信 */
async function queueAction(action: "dispatch" | "clearSent" | "clearDead") {
  const conf = {
    dispatch: { title: "手动投递", message: "立即扫描队列并发送到期邮件？" },
    clearSent: { title: "清空已发送", message: "删除全部已发送记录？该操作不可恢复" },
    clearDead: { title: "清空死信", message: "删除全部死信邮件？该操作不可恢复" },
  }[action];
  try {
    await showConfirmDialog(conf);
  } catch {
    return;
  }
  try {
    const r = await systemApi.mailQueueAction(action);
    navigator.vibrate?.(15);
    const msg = action === "dispatch" ? `成功 ${r.dispatched?.sent ?? 0}，失败 ${r.dispatched?.failed ?? 0}` : `已删除 ${r.deleted ?? 0} 条`;
    showToast({ type: "success", message: msg });
    qPage.value = 1;
    loadQueue();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}

function onTabChange() {
  // 管理员：唯一 tab = 用户管理（敏感 tab 不渲染，索引不会命中后续分支）
  if (!isSuper.value) {
    loadUsers(true);
    return;
  }
  if (tab.value === 0) loadStatus();
  else if (tab.value === 1) loadConfig();
  else if (tab.value === 2) loadAlerts();
  else if (tab.value === 3) loadUsers(true);
  else if (tab.value === 4) loadPerms();
  else if (tab.value === 5) loadExportOrgs();
  else if (tab.value === 6) {
    loadSettings();
    loadExportOrgs();
  } else if (tab.value === 7) loadQueue();
  else if (tab.value === 8) loadMailTargets();
  else if (tab.value === 9) loadSysTasks();
  else if (tab.value === 10) loadSysAlerts(true);
}

/* ============================== 系统告警（scope=task 的 alert/reconcile 审计） ============================== */
const sysAlerts = ref<AuditLog[]>([]);
const saPage = ref(1);
const saLoading = ref(false);
const saFinished = ref(false);
const saRefreshing = ref(false);
const saExpanded = ref<string>("");
const SA_TAG: Record<string, { text: string; color: "danger" | "warning" | "primary" }> = {
  "服务器负载": { text: "负载告警", color: "danger" },
  "定时任务": { text: "任务失败", color: "danger" },
  "积分对账": { text: "对账", color: "warning" },
  "告警投递兜底": { text: "投递兜底", color: "primary" },
  "告警投递失败": { text: "投递失败", color: "danger" },
};

async function loadSysAlerts(reset = false) {
  const s = L.begin();
  if (reset) {
    saPage.value = 1;
    saFinished.value = false;
    sysAlerts.value = [];
  }
  saLoading.value = true;
  try {
    const d = await auditApi.list({ scope: "task", action: "alert,reconcile", operatorType: "system", page: saPage.value, pageSize: 20 });
    if (!L.is(s)) return; // 快速刷新/分页时旧响应丢弃
    sysAlerts.value = saPage.value === 1 ? d.list : [...sysAlerts.value, ...d.list];
    saFinished.value = sysAlerts.value.length >= d.total;
    saPage.value += 1;
  } catch (e) {
    if (L.is(s)) {
      showToast(e instanceof Error ? e.message : "加载失败");
      saFinished.value = true;
    }
  } finally {
    if (L.is(s)) {
      saLoading.value = false;
      saRefreshing.value = false;
    }
  }
}

function saTag(a: AuditLog) {
  return SA_TAG[a.targetType] ?? { text: a.action === "reconcile" ? "对账" : "告警", color: "warning" as const };
}

/** 告警详情摘要：优先关键字段，兜底 JSON 截断 */
function saBrief(a: AuditLog): string {
  const d = a.detail as Record<string, unknown> | null | undefined;
  if (!d) return "";
  const parts: string[] = [];
  if (typeof d.error === "string") parts.push(`错误：${d.error}`);
  if (typeof d.kind === "string") parts.push(`资源：${d.kind}`);
  if (d.usage != null) parts.push(`当前：${String(d.usage)}`);
  if (typeof d.date === "string") parts.push(`对账日期：${d.date}`);
  if (d.checkedMembers != null) parts.push(`核对成员：${String(d.checkedMembers)}`);
  if (Array.isArray(d.drifts)) parts.push(`偏差条目：${d.drifts.length}`);
  if (typeof d.subject === "string") parts.push(`主题：${d.subject}`);
  const s = parts.join("；");
  return s || JSON.stringify(d).slice(0, 160);
}

/** 展开行：detail 全量格式化 */
function saDetailText(a: AuditLog): string {
  const d = a.detail;
  if (!d || !Object.keys(d).length) return "（无详情）";
  return JSON.stringify(d, null, 2);
}

/* ============================== 时区选择（task_timezone 等 timezone 类型设置） ============================== */
const TZ_COMMON = [
  "Asia/Shanghai", "Asia/Hong_Kong", "Asia/Taipei", "Asia/Singapore", "Asia/Tokyo", "Asia/Seoul",
  "Asia/Bangkok", "Asia/Dubai", "Asia/Kolkata", "Europe/London", "Europe/Paris", "Europe/Berlin",
  "Europe/Moscow", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles",
  "America/Sao_Paulo", "Australia/Sydney", "Pacific/Auckland", "UTC",
];
/** Intl 全量 IANA 时区（浏览器不支持时回退常用列表） */
const allTimezones: string[] = (() => {
  try {
    const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
    if (fn) return fn.call(Intl, "timeZone");
  } catch { /* ignore */ }
  return TZ_COMMON;
})();
const showTz = ref(false);
const tzSearch = ref("");
const tzKey = ref("");
const browserTz = (() => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ""; }
})();
const tzList = computed(() => {
  const q = tzSearch.value.trim().toLowerCase();
  const all = q ? allTimezones.filter((z) => z.toLowerCase().includes(q)) : allTimezones;
  // 常用时区（且未被搜索过滤）排前面
  const common = TZ_COMMON.filter((z) => all.includes(z));
  return [...common, ...all.filter((z) => !common.includes(z))];
});
function tzDisplay(v: string | undefined) {
  return v ? v : "跟随服务器系统时区";
}
function openTz(key: string) {
  tzKey.value = key;
  tzSearch.value = "";
  showTz.value = true;
}
function pickTz(z: string) {
  settingForm.value[tzKey.value] = z;
  showTz.value = false;
}

/* ---------- 邮件投递目标（系统级） ---------- */
const mtList = ref<MailTarget[]>([]);
const mtLoading = ref(false);
const MT_CAT: Record<string, string> = { backup: "备份", report: "报告", alert: "告警" };
const MT_MODE: Record<string, string> = { realtime: "实时", digest: "摘要", off: "关闭" };
function mtCatText(v: string) {
  const parts = v.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.includes("*")) return "全部";
  return parts.map((p) => MT_CAT[p] ?? p).join("、") || "-";
}
async function loadMailTargets() {
  mtLoading.value = true;
  try {
    mtList.value = (await systemApi.mailTargetList()).list;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  } finally {
    mtLoading.value = false;
  }
}
const showMt = ref(false);
const mtSaving = ref(false);
const mtEditingId = ref<string | null>(null);
const mtForm = reactive({ email: "", label: "", catBackup: true, catReport: true, catAlert: true, reportMode: "digest", active: true });
function openMt(row?: MailTarget) {
  mtEditingId.value = row?.id ?? null;
  const parts = (row?.categories ?? "backup,report").split(",").map((s) => s.trim());
  Object.assign(mtForm, {
    email: row?.email ?? "",
    label: row?.label ?? "",
    catBackup: parts.includes("*") || parts.includes("backup"),
    catReport: parts.includes("*") || parts.includes("report"),
    catAlert: parts.includes("*") || parts.includes("alert"),
    reportMode: row?.reportMode ?? "digest",
    active: row?.active ?? true,
  });
  showMt.value = true;
}
async function saveMt() {
  const email = mtForm.email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showToast("请输入有效邮箱");
  const catParts = [mtForm.catBackup ? "backup" : "", mtForm.catReport ? "report" : "", mtForm.catAlert ? "alert" : ""].filter(Boolean);
  const categories = catParts.length === 3 ? "*" : catParts.join(",");
  if (!categories) return showToast("请至少订阅一个类别");
  mtSaving.value = true;
  try {
    const payload = { email, label: mtForm.label.trim() || undefined, categories, reportMode: mtForm.reportMode, active: mtForm.active };
    if (mtEditingId.value) await systemApi.mailTargetUpdate(mtEditingId.value, payload);
    else await systemApi.mailTargetCreate(payload);
    showToast({ type: "success", message: "已保存" });
    showMt.value = false;
    loadMailTargets();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    mtSaving.value = false;
  }
}
async function toggleMt(row: MailTarget) {
  try {
    await systemApi.mailTargetUpdate(row.id, { active: !row.active });
    showToast({ type: "success", message: row.active ? "已停用" : "已启用" });
    loadMailTargets();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}
async function removeMt(row: MailTarget) {
  try {
    await showConfirmDialog({ title: "删除", message: `确定删除「${row.email}」？` });
  } catch {
    return;
  }
  try {
    await systemApi.mailTargetRemove(row.id);
    showToast({ type: "success", message: "已删除" });
    loadMailTargets();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "删除失败");
  }
}
async function testMt() {
  try {
    const r = await systemApi.mailTargetTest("system");
    showToast({ type: "success", message: `测试邮件已入队（${r.queued} 个目标）` });
  } catch (e) {
    showToast(e instanceof Error ? e.message : "发送失败");
  }
}

/* ---------- 系统级定时任务（邮件备份） ---------- */
const ST_SCOPE: Record<string, string> = { all: "全站", org: "指定组织", users: "系统用户", public: "公共统计", archive: "存档" };
const ST_FMT: Record<string, string> = { xlsx: "XLSX", json: "JSON", csv: "CSV" };
const ST_TARGET: Record<string, string> = { system: "系统邮箱", org: "组织邮箱", both: "系统+组织" };
const ST_WEEK = ["日", "一", "二", "三", "四", "五", "六"];
const ST_DATASETS: Record<string, string[]> = {
  all: ["org_info", "members", "org_users", "time_slots", "point_templates", "work_templates", "groups", "group_members", "point_logs", "point_log_attachments", "schedules", "schedule_events", "change_requests", "notices", "users", "public_summary", "public_members"],
  org: ["org_info", "members", "org_users", "time_slots", "point_templates", "work_templates", "groups", "group_members", "point_logs", "point_log_attachments", "schedules", "schedule_events", "change_requests", "notices"],
  users: ["users"],
  public: ["public_summary", "public_members"],
  archive: ["members", "org_users", "time_slots", "point_templates", "work_templates", "groups", "group_members", "point_logs", "schedules", "change_requests", "notices"],
};
const stList = ref<ScheduledTask[]>([]);
const stTotal = ref(0);
const stLoading = ref(false);
const stArchived = ref(false);
function stTriggerText(t: ScheduledTask) {
  const time = t.triggerType === "once" ? fmtDateTime(t.onceAt ?? "") : t.runTime ?? "";
  switch (t.triggerType) {
    case "once": return `单次 · ${time}`;
    case "daily": return `每天 ${time}`;
    case "weekly": return `每周${ST_WEEK[t.weekday ?? 0]} ${time}`;
    case "monthly": return `每月 ${t.dayOfMonth} 日 ${time}`;
    case "yearly": return `每年 ${t.month} 月 ${t.dayOfMonth} 日 ${time}`;
    default: return t.triggerType;
  }
}
function stActionText(t: ScheduledTask) {
  const org = t.backupScope === "org" ? exOrgs.value.find((o) => o.id === t.backupOrgId)?.name ?? "" : "";
  return `${ST_SCOPE[t.backupScope ?? "all"]}${org ? `·${org}` : ""} → ${ST_FMT[t.backupFormat ?? "xlsx"]}`;
}
/* ---------- 调度器健康（看门狗心跳） ---------- */
const stScheduler = ref<{ beatAt: string | null; stale: boolean; staleMs: number; load: LoadSnapshot | null } | null>(null);
async function loadStScheduler() {
  try {
    stScheduler.value = await systemApi.schedulerStatus();
  } catch {
    stScheduler.value = null; // 接口异常时不展示状态条
  }
}

/** 负载快照摘要（容器部署时主机与容器分列） */
function loadText(load: LoadSnapshot): string {
  const parts: string[] = [];
  const env = load.env;
  parts.push(
    env.inContainer
      ? `部署环境：容器${env.ctCpuCores ? ` · CPU 配额 ${env.ctCpuCores} 核` : " · 未检测到 CPU 限额"}${env.ctMemLimitMB ? ` · 内存限额 ${env.ctMemLimitMB} MB` : " · 未检测到内存限额"}`
      : "部署环境：主机（非容器）"
  );
  const h = load.host;
  parts.push(`主机 CPU ${h.cpuPct == null ? "-" : h.cpuPct.toFixed(1)}% · 内存 ${h.memPct}% · 磁盘 ${load.diskPct == null ? "-" : load.diskPct + "%"}${load.ioMbps == null ? "" : ` · IO ${load.ioMbps} MB/s`}`);
  if (load.container) {
    const c = load.container;
    const seg: string[] = [];
    if (c.cpuPct != null) seg.push(`CPU ${c.cpuPct.toFixed(1)}%（配额 ${load.env.ctCpuCores} 核）`);
    if (c.memPct != null) seg.push(`内存 ${c.memPct}%（限额 ${load.env.ctMemLimitMB} MB）`);
    if (seg.length) parts.push(`容器：${seg.join(" · ")}`);
  }
  return parts.join("；");
}

async function loadSysTasks(reset = true) {
  stLoading.value = true;
  try {
    if (reset) loadStScheduler();
    const d = await systemApi.taskList({ page: reset ? 1 : Math.ceil(stList.value.length / 20) + 1, pageSize: 20, active: stArchived.value ? "false" : undefined });
    if (reset) stList.value = d.list;
    else stList.value = [...stList.value, ...d.list];
    stTotal.value = d.total;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  } finally {
    stLoading.value = false;
  }
}
function stMore() {
  loadSysTasks(false);
}
const showSt = ref(false);
const stSaving = ref(false);
const stEditingId = ref<string | null>(null);
const stForm = reactive({
  name: "", triggerType: "daily" as "once" | "daily" | "weekly" | "monthly" | "yearly",
  runTime: "09:00", weekday: 1, dayOfMonth: 1, month: 1, onceAt: "",
  backupScope: "all" as "all" | "org" | "users" | "public" | "archive",
  backupOrgId: "", backupFormat: "xlsx" as "xlsx" | "json" | "csv",
  backupDataset: "point_logs", backupTargetScope: "system" as "system" | "org" | "both",
});
const stDatasetOptions = computed(() => (ST_DATASETS[stForm.backupScope] ?? []).map((v) => ({ value: v, label: v })));
function openSt(row?: ScheduledTask) {
  if (!exOrgs.value.length) loadExportOrgs();
  stEditingId.value = row?.id ?? null;
  Object.assign(stForm, {
    name: row?.name ?? "",
    triggerType: (row?.triggerType === "member_created" ? "daily" : row?.triggerType ?? "daily") as typeof stForm.triggerType,
    runTime: row?.runTime ?? "09:00",
    weekday: row?.weekday ?? 1,
    dayOfMonth: row?.dayOfMonth ?? 1,
    month: row?.month ?? 1,
    onceAt: row?.onceAt ? (() => { const d = new Date(row.onceAt); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); })() : "",
    backupScope: (row?.backupScope ?? "all") as typeof stForm.backupScope,
    backupOrgId: row?.backupOrgId ?? "",
    backupFormat: (row?.backupFormat ?? "xlsx") as typeof stForm.backupFormat,
    backupDataset: row?.backupDataset ?? "point_logs",
    backupTargetScope: (row?.backupTargetScope ?? "system") as typeof stForm.backupTargetScope,
  });
  showSt.value = true;
}
async function saveSt() {
  if (!stForm.name.trim()) return showToast("请输入任务名称");
  if (stForm.triggerType === "once" && !stForm.onceAt) return showToast("请选择触发时间");
  if (stForm.backupScope === "org" && !stForm.backupOrgId) return showToast("请选择备份目标组织");
  stSaving.value = true;
  try {
    const payload = {
      name: stForm.name.trim(),
      triggerType: stForm.triggerType,
      runTime: stForm.triggerType !== "once" ? stForm.runTime : null,
      weekday: stForm.triggerType === "weekly" ? stForm.weekday : null,
      dayOfMonth: ["monthly", "yearly"].includes(stForm.triggerType) ? stForm.dayOfMonth : null,
      month: stForm.triggerType === "yearly" ? stForm.month : null,
      onceAt: stForm.triggerType === "once" && stForm.onceAt ? new Date(stForm.onceAt).toISOString() : null,
      actionType: "backup" as const,
      backupScope: stForm.backupScope,
      backupOrgId: stForm.backupScope === "org" ? stForm.backupOrgId || null : null,
      backupFormat: stForm.backupFormat,
      backupDataset: stForm.backupFormat === "csv" ? stForm.backupDataset : null,
      backupTargetScope: stForm.backupTargetScope,
    };
    if (stEditingId.value) await systemApi.taskUpdate(stEditingId.value, payload);
    else await systemApi.taskCreate(payload);
    showToast({ type: "success", message: "已保存" });
    showSt.value = false;
    loadSysTasks();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    stSaving.value = false;
  }
}
const stRunningId = ref<string | null>(null);
async function runSt(row: ScheduledTask) {
  stRunningId.value = row.id;
  try {
    const { run } = await systemApi.taskRunNow(row.id);
    if (run.result === "success") showToast({ type: "success", message: `已入队 ${run.detail?.recipients ?? 0} 个邮箱` });
    else showToast(run.detail?.error ?? "执行失败");
    loadSysTasks();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "执行失败");
  } finally {
    stRunningId.value = null;
  }
}
async function archiveSt(row: ScheduledTask) {
  // 归档：必须填写归档原因（与桌面/组织任务一致）；恢复：直接确认
  if (row.active) {
    stArchTarget.value = row;
    showStArch.value = true;
    return;
  }
  try {
    await showConfirmDialog({ title: "恢复任务", message: `恢复「${row.name}」自动执行？` });
  } catch {
    return;
  }
  try {
    await systemApi.taskArchive(row.id, true);
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "已恢复" });
    loadSysTasks();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}
/** 归档原因弹层（showConfirmDialog 无法输入原因，且其确认回调 resolve undefined，不能解构 { value }） */
const showStArch = ref(false);
const stArchTarget = ref<ScheduledTask | null>(null);
function confirmStArchive(reason: string) {
  const row = stArchTarget.value;
  if (!row) return;
  systemApi.taskArchive(row.id, false, reason)
    .then(() => {
      navigator.vibrate?.(15);
      showToast({ type: "success", message: "已归档" });
      loadSysTasks();
    })
    .catch((e) => showToast(e instanceof Error ? e.message : "操作失败"));
}
/* 执行记录 */
const showRuns = ref(false);
const showStOrgPicker = ref(false);
const showDatasetPicker = ref(false);
const runsTask = ref<ScheduledTask | null>(null);
const runs = ref<ScheduledTaskRun[]>([]);
const runsLoading = ref(false);
function runDetailText(run: ScheduledTaskRun) {
  const d = run.detail;
  if (!d) return "-";
  if (run.result === "success") return `入队 ${d.recipients ?? 0} 个邮箱 · ${(d.filename as string) ?? ""}`;
  return d.error ?? "失败";
}
async function openRuns(row: ScheduledTask) {
  runsTask.value = row;
  runs.value = [];
  showRuns.value = true;
  runsLoading.value = true;
  try {
    const d = await systemApi.taskRuns(row.id, { page: 1, pageSize: 20 });
    runs.value = d.list;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  } finally {
    runsLoading.value = false;
  }
}

/* ---------- 系统设置（表单化） ---------- */
interface SettingItem {
  key: string;
  label: string;
  type: "string" | "password" | "number" | "bool" | "info" | "timezone";
  description: string;
  group: "mail" | "site" | "security" | "notify" | "monitor";
  value: string;
  hasValue: boolean;
  source: "db" | "env" | "unset";
  /** 枚举可选值（string 类型专属）：存在时渲染为选择器 */
  options?: string[];
}
const settingItems = ref<SettingItem[]>([]);
const settingForm = ref<Record<string, string>>({});
const settingSaving = ref(false);
const testMailTo = ref("");
const GROUP_LABELS: Record<string, string> = { site: "站点 / 存储", mail: "邮件 SMTP", security: "安全", notify: "邮件通知", report: "变动报告 / 备份", monitor: "服务器负载" };
async function loadSettings() {
  try {
    const d = await systemApi.getSettings();
    settingItems.value = d.items;
    const f: Record<string, string> = {};
    for (const it of d.items) f[it.key] = it.type === "password" ? "" : it.value;
    settingForm.value = f;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  }
}

async function saveSettings() {
  const values: Record<string, string> = {};
  for (const it of settingItems.value) {
    if (it.type === "info") continue;
    const v = (settingForm.value[it.key] ?? "").trim();
    if (it.type === "password" && v === "") continue;
    values[it.key] = it.type === "bool" ? (v === "1" ? "1" : "0") : v;
  }
  settingSaving.value = true;
  try {
    await systemApi.setSettings(values);
    showToast({ type: "success", message: "设置已保存" });
    await loadSettings();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    settingSaving.value = false;
  }
}

async function sendTestMail() {
  try {
    const r = await systemApi.testMail(testMailTo.value.trim() || undefined);
    showToast(r.dev ? r.message : { type: "success", message: r.message });
  } catch (e) {
    showToast(e instanceof Error ? e.message : "发送失败");
  }
}

/* 首页公开组织多选（chips 弹层） */
const showOrgPicker = ref(false);
const orgPickDraft = ref<string[]>([]);
const pickedOrgCount = computed(() => (settingForm.value.public_org_ids || "").split(",").filter(Boolean).length);
const pickedOrgNames = computed(() =>
  (settingForm.value.public_org_ids || "")
    .split(",")
    .filter(Boolean)
    .map((id) => exOrgs.value.find((o) => o.id === id)?.name ?? "?")
);
function openOrgPicker() {
  orgPickDraft.value = (settingForm.value.public_org_ids || "").split(",").filter(Boolean);
  if (!exOrgs.value.length) loadExportOrgs();
  showOrgPicker.value = true;
}
function toggleOrgPick(id: string) {
  orgPickDraft.value = orgPickDraft.value.includes(id) ? orgPickDraft.value.filter((x) => x !== id) : [...orgPickDraft.value, id];
}
function confirmOrgPick() {
  settingForm.value.public_org_ids = orgPickDraft.value.join(",");
  showOrgPicker.value = false;
}

onMounted(() => {
  if (!canAccess.value) {
    showToast("需要管理员权限");
    onBack();
    return;
  }
  // 超管：默认状态 tab；管理员：仅有用户管理 tab（敏感 tab 不渲染，见模板 v-if）
  if (isSuper.value) loadStatus();
  else loadUsers(true);
});
</script>

<template>
  <div>
    <van-nav-bar title="系统管理" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack" />
    <van-empty v-if="!canAccess" description="无权访问系统管理（需要管理员角色或「用户管理」权限）" image="search" />
    <template v-else>
    <van-tabs v-model:active="tab" sticky @change="onTabChange">
      <van-tab v-if="isSuper" title="状态">
        <template v-if="status">
          <div class="stat-block">
            <div class="sec-title">运行时</div>
            <div class="kv-grid">
              <div class="kv"><span>运行时长</span><b>{{ fmtUptime(status.runtime.uptimeSec) }}</b></div>
              <div class="kv"><span>Node</span><b>{{ status.runtime.nodeVersion }}</b></div>
              <div class="kv"><span>平台</span><b>{{ status.runtime.platform }}</b></div>
              <div class="kv"><span>CPU</span><b>{{ status.runtime.cpuCount }} 核</b></div>
              <div class="kv"><span>内存 RSS</span><b>{{ status.runtime.memory.rssMB }} MB</b></div>
              <div class="kv"><span>堆使用</span><b>{{ status.runtime.memory.heapUsedMB }} MB</b></div>
            </div>
            <div class="sec-title">请求 / 登录</div>
            <div class="kv-grid">
              <div class="kv"><span>总请求</span><b>{{ status.requests.total }}</b></div>
              <div class="kv"><span>成功</span><b class="ok">{{ status.requests.ok }}</b></div>
              <div class="kv"><span>4xx</span><b>{{ status.requests.clientError }}</b></div>
              <div class="kv"><span>5xx</span><b class="bad">{{ status.requests.serverError }}</b></div>
              <div class="kv"><span>登录成功</span><b class="ok">{{ status.logins.success }}</b></div>
              <div class="kv"><span>登录失败</span><b class="bad">{{ status.logins.failed }}</b></div>
            </div>
            <div class="sec-title">数据统计</div>
            <div class="kv-grid">
              <div class="kv"><span>用户</span><b>{{ status.stats.users }} / {{ status.stats.activeUsers }}</b></div>
              <div class="kv"><span>组织</span><b>{{ status.stats.orgs }} / {{ status.stats.activeOrgs }}</b></div>
              <div class="kv"><span>成员</span><b>{{ status.stats.orgMembers }}</b></div>
              <div class="kv"><span>流水</span><b>{{ status.stats.pointLogs }} / {{ status.stats.activePointLogs }}</b></div>
              <div class="kv"><span>日程</span><b>{{ status.stats.schedules }}</b></div>
              <div class="kv"><span>审计</span><b>{{ status.stats.auditLogs }}</b></div>
            </div>
          </div>
        </template>
        <van-loading v-else class="pg-pad" vertical>加载中…</van-loading>
      </van-tab>

      <van-tab v-if="isSuper" title="配置">
        <div class="sec-title with-btn">
          系统配置（敏感项）
          <van-button size="mini" plain round icon="plus" @click="openKv('config')">新增</van-button>
        </div>
        <div v-for="kv in configKv" :key="kv.key" class="kv-row" @click="openKv('config', kv.key, kv.value)">
          <span class="k">{{ kv.key }}</span>
          <span class="v">{{ kv.value.length > 24 ? kv.value.slice(0, 24) + "…" : kv.value }}</span>
        </div>
        <div class="sec-title with-btn">
          公共配置（站点展示）
          <van-button size="mini" plain round icon="plus" @click="openKv('cfg')">新增</van-button>
        </div>
        <div v-for="kv in cfgKv" :key="kv.key" class="kv-row" @click="openKv('cfg', kv.key, kv.value)">
          <span class="k">{{ kv.key }}</span>
          <span class="v">{{ kv.value.length > 24 ? kv.value.slice(0, 24) + "…" : kv.value }}</span>
        </div>
        <van-empty v-if="!configKv.length && !cfgKv.length" description="暂无配置项" :image-size="60" />
      </van-tab>

      <van-tab v-if="isSuper" title="全局公告">
        <div class="sec-title with-btn">
          系统公告（登录后可见）
          <van-button size="mini" plain round icon="plus" @click="openAlert()">新增</van-button>
        </div>
        <div v-for="a in alerts" :key="a.id" class="m-card alert-row" @click="openAlert(a)">
          <div class="alert-content">{{ a.content }}</div>
          <div class="alert-meta">
            <van-tag :type="a.active ? 'success' : 'default'">{{ a.active ? "启用中" : "已停用" }}</van-tag>
            <span>{{ new Date(a.createdAt).toLocaleDateString() }}</span>
            <van-button size="mini" plain round :type="a.active ? 'danger' : 'success'" @click.stop="toggleAlert(a)">{{ a.active ? "停用" : "启用" }}</van-button>
          </div>
        </div>
        <van-empty v-if="!alerts.length" description="暂无公告" :image-size="60" />
      </van-tab>

      <!-- 用户管理：管理员可见（后端强制：不能操作同级/更高级，不能改 prems/permissions） -->
      <van-tab title="用户管理">
        <van-search v-model="userQ" placeholder="搜索邮箱/姓名/手机号" @update:model-value="onUserSearch" />
        <van-dropdown-menu class="user-filter">
          <van-dropdown-item v-model="userFilter.prems" :options="USER_PREMS_OPTS" @change="onUserFilter" />
          <van-dropdown-item v-model="userFilter.active" :options="USER_ACTIVE_OPTS" @change="onUserFilter" />
        </van-dropdown-menu>
        <div class="ex-chips">
          <span class="ex-chip" @click="openUser()">＋ 新建用户</span>
        </div>
        <van-list v-model:loading="userLoading" :finished="userFinished" finished-text="没有更多了" @update:loading="(v: boolean) => v && loadUsers()">
          <van-swipe-cell v-for="u in users" :key="u.id">
            <div class="m-card user-row" @click="auth.canManageUser(u) && openUser(u)">
              <div class="info">
                <div class="name-line">
                  <span class="name">{{ u.name }}</span>
                  <van-tag plain :type="u.prems === 'superadmin' ? 'danger' : u.prems === 'admin' ? 'warning' : 'primary'">{{ PREMS_TEXT[u.prems] }}</van-tag>
                  <van-tag v-if="!u.active" type="default">停用</van-tag>
                  <van-tag v-if="PERM_COUNT(u)" plain type="success">{{ PERM_COUNT(u) }} 项权限</van-tag>
                </div>
                <div class="email">{{ u.email }}</div>
              </div>
            </div>
            <template #right>
              <template v-if="auth.canManageUser(u)">
                <van-button square type="primary" text="编辑" class="sq" @click="openUser(u)" />
                <van-button square type="danger" text="删除" class="sq" @click="removeUser(u)" />
              </template>
            </template>
          </van-swipe-cell>
          <van-empty v-if="userFinished && !users.length" description="无匹配用户" :image-size="60" />
        </van-list>
      </van-tab>

      <!-- 权限目录（只读） -->
      <van-tab v-if="isSuper" title="权限目录">
        <template v-if="permCatalog">
          <div class="stat-block">
            <div class="sec-title">系统级权限（User.permissions）</div>
            <div v-for="p in permCatalog.system" :key="p.key" class="perm-row">
              <div class="perm-key">{{ p.key }}</div>
              <div class="perm-desc"><b>{{ p.label }}</b> {{ p.desc }}</div>
            </div>
          </div>
          <div class="stat-block">
            <div class="sec-title">组织级权限（OrgUser.permissions）</div>
            <div v-for="p in permCatalog.org" :key="p.key" class="perm-row">
              <div class="perm-key">{{ p.key }}</div>
              <div class="perm-desc"><b>{{ p.label }}</b> {{ p.desc }}</div>
            </div>
            <div class="perm-hint">owner / superadmin 天然拥有全部组织级权限，无需单独授权。</div>
          </div>
          <div class="stat-block">
            <div class="sec-title">授权预设模板（组织）</div>
            <div v-for="t in permCatalog.templates.org" :key="t.key" class="perm-row">
              <div class="perm-key">{{ t.name }}</div>
              <div class="perm-desc">{{ t.description }}</div>
              <div class="perm-tags"><van-tag v-for="k in t.permissions" :key="k" plain size="medium" class="ptag">{{ k }}</van-tag></div>
            </div>
          </div>
        </template>
        <van-empty v-else description="上拉加载权限目录" :image-size="60" />
      </van-tab>

      <!-- 数据导出 -->
      <van-tab v-if="isSuper" title="导出">
        <div class="stat-block">
          <div class="sec-title">导出范围</div>
          <div class="ex-chips">
            <span v-for="s in EX_SCOPES" :key="s.value" class="ex-chip" :class="{ on: exScope === s.value }" @click="exScope = s.value">{{ s.label }}</span>
          </div>
          <div v-if="exOrgNeeded" class="ex-org">
            <div class="ex-label">选择组织</div>
            <div class="ex-chips">
              <span v-for="o in exOrgs" :key="o.id" class="ex-chip" :class="{ on: exOrgId === o.id }" @click="exOrgId = o.id">{{ o.name }}</span>
              <span v-if="!exOrgs.length" class="ex-hint">组织列表加载中…</span>
            </div>
          </div>
          <div class="ex-org">
            <div class="ex-label">时间范围（作用于流水/附件/日程/日程事件）</div>
            <RangeChips :start="exStart" :end="exEnd" :keys="['all', 'today', 'yesterday', '7d', '30d', 'lastWeek', 'lastMonth', 'year', 'custom']" @change="onExRange" />
          </div>
          <div class="ex-org">
            <div class="ex-label">文件格式</div>
            <div class="ex-chips">
              <span v-for="f in EX_FORMATS" :key="f.value" class="ex-chip" :class="{ on: exFormat === f.value }" @click="exFormat = f.value">{{ f.label }}</span>
            </div>
            <div v-if="exFormat === 'csv'" class="ex-chips" style="margin-top: 8px">
              <span v-for="d in exDatasetOptions" :key="d.value" class="ex-chip" :class="{ on: exDataset === d.value }" @click="exDataset = d.value">{{ d.label }}</span>
            </div>
            <div v-if="exFormat === 'csv'" class="ex-hint">CSV 为单表格式，请在上方选择数据集；XLSX/JSON 支持全量</div>
          </div>
          <div v-if="exScope === 'org'" class="ex-org ex-arch">
            <span>包含存档数据</span>
            <van-switch v-model="exIncludeArchived" size="20px" />
          </div>
          <van-button block round type="primary" icon="down" style="margin-top: 12px" @click="doExport">导出文件</van-button>
          <div class="ex-hint" style="margin-top: 8px">导出行为会记录审计日志；系统用户导出不含密码。</div>
        </div>
      </van-tab>
      <van-tab v-if="isSuper" title="设置">
        <div class="set-tip">设置优先存数据库，未设置时回退 .env 环境变量；密码留空 = 不修改</div>
        <template v-for="g in ['site', 'mail', 'security', 'notify', 'report', 'monitor']" :key="g">
          <div class="sec-title">{{ GROUP_LABELS[g] }}</div>
          <div class="set-group">
            <template v-for="it in settingItems.filter((x) => x.group === g)" :key="it.key">
              <!-- 只读 -->
              <van-cell v-if="it.type === 'info'" :title="it.label" :label="it.value + '；' + it.description" />
              <!-- 开关 -->
              <van-cell v-else-if="it.type === 'bool'" center :title="it.label">
                <template #label>{{ it.description }}</template>
                <template #value>
                  <van-switch :model-value="(settingForm[it.key] ?? it.value) === '1'" size="20px" @update:model-value="(v: unknown) => (settingForm[it.key] = v ? '1' : '0')" />
                </template>
              </van-cell>
              <!-- 枚举选择（带 options 的 string） -->
              <van-cell v-else-if="it.type === 'string' && it.options" :title="it.label">
                <template #label>
                  {{ it.description }}
                  <div class="pf-chips">
                    <span v-for="o in it.options" :key="o" class="chip" :class="{ on: settingForm[it.key] === o }" @click="settingForm[it.key] = o">{{ o }}</span>
                  </div>
                </template>
              </van-cell>
              <!-- 时区选择（IANA 时区列表搜索选择） -->
              <van-cell v-else-if="it.type === 'timezone'" is-link center :title="it.label" @click="openTz(it.key)">
                <template #label>{{ it.description }}</template>
                <template #value>
                  <span class="tz-value">{{ tzDisplay(settingForm[it.key]) }}</span>
                </template>
              </van-cell>
              <!-- 密码 -->
              <van-field
                v-else-if="it.type === 'password'"
                v-model="settingForm[it.key]"
                type="password"
                :label="it.label"
                :placeholder="it.hasValue ? '已配置，留空不修改' : '未配置'"
              />
              <!-- 首页公开组织多选 -->
              <van-cell v-else-if="it.type === 'orglist'" is-link center :title="it.label" @click="openOrgPicker">
                <template #label>{{ it.description }}</template>
                <template #value>
                  <span v-if="pickedOrgCount" class="org-picked">{{ pickedOrgNames.join("、") }}</span>
                  <span v-else class="org-none">未选择</span>
                </template>
              </van-cell>
              <!-- 文本/数字 -->
              <van-field
                v-else
                v-model="settingForm[it.key]"
                :label="it.label"
                :placeholder="it.source === 'env' ? `环境变量：${it.value}` : it.description"
                clearable
              />
            </template>
            <van-field v-if="g === 'mail'" v-model="testMailTo" label="测试邮件" placeholder="收件邮箱（留空发给自己）" clearable>
              <template #button>
                <van-button size="small" plain round @click="sendTestMail">发送</van-button>
              </template>
            </van-field>
          </div>
        </template>
        <div class="pg-pad" style="padding-bottom: 76px">
          <van-button type="primary" round block :loading="settingSaving" @click="saveSettings">保存设置</van-button>
        </div>
      </van-tab>
      <van-tab v-if="isSuper" title="邮件队列">
        <template v-if="qStats">
          <div class="sec-title">队列概览</div>
          <div class="kv-grid">
            <div class="kv"><span>待投递</span><b>{{ qStats.pending }}</b></div>
            <div class="kv"><span>发送中</span><b>{{ qStats.sending }}</b></div>
            <div class="kv"><span>已发送</span><b class="ok">{{ qStats.sent }}</b></div>
            <div class="kv"><span>失败</span><b class="warn">{{ qStats.failed }}</b></div>
            <div class="kv"><span>死信</span><b class="bad">{{ qStats.dead }}</b></div>
          </div>
          <div class="mq-actions">
            <van-button size="small" round type="primary" plain icon="play" @click="queueAction('dispatch')">手动投递</van-button>
            <van-button size="small" round plain icon="delete-o" @click="queueAction('clearSent')">清已发送</van-button>
            <van-button size="small" round type="danger" plain icon="delete-o" @click="queueAction('clearDead')">清死信</van-button>
          </div>
        </template>
        <div class="ex-chips" style="padding: 8px 16px 0">
          <span class="ex-chip" :class="{ on: qStatus === '' }" @click="setQStatus('')">全部</span>
          <span v-for="(label, s) in MAIL_STATUS" :key="s" class="ex-chip" :class="{ on: qStatus === s }" @click="setQStatus(s)">{{ label }}</span>
        </div>
        <van-swipe-cell v-for="j in qList" :key="j.id">
          <div class="mq-item">
            <div class="mq-top">
              <span class="mq-subject">{{ j.subject }}</span>
              <van-tag :type="MAIL_STATUS_COLOR[j.status] ?? 'default'">{{ MAIL_STATUS[j.status] ?? j.status }}</van-tag>
            </div>
            <div class="mq-meta">{{ MAIL_KIND[j.kind] ?? j.kind }} · {{ j.to }} · {{ fmtDateTime(j.sentAt ?? j.createdAt) }}</div>
            <div v-if="j.lastError" class="mq-err">{{ j.lastError }}</div>
            <div v-else-if="j.status === 'pending'" class="mq-meta">下次尝试：{{ fmtDateTime(j.nextAttemptAt) }} · 第 {{ j.attempts + 1 }}/{{ j.maxAttempts }} 次</div>
          </div>
          <template #right>
            <van-button v-if="j.status === 'failed' || j.status === 'dead'" square type="primary" text="重试" class="sq-btn" @click="jobAction('retry', j)" />
            <van-button square type="danger" text="删除" class="sq-btn" @click="jobAction('delete', j)" />
          </template>
        </van-swipe-cell>
        <van-empty v-if="!qList.length && !qLoading" description="队列为空" :image-size="70" />
        <div v-if="qList.length < qTotal" class="pg-pad">
          <van-button block round plain :loading="qLoading" @click="qMore">加载更多（{{ qList.length }}/{{ qTotal }}）</van-button>
        </div>
      </van-tab>

      <van-tab v-if="isSuper" title="邮件投递">
        <div class="mq-actions">
          <van-button size="small" round type="primary" plain icon="plus" @click="openMt()">新增目标</van-button>
          <van-button size="small" round plain icon="guide-o" :loading="mtLoading" @click="testMt">发送测试邮件</van-button>
        </div>
        <van-swipe-cell v-for="t in mtList" :key="t.id">
          <div class="mq-item">
            <div class="mq-top">
              <span class="mq-subject">{{ t.label || t.email }}</span>
              <van-tag :type="t.active ? 'primary' : 'default'">{{ t.active ? '启用' : '停用' }}</van-tag>
            </div>
            <div class="mq-meta">{{ t.email }} · {{ mtCatText(t.categories) }} · {{ MT_MODE[t.reportMode] ?? t.reportMode }}</div>
            <div class="mq-actions" style="padding: 6px 0 0">
              <van-button size="mini" round plain @click="openMt(t)">编辑</van-button>
              <van-button size="mini" round plain :type="t.active ? 'warning' : 'primary'" @click="toggleMt(t)">{{ t.active ? '停用' : '启用' }}</van-button>
              <van-button size="mini" round plain type="danger" @click="removeMt(t)">删除</van-button>
            </div>
          </div>
        </van-swipe-cell>
        <van-empty v-if="!mtList.length && !mtLoading" description="暂无投递目标" :image-size="70" />
      </van-tab>

      <van-tab v-if="isSuper" title="系统任务">
        <!-- 调度器健康（看门狗心跳）：停摆时定时任务不会触发 -->
        <div v-if="stScheduler" class="mq-item" style="margin: 10px 16px 0">
          <div class="mq-top">
            <span class="mq-subject">调度器{{ stScheduler.stale ? '可能停摆' : '运行中' }}</span>
            <van-tag :type="stScheduler.stale ? 'danger' : 'success'">{{ stScheduler.stale ? '异常' : '正常' }}</van-tag>
          </div>
          <div class="mq-meta">
            {{ stScheduler.stale
              ? `超过 ${Math.round(stScheduler.staleMs / 60000)} 分钟无心跳，任务不会触发，请检查服务进程是否存活`
              : `每 30s 巡检 · 最后心跳：${fmtDateTime(stScheduler.beatAt!)}` }}
          </div>
          <div v-if="stScheduler.load" class="mq-meta">
            {{ loadText(stScheduler.load) }}
          </div>
        </div>
        <div class="ex-chips" style="padding: 8px 16px 0">
          <span class="ex-chip" :class="{ on: !stArchived }" @click="stArchived = false; loadSysTasks()">进行中</span>
          <span class="ex-chip" :class="{ on: stArchived }" @click="stArchived = true; loadSysTasks()">已归档</span>
          <span class="ex-chip" @click="openSt()">＋ 新建备份任务</span>
        </div>
        <div v-for="t in stList" :key="t.id" class="mq-item">
          <div class="mq-top">
            <span class="mq-subject">{{ t.name }}</span>
            <van-tag :type="t.active ? 'primary' : 'default'">{{ t.active ? '启用' : '已归档' }}</van-tag>
          </div>
          <div class="mq-meta">{{ stTriggerText(t) }} · {{ stActionText(t) }} · 收件：{{ ST_TARGET[t.backupTargetScope ?? 'system'] }}</div>
          <div v-if="t.nextRunAt" class="mq-meta">下次执行：{{ fmtDateTime(t.nextRunAt) }}</div>
          <div class="mq-actions" style="padding: 6px 0 0">
            <van-button size="mini" round plain @click="openRuns(t)">执行记录{{ t._count?.runs ? `（${t._count.runs}）` : '' }}</van-button>
            <van-button size="mini" round plain type="primary" :loading="stRunningId === t.id" @click="runSt(t)">立即执行</van-button>
            <van-button size="mini" round plain @click="openSt(t)">编辑</van-button>
            <van-button size="mini" round plain :type="t.active ? 'warning' : 'primary'" @click="archiveSt(t)">{{ t.active ? '归档' : '恢复' }}</van-button>
          </div>
        </div>
        <van-empty v-if="!stList.length && !stLoading" :description="stArchived ? '暂无归档任务' : '暂无系统任务'" :image-size="70" />
        <div v-if="stList.length < stTotal" class="pg-pad">
          <van-button block round plain :loading="stLoading" @click="stMore">加载更多（{{ stList.length }}/{{ stTotal }}）</van-button>
        </div>
      </van-tab>
      <van-tab v-if="isSuper" title="系统告警">
        <div class="sa-tip">看门狗与定时任务产生的系统级异常：负载超标、任务连续失败、每日对账偏差等（同时会邮件通知订阅者）</div>
        <van-pull-refresh v-model="saRefreshing" @refresh="() => withRefresh(saRefreshing, () => loadSysAlerts(true))">
          <van-list v-model:loading="saLoading" :finished="saFinished" finished-text="没有更多了" @update:loading="(v: boolean) => v && loadSysAlerts()">
            <van-empty v-if="!sysAlerts.length && saFinished" description="暂无系统告警，一切正常" image="search" />
            <div v-for="a in sysAlerts" :key="a.id" class="m-card sa-card" @click="saExpanded = saExpanded === a.id ? '' : a.id">
              <div class="sa-head">
                <van-tag :type="saTag(a).color" plain>{{ saTag(a).text }}</van-tag>
                <span class="sa-title">{{ a.targetLabel || a.targetType }}</span>
                <span class="sa-time">{{ fmtDateTime(a.createdAt) }}</span>
              </div>
              <div class="sa-brief">{{ saBrief(a) || a.targetType }}</div>
              <pre v-if="saExpanded === a.id" class="sa-detail">{{ saDetailText(a) }}</pre>
            </div>
          </van-list>
        </van-pull-refresh>
      </van-tab>
    </van-tabs>

    <!-- 时区选择弹层 -->
    <van-popup :show="showTz" position="bottom" round :style="{ height: '70vh' }" @update:show="(v: boolean) => !v && (showTz = false)">
      <div class="tz-head">
        <span class="popup-title">选择时区</span>
        <van-icon name="cross" size="20" @click="showTz = false" />
      </div>
      <van-search v-model="tzSearch" placeholder="搜索时区（如 Shanghai / Tokyo）" />
      <div class="tz-list">
        <div class="tz-cell" :class="{ on: !settingForm[tzKey] }" @click="pickTz('')">
          <span>跟随服务器系统时区</span>
          <span class="tz-sub">{{ browserTz ? `本机：${browserTz}` : "" }}</span>
        </div>
        <div v-for="z in tzList" :key="z" class="tz-cell" :class="{ on: settingForm[tzKey] === z }" @click="pickTz(z)">
          <span>{{ z }}</span>
          <van-icon v-if="settingForm[tzKey] === z" name="success" color="#1989fa" />
        </div>
        <van-empty v-if="!tzList.length" description="没有匹配的时区" image-size="60" />
      </div>
    </van-popup>

    <!-- 首页公开组织选择弹层 -->
    <van-popup :show="showOrgPicker" position="bottom" round :style="{ height: '60vh' }" @update:show="(v: boolean) => !v && (showOrgPicker = false)">
      <div class="popup-title">选择首页公开组织（可多选）</div>
      <div class="org-pick-body">
        <div class="pf-chips">
          <span v-for="o in exOrgs" :key="o.id" class="chip" :class="{ on: orgPickDraft.includes(o.id) }" @click="toggleOrgPick(o.id)">{{ o.name }}</span>
        </div>
        <van-empty v-if="!exOrgs.length" description="暂无组织" />
      </div>
      <div class="filter-actions">
        <van-button round block plain @click="orgPickDraft = []">清空</van-button>
        <van-button round block type="primary" @click="confirmOrgPick">确定</van-button>
      </div>
    </van-popup>

    <!-- KV 弹层 -->

    <van-floating-bubble v-if="isSuper && tab === 2" axis="y" icon="plus" @click="openAlert()" />

    <!-- KV 编辑 -->
    <van-popup :show="!!editingKv" position="bottom" round @update:show="(v: boolean) => !v && (editingKv = null)">
      <div class="popup-title">{{ editingKv?.isNew ? "新增配置" : "编辑配置" }}（{{ editingKv?.list === "config" ? "系统" : "公共" }}）</div>
      <van-cell-group inset>
        <van-field v-model="editingKv!.key" label="键" :disabled="!editingKv?.isNew" placeholder="配置键" />
        <van-field v-model="editingKv!.value" label="值" type="textarea" rows="3" autosize placeholder="配置值" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="editingKv = null">取消</van-button>
        <van-button block round type="primary" @click="saveKv">保存</van-button>
      </div>
    </van-popup>

    <!-- 公告编辑 -->
    <van-popup v-model:show="showAlert" position="bottom" round>
      <div class="popup-title">{{ alertForm.id ? "编辑公告" : "发布公告" }}</div>
      <van-cell-group inset>
        <van-field v-model="alertForm.content" type="textarea" rows="4" autosize maxlength="500" show-word-limit placeholder="公告内容" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showAlert = false">取消</van-button>
        <van-button block round type="primary" @click="saveAlert">保存</van-button>
      </div>
    </van-popup>

    <!-- 用户编辑 -->
    <van-popup v-model:show="showUser" position="bottom" round :style="{ height: '85vh' }">
      <div class="popup-title">{{ userForm.id ? "编辑用户" : "创建用户" }}</div>
      <div class="form-scroll">
        <van-cell-group inset>
          <van-field v-if="!userForm.id" v-model="userForm.email" label="邮箱" placeholder="登录邮箱" />
          <van-field v-else v-model="userForm.email" label="邮箱" placeholder="登录邮箱（改动保存后生效）" clearable />
          <van-field v-model="userForm.name" label="姓名" maxlength="20" />
          <van-field v-model="userForm.password" label="密码" type="password" :placeholder="userForm.id ? '留空不修改' : '初始密码'" />
          <van-field v-model="userForm.phone" label="手机号" type="tel" maxlength="20" placeholder="选填" />
          <van-field v-model="userForm.description" label="描述" maxlength="50" placeholder="选填" />
          <van-field label="角色">
            <template #input>
              <van-radio-group v-model="userForm.prems" direction="horizontal" :disabled="!isSuper">
                <van-radio name="user">用户</van-radio>
                <van-radio v-if="isSuper" name="admin">管理员</van-radio>
              </van-radio-group>
            </template>
            <template #label><span v-if="!isSuper">角色由超级管理员分配</span></template>
          </van-field>
          <van-cell v-if="userForm.id" title="启用">
            <template #right-icon>
              <van-switch v-model="userForm.active" size="22" />
            </template>
          </van-cell>
        </van-cell-group>
        <van-cell
          v-if="userForm.id && isSuper"
          title="系统级权限"
          :label="userForm.permissions.length ? `已选 ${userForm.permissions.length} 项` : '未配置'"
          is-link
          @click="openPermEditor"
        />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showUser = false">取消</van-button>
        <van-button block round type="primary" :loading="userSaving" @click="saveUser">保存</van-button>
      </div>
    </van-popup>

    <!-- 用户权限编辑 -->
    <van-popup :show="showPerm" position="bottom" round :style="{ height: '88vh' }" @update:show="(v: boolean) => !v && (showPerm = false)">
      <div class="popup-title">系统权限 · {{ userForm.name }}</div>
      <div class="form-scroll">
        <van-loading v-if="!permCatalog" class="pg-pad" vertical>加载目录中…</van-loading>
        <PermEditor v-else v-model="userForm.permissions" :catalog="permCatalog.system" :templates="permTemplates" />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showPerm = false">取消</van-button>
        <van-button block round type="primary" :loading="permSaving" @click="savePerms">保存权限</van-button>
      </div>
    </van-popup>
    <!-- 投递目标编辑 -->
    <van-popup :show="showMt" position="bottom" round :style="{ height: '70vh' }" @update:show="(v: boolean) => !v && (showMt = false)">
      <div class="popup-title">{{ mtEditingId ? '编辑投递目标' : '新增投递目标' }}</div>
      <div class="form-scroll">
        <van-cell-group inset>
          <van-field v-model="mtForm.email" label="邮箱" type="email" placeholder="接收通知的邮箱地址" />
          <van-field v-model="mtForm.label" label="名称" maxlength="50" placeholder="选填，如：运维值班" />
          <van-cell title="备份邮件">
            <template #right-icon><van-switch v-model="mtForm.catBackup" size="22" /></template>
          </van-cell>
          <van-cell title="变动报告">
            <template #right-icon><van-switch v-model="mtForm.catReport" size="22" /></template>
          </van-cell>
          <van-cell title="异常告警">
            <template #right-icon><van-switch v-model="mtForm.catAlert" size="22" /></template>
          </van-cell>
          <van-field label="报告模式">
            <template #input>
              <van-radio-group v-model="mtForm.reportMode" direction="horizontal">
                <van-radio name="realtime">实时</van-radio>
                <van-radio name="digest">摘要</van-radio>
                <van-radio name="off">关闭</van-radio>
              </van-radio-group>
            </template>
          </van-field>
          <van-cell title="启用">
            <template #right-icon><van-switch v-model="mtForm.active" size="22" /></template>
          </van-cell>
        </van-cell-group>
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showMt = false">取消</van-button>
        <van-button block round type="primary" :loading="mtSaving" @click="saveMt">保存</van-button>
      </div>
    </van-popup>

    <!-- 系统任务编辑 -->
    <van-popup :show="showSt" position="bottom" round :style="{ height: '85vh' }" @update:show="(v: boolean) => !v && (showSt = false)">
      <div class="popup-title">{{ stEditingId ? '编辑任务' : '新建备份任务' }}</div>
      <div class="form-scroll">
        <van-cell-group inset>
          <van-field v-model="stForm.name" label="任务名称" maxlength="50" placeholder="如：每日积分流水备份" />
          <van-field label="触发">
            <template #input>
              <van-radio-group v-model="stForm.triggerType" direction="horizontal">
                <van-radio name="once">单次</van-radio>
                <van-radio name="daily">每天</van-radio>
                <van-radio name="weekly">每周</van-radio>
                <van-radio name="monthly">每月</van-radio>
                <van-radio name="yearly">每年</van-radio>
              </van-radio-group>
            </template>
          </van-field>
          <van-field v-if="stForm.triggerType === 'once'" v-model="stForm.onceAt" label="触发时间" type="datetime-local" />
          <van-field v-else v-model="stForm.runTime" label="执行时间" type="time" />
          <van-field v-if="stForm.triggerType === 'weekly'" label="星期">
            <template #input>
              <div class="pf-chips">
                <span v-for="(w, i) in ST_WEEK" :key="i" class="chip" :class="{ on: stForm.weekday === i }" @click="stForm.weekday = i">{{ w }}</span>
              </div>
            </template>
          </van-field>
          <van-field v-if="stForm.triggerType === 'monthly' || stForm.triggerType === 'yearly'" v-model.number="stForm.dayOfMonth" label="日号" type="digit" placeholder="1-31" />
          <van-field v-if="stForm.triggerType === 'yearly'" v-model.number="stForm.month" label="月份" type="digit" placeholder="1-12" />
          <van-field label="备份范围">
            <template #input>
              <div class="pf-chips">
                <span v-for="(label, s) in ST_SCOPE" :key="s" class="chip" :class="{ on: stForm.backupScope === s }" @click="stForm.backupScope = s">{{ label }}</span>
              </div>
            </template>
          </van-field>
          <van-field v-if="stForm.backupScope === 'org'" label="目标组织" is-link :model-value="exOrgs.find((o) => o.id === stForm.backupOrgId)?.name ?? '请选择'" @click="showStOrgPicker = true" />
          <van-field label="格式">
            <template #input>
              <van-radio-group v-model="stForm.backupFormat" direction="horizontal">
                <van-radio name="xlsx">XLSX</van-radio>
                <van-radio name="json">JSON</van-radio>
                <van-radio name="csv">CSV</van-radio>
              </van-radio-group>
            </template>
          </van-field>
          <van-field v-if="stForm.backupFormat === 'csv'" label="数据集" is-link :model-value="stForm.backupDataset" @click="showDatasetPicker = true" />
          <van-field label="收件">
            <template #input>
              <van-radio-group v-model="stForm.backupTargetScope" direction="horizontal">
                <van-radio name="system">系统</van-radio>
                <van-radio name="org">组织</van-radio>
                <van-radio name="both">都发</van-radio>
              </van-radio-group>
            </template>
          </van-field>
        </van-cell-group>
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showSt = false">取消</van-button>
        <van-button block round type="primary" :loading="stSaving" @click="saveSt">保存</van-button>
      </div>
    </van-popup>

    <!-- 系统任务归档原因 -->
    <ArchiveReasonDialog
      v-model:show="showStArch"
      title="归档系统任务"
      :message="stArchTarget ? `归档「${stArchTarget.name}」后将停止自动执行，可随时恢复` : ''"
      @confirm="confirmStArchive"
    />

    <!-- 备份组织选择 -->
    <van-popup :show="showStOrgPicker" position="bottom" round :style="{ height: '60vh' }" @update:show="(v: boolean) => !v && (showStOrgPicker = false)">
      <div class="popup-title">选择备份目标组织</div>
      <div class="org-pick-body">
        <div class="pf-chips">
          <span v-for="o in exOrgs" :key="o.id" class="chip" :class="{ on: stForm.backupOrgId === o.id }" @click="stForm.backupOrgId = o.id; showStOrgPicker = false">{{ o.name }}</span>
        </div>
        <van-empty v-if="!exOrgs.length" description="暂无组织" />
      </div>
    </van-popup>

    <!-- CSV 数据集选择 -->
    <van-popup :show="showDatasetPicker" position="bottom" round :style="{ height: '60vh' }" @update:show="(v: boolean) => !v && (showDatasetPicker = false)">
      <div class="popup-title">选择 CSV 数据集</div>
      <div class="org-pick-body">
        <div class="pf-chips">
          <span v-for="o in stDatasetOptions" :key="o.value" class="chip" :class="{ on: stForm.backupDataset === o.value }" @click="stForm.backupDataset = o.value; showDatasetPicker = false">{{ o.label }}</span>
        </div>
      </div>
    </van-popup>

    <!-- 执行记录 -->
    <van-popup :show="showRuns" position="bottom" round :style="{ height: '70vh' }" @update:show="(v: boolean) => !v && (showRuns = false)">
      <div class="popup-title">执行记录 · {{ runsTask?.name }}</div>
      <div class="form-scroll">
        <van-loading v-if="runsLoading" class="pg-pad" vertical>加载中…</van-loading>
        <template v-else>
          <div v-for="r in runs" :key="r.id" class="run-item">
            <div class="mq-top">
              <span class="run-time">{{ fmtDateTime(r.executedAt) }}（{{ r.result === 'success' ? '成功' : '失败' }}）</span>
              <van-tag :type="r.result === 'success' ? 'success' : 'danger'">{{ r.detail?.trigger === 'system-run' ? '手动' : '定时' }}</van-tag>
            </div>
            <div class="mq-meta" :class="{ 'mq-err': r.result === 'error' }">{{ runDetailText(r) }}</div>
          </div>
          <van-empty v-if="!runs.length" description="暂无执行记录" :image-size="70" />
        </template>
      </div>
    </van-popup>
    </template>
  </div>
</template>

<style scoped>
.sec-title { font-size: 14px; font-weight: 600; color: #323233; padding: 14px 16px 8px; }
.sec-title.with-btn { display: flex; justify-content: space-between; align-items: center; }
/* 数据导出 */
.ex-chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 16px; }
.ex-chip { padding: 6px 12px; border-radius: 999px; background: #f2f3f5; color: #323233; font-size: 13px; cursor: pointer; }
.ex-chip.on { background: #1989fa; color: #fff; }
/* 用户管理筛选条：收紧高度，与搜索框连为一体 */
.user-filter { --van-dropdown-menu-height: 40px; box-shadow: none; border-bottom: 1px solid #f0f0f0; }
.ex-org { margin-top: 10px; }
.ex-label { font-size: 12px; color: #969799; padding: 0 16px 4px; }
.ex-hint { font-size: 12px; color: #969799; padding: 4px 16px 0; }
.set-tip { font-size: 12px; color: #969799; padding: 4px 16px 0; }
.set-group { background: #fff; border-radius: 8px; margin: 0 12px 4px; overflow: hidden; }
.org-picked { font-size: 12px; color: #1989fa; max-width: 180px; display: inline-block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.org-none { font-size: 12px; color: #c8c9cc; }
.org-pick-body { padding: 4px 16px 8px; overflow-y: auto; max-height: calc(60vh - 130px); }
.ex-arch { display: flex; align-items: center; justify-content: space-between; padding: 8px 16px; }
.kv-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; padding: 0 12px; }
.kv { background: #fff; border-radius: 10px; padding: 10px 6px; text-align: center; }
.kv span { display: block; font-size: 11px; color: #969799; }
.kv b { font-size: 14px; color: #323233; }
.kv b.ok { color: #07c160; }
.kv b.bad { color: #ee0a24; }
.kv b.warn { color: #ff976a; }
.mq-actions { display: flex; gap: 8px; flex-wrap: wrap; padding: 8px 16px; }
.mq-item { padding: 12px 16px; background: #fff; border-bottom: 1px solid #f2f3f5; }
.mq-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.mq-subject { font-size: 14px; color: #323233; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mq-meta { font-size: 12px; color: #969799; margin-top: 4px; word-break: break-all; }
.mq-err { font-size: 12px; color: #ee0a24; margin-top: 4px; word-break: break-all; }
.sq-btn { height: 100%; }
.kv-row { display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; background: #fff; border-bottom: 1px solid #f7f8fa; }
.kv-row .k { font-size: 13px; color: #323233; font-family: monospace; }
.kv-row .v { font-size: 12px; color: #969799; max-width: 55%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.alert-row { display: flex; flex-direction: column; gap: 6px; }
.tz-value { font-size: 13px; color: #1989fa; max-width: 46vw; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: inline-block; }
.tz-head { display: flex; justify-content: space-between; align-items: center; padding: 16px 16px 4px; }
.tz-list { overflow-y: auto; height: calc(70vh - 110px); padding-bottom: 20px; }
.tz-cell { display: flex; justify-content: space-between; align-items: center; padding: 11px 18px; font-size: 14px; color: #323233; }
.tz-cell:active { background: #f2f3f5; }
.tz-cell.on { color: #1989fa; font-weight: 600; }
.tz-sub { font-size: 11px; color: #c8c9cc; }
.sa-tip { font-size: 12px; color: #969799; padding: 10px 16px 0; }
.sa-card { display: flex; flex-direction: column; gap: 6px; }
.sa-head { display: flex; align-items: center; gap: 8px; }
.sa-title { flex: 1; font-size: 14px; font-weight: 500; color: #323233; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sa-time { font-size: 11px; color: #c8c9cc; flex-shrink: 0; }
.sa-brief { font-size: 12px; color: #969799; word-break: break-all; }
.sa-detail { margin: 0; padding: 10px; background: #f7f8fa; border-radius: 8px; font-size: 11px; color: #646566; max-height: 40vh; overflow: auto; white-space: pre-wrap; word-break: break-all; }
.alert-content { font-size: 14px; color: #323233; white-space: pre-wrap; }
.alert-meta { display: flex; align-items: center; gap: 10px; font-size: 12px; color: #969799; }
.alert-meta .van-button { margin-left: auto; }
.user-row { display: flex; align-items: center; }
.info { flex: 1; min-width: 0; }
.name-line { display: flex; align-items: center; gap: 6px; }
.name { font-size: 15px; font-weight: 500; color: #323233; }
.email { font-size: 12px; color: #969799; margin-top: 2px; }
.sq { height: 100%; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + max(var(--app-kb), var(--safe-bottom))); }
.form-scroll { overflow-y: auto; max-height: calc(85vh - 130px); padding-bottom: 10px; }
.perm-row { background: #fff; border-radius: 10px; padding: 10px 12px; margin: 0 12px 8px; }
.perm-key { font-family: monospace; font-size: 12px; color: #1989fa; margin-bottom: 4px; }
.perm-desc { font-size: 12px; color: #646566; }
.perm-desc b { color: #323233; margin-right: 6px; }
.perm-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
.ptag { font-size: 10px; }
.perm-hint { font-size: 11px; color: #969799; padding: 2px 12px 12px; }
.run-item { padding: 12px 16px; background: #fff; border-bottom: 1px solid #f2f3f5; }
.run-time { font-size: 13px; color: #323233; }
.show-org { font-size: 13px; color: #323233; }
</style>
