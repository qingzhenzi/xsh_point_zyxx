<script setup lang="ts">
/** 超管聚合页：系统状态 / 系统配置 / 公共配置 / 全局公告 / 用户管理（含权限编辑，对齐桌面 SystemView + UsersView + AlertsView + SystemPermissionsView） */
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { systemApi, alertApi, userApi, orgApi, type SystemStatus, type Alert, type User, type PermissionCatalog, type PermDef, type PermTemplate, type MailQueueResp } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { fmtDateTime } from "@app/utils/datetime";
import PermEditor from "@app/components/PermEditor.vue";
import RangeChips from "@app/components/RangeChips.vue";

const router = useRouter();
const auth = useAuthStore();
const isSuper = computed(() => auth.user?.prems === "superadmin");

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

const userParams = () => ({ page: userPage.value, pageSize: 20, q: userQ.value || undefined });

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
        phone: f.phone.trim() || null,
        description: f.description.trim() || null,
        prems: f.prems,
        active: f.active,
        permissions: [...f.permissions],
        ...(f.password && { password: f.password }),
      });
    } else {
      await userApi.create({
        email: f.email.trim(),
        name: f.name.trim(),
        password: f.password,
        phone: f.phone.trim() || undefined,
        description: f.description.trim() || undefined,
        prems: f.prems,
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
const MAIL_KIND: Record<string, string> = { point: "积分", schedule: "日程", review: "审核", notice: "公告", test: "测试", generic: "通用" };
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
}

/* ---------- 系统设置（表单化） ---------- */
interface SettingItem {
  key: string;
  label: string;
  type: "string" | "password" | "number" | "bool" | "info";
  description: string;
  group: "mail" | "site" | "security" | "notify";
  value: string;
  hasValue: boolean;
  source: "db" | "env" | "unset";
}
const settingItems = ref<SettingItem[]>([]);
const settingForm = ref<Record<string, string>>({});
const settingSaving = ref(false);
const testMailTo = ref("");
const GROUP_LABELS: Record<string, string> = { site: "站点 / 存储", mail: "邮件 SMTP", security: "安全", notify: "邮件通知" };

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
  if (!isSuper.value) {
    showToast("需要超级管理员权限");
    router.back();
    return;
  }
  loadStatus();
});
</script>

<template>
  <div>
    <van-nav-bar title="系统管理" left-arrow fixed placeholder @click-left="router.back()" />
    <van-tabs v-model:active="tab" sticky @change="onTabChange">
      <van-tab title="状态">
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

      <van-tab title="配置">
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

      <van-tab title="全局公告">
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

      <van-tab title="用户管理">
        <van-search v-model="userQ" placeholder="搜索邮箱/姓名" @update:model-value="onUserSearch" />
        <van-list v-model:loading="userLoading" :finished="userFinished" finished-text="没有更多了" @update:loading="(v: boolean) => v && loadUsers()">
          <van-swipe-cell v-for="u in users" :key="u.id">
            <div class="m-card user-row" @click="openUser(u)">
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
              <van-button square type="primary" text="编辑" class="sq" @click="openUser(u)" />
              <van-button square type="danger" text="删除" class="sq" @click="removeUser(u)" />
            </template>
          </van-swipe-cell>
          <van-empty v-if="userFinished && !users.length" description="无匹配用户" :image-size="60" />
        </van-list>
      </van-tab>

      <!-- 权限目录（只读） -->
      <van-tab title="权限目录">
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
      <van-tab title="导出">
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
      <van-tab title="设置">
        <div class="set-tip">设置优先存数据库，未设置时回退 .env 环境变量；密码留空 = 不修改</div>
        <template v-for="g in ['site', 'mail', 'security']" :key="g">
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
      <van-tab title="邮件队列">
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
    </van-tabs>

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

    <van-floating-bubble v-if="tab === 2" axis="y" icon="plus" @click="openAlert()" />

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
          <van-field v-else :model-value="userForm.email" label="邮箱" disabled />
          <van-field v-model="userForm.name" label="姓名" maxlength="20" />
          <van-field v-model="userForm.password" label="密码" type="password" :placeholder="userForm.id ? '留空不修改' : '初始密码'" />
          <van-field v-model="userForm.phone" label="手机号" type="tel" maxlength="20" placeholder="选填" />
          <van-field v-model="userForm.description" label="描述" maxlength="50" placeholder="选填" />
          <van-field label="角色">
            <template #input>
              <van-radio-group v-model="userForm.prems" direction="horizontal">
                <van-radio name="user">用户</van-radio>
                <van-radio name="admin">管理员</van-radio>
                <van-radio name="superadmin">超管</van-radio>
              </van-radio-group>
            </template>
          </van-field>
          <van-cell v-if="userForm.id" title="启用">
            <template #right-icon>
              <van-switch v-model="userForm.active" size="22" />
            </template>
          </van-cell>
        </van-cell-group>
        <van-cell
          v-if="userForm.id"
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
  </div>
</template>

<style scoped>
.sec-title { font-size: 14px; font-weight: 600; color: #323233; padding: 14px 16px 8px; }
.sec-title.with-btn { display: flex; justify-content: space-between; align-items: center; }
/* 数据导出 */
.ex-chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 16px; }
.ex-chip { padding: 6px 12px; border-radius: 999px; background: #f2f3f5; color: #323233; font-size: 13px; cursor: pointer; }
.ex-chip.on { background: #1989fa; color: #fff; }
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
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + var(--safe-bottom)); }
.form-scroll { overflow-y: auto; max-height: calc(85vh - 130px); padding-bottom: 10px; }
.perm-row { background: #fff; border-radius: 10px; padding: 10px 12px; margin: 0 12px 8px; }
.perm-key { font-family: monospace; font-size: 12px; color: #1989fa; margin-bottom: 4px; }
.perm-desc { font-size: 12px; color: #646566; }
.perm-desc b { color: #323233; margin-right: 6px; }
.perm-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
.ptag { font-size: 10px; }
.perm-hint { font-size: 11px; color: #969799; padding: 2px 12px 12px; }
</style>
