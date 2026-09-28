<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { ElMessage } from "element-plus";
import { Plus, Delete, Lock, Collection, Download, Bell, Message, Aim, Tickets } from "@element-plus/icons-vue";
import { systemApi, orgApi, type MailJobItem, type MailQueueResp } from "@/api";
import { useAuthStore } from "@/stores/auth";
import MailTargets from "@/components/system/MailTargets.vue";
import SystemTasks from "@/components/system/SystemTasks.vue";

const auth = useAuthStore();
const activeTab = ref("cfg");

/* ---------- 数据导出 ---------- */
interface OrgLite {
  id: string;
  name: string;
}
const exportOrgs = ref<OrgLite[]>([]);
const exScope = ref("org");
const exOrgId = ref("");
const exFormat = ref("xlsx");
const exDataset = ref("point_logs");
const exRange = ref<[string, string] | null>(null);
const exIncludeArchived = ref(true);
const exOrgNeedScope = ["org", "public", "archive"];
const exScopeOptions = [
  { value: "all", label: "全部（组织+用户+公共+存档）", superOnly: true },
  { value: "org", label: "组织数据" },
  { value: "users", label: "系统用户", superOnly: true },
  { value: "public", label: "公共统计" },
  { value: "archive", label: "存档数据" },
];
const exDatasets: Record<string, { title: string; scopes: string[] }> = {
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
const exScopeOptionsVisible = computed(() => exScopeOptions.filter((o) => !o.superOnly || auth.isSuperadmin));
const exDatasetOptions = computed(() =>
  Object.entries(exDatasets)
    .filter(([, v]) => v.scopes.includes(exScope.value))
    .map(([k, v]) => ({ value: k, label: `${v.title} (${k})` }))
);
const exOrgPickerVisible = computed(() => exOrgNeedScope.includes(exScope.value));

async function loadExportOrgs() {
  try {
    const data = await orgApi.allOrgs({ pageSize: 100 });
    exportOrgs.value = data.list.map((o) => ({ id: o.id, name: o.name }));
  } catch {
    /* 非超管拉不到全量组织列表，静默 */
  }
}

function doExport() {
  if (exOrgPickerVisible.value && !exOrgId.value) {
    ElMessage.warning("请先选择组织");
    return;
  }
  if (exFormat.value === "csv" && !exDatasetOptions.value.some((d) => d.value === exDataset.value)) {
    ElMessage.warning("CSV 为单表格式，请选择该范围内的数据集");
    return;
  }
  const p = new URLSearchParams({ scope: exScope.value, format: exFormat.value });
  if (exOrgPickerVisible.value && exOrgId.value) p.set("orgId", exOrgId.value);
  if (exFormat.value === "csv") p.set("dataset", exDataset.value);
  if (exRange.value?.[0]) {
    p.set("startDate", exRange.value[0]);
    p.set("endDate", exRange.value[1]);
  }
  p.set("includeArchived", exIncludeArchived.value ? "1" : "0");
  window.open(`/api/system/export?${p.toString()}`, "_blank");
}

interface CfgRow {
  key: string;
  value: string;
  /** 新增未保存的行 */
  isNew?: boolean;
}

const configList = ref<CfgRow[]>([]);
const cfgList = ref<CfgRow[]>([]);
const loading = ref(false);
/* 记录已保存过的 key，用于本地去重展示 */
const savedConfigKeys = reactive(new Set<string>());
const savedCfgKeys = reactive(new Set<string>());

async function loadConfig() {
  loading.value = true;
  try {
    const map = await systemApi.getConfig();
    configList.value = Object.entries(map)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => ({ key, value }));
    Object.keys(map).forEach((k) => savedConfigKeys.add(k));
  } finally {
    loading.value = false;
  }
}

async function loadCfg() {
  loading.value = true;
  try {
    const map = await systemApi.getCfg();
    cfgList.value = Object.entries(map)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => ({ key, value }));
    Object.keys(map).forEach((k) => savedCfgKeys.add(k));
  } finally {
    loading.value = false;
  }
}

function addRow(target: "config" | "cfg") {
  const arr = target === "config" ? configList : cfgList;
  // 检查是否已有空白行
  if (arr.value.some((r) => !r.key.trim() && r.isNew)) {
    ElMessage.warning("请先填写上一个新增配置项");
    return;
  }
  arr.value.push({ key: "", value: "", isNew: true });
}

/** 仅移除本地未保存的新行（后端无删除接口，已保存项不支持删除） */
function removeRow(target: "config" | "cfg", index: number) {
  const arr = target === "config" ? configList : cfgList;
  const row = arr.value[index];
  if (row.isNew) {
    arr.value.splice(index, 1);
  } else {
    ElMessage.info("已保存的配置项不支持删除，可修改其值覆盖");
  }
}

async function saveRow(target: "config" | "cfg", row: CfgRow, index: number) {
  const key = row.key.trim();
  if (!key) {
    ElMessage.warning("配置 key 不能为空");
    return;
  }
  const saved = target === "config" ? savedConfigKeys : savedCfgKeys;
  // 同列表内 key 去重
  const arr = target === "config" ? configList : cfgList;
  const dupIndex = arr.value.findIndex((r, i) => i !== index && r.key.trim() === key);
  if (dupIndex >= 0) {
    ElMessage.warning(`配置 key「${key}」在列表中重复`);
    return;
  }
  try {
    if (target === "config") await systemApi.setConfig(key, row.value);
    else await systemApi.setCfg(key, row.value);
    row.key = key;
    row.isNew = false;
    saved.add(key);
    ElMessage.success(`已保存「${key}」`);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "保存失败");
  }
}

/* ---------- 系统设置（表单化） ---------- */
interface SettingItem {
  key: string;
  label: string;
  type: "string" | "password" | "number" | "bool" | "info" | "timezone";
  description: string;
  group: "mail" | "site" | "security" | "notify";
  value: string;
  hasValue: boolean;
  source: "db" | "env" | "unset";
  /** 枚举可选值（string 类型专属）：存在时渲染为选择器 */
  options?: string[];
}
const settingItems = ref<SettingItem[]>([]);

/** 时区选项：常用置顶 + Intl 全量 IANA 时区；空值 = 跟随服务器 */
const browserTz = (() => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ""; }
})();
const TZ_COMMON = ["Asia/Shanghai", "Asia/Hong_Kong", "Asia/Taipei", "Asia/Singapore", "Asia/Tokyo", "Asia/Seoul", "Europe/London", "America/New_York", "America/Los_Angeles", "UTC"];
const timezoneOptions = computed<{ value: string; label: string }[]>(() => {
  let all: string[] = TZ_COMMON;
  try {
    const fn = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf;
    if (fn) all = fn.call(Intl, "timeZone");
  } catch { /* 回退常用列表 */ }
  const common = TZ_COMMON.filter((z) => all.includes(z));
  const rest = all.filter((z) => !common.includes(z));
  return [...common, ...rest].map((z) => ({ value: z, label: z }));
});
const settingForm = reactive<Record<string, string>>({});
const settingSaving = ref(false);
const testMailTo = ref("");
const testMailSending = ref(false);
const GROUP_LABELS: Record<string, string> = { site: "站点 / 存储", mail: "邮件 SMTP", security: "安全", notify: "通知队列", report: "变动报告 / 备份", monitor: "服务器负载" };

async function loadSettings() {
  const d = await systemApi.getSettings();
  settingItems.value = d.items;
  for (const it of d.items) settingForm[it.key] = it.type === "password" ? "" : it.value;
}

/** public_org_ids 的多选绑定（逗号串 ↔ 数组） */
const publicOrgIdsSelected = computed<string[]>({
  get: () => (settingForm.public_org_ids || "").split(",").filter(Boolean),
  set: (v) => (settingForm.public_org_ids = v.join(",")),
});

async function saveSettings() {
  const values: Record<string, string> = {};
  for (const it of settingItems.value) {
    if (it.type === "info") continue;
    const v = (settingForm[it.key] ?? "").trim();
    if (it.type === "password" && v === "") continue; // 空密码 = 不修改
    values[it.key] = it.type === "bool" ? (v === "1" ? "1" : "0") : v;
  }
  settingSaving.value = true;
  try {
    await systemApi.setSettings(values);
    ElMessage.success("设置已保存");
    await loadSettings();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "保存失败");
  } finally {
    settingSaving.value = false;
  }
}

async function sendTestMail() {
  testMailSending.value = true;
  try {
    const r = await systemApi.testMail(testMailTo.value.trim() || undefined);
    ElMessage[r.dev ? "warning" : "success"](r.message);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "发送失败");
  } finally {
    testMailSending.value = false;
  }
}

onMounted(() => {
  loadCfg();
  if (auth.isSuperadmin) {
    loadConfig();
    loadExportOrgs();
    loadSettings().catch(() => {});
    loadMailQueue().catch(() => {});
  }
});

/* ---------- 邮件通知队列 ---------- */
const mailQueueData = ref<MailQueueResp | null>(null);
const mqStatus = ref("");
const mqKind = ref("");
const mqPage = ref(1);
const mqLoading = ref(false);
const mqActing = ref(false);
const KIND_LABEL: Record<string, string> = { point: "积分变动", schedule: "日程", review: "审核", notice: "公告", test: "测试", generic: "其他", backup: "定时备份", report: "变动报告", alert: "异常告警" };
const STATUS_META: Record<string, { label: string; type: "info" | "warning" | "success" | "danger" | "primary" }> = {
  pending: { label: "待发送", type: "warning" },
  sending: { label: "发送中", type: "primary" },
  sent: { label: "已发送", type: "success" },
  failed: { label: "待重试", type: "warning" },
  dead: { label: "死信", type: "danger" },
};

async function loadMailQueue() {
  mqLoading.value = true;
  try {
    mailQueueData.value = await systemApi.mailQueue({ status: mqStatus.value || undefined, kind: mqKind.value || undefined, page: mqPage.value, pageSize: 15 });
  } finally {
    mqLoading.value = false;
  }
}

function fmtTime(v: string | null) {
  if (!v) return "—";
  return new Date(v).toLocaleString("zh-CN", { hour12: false });
}

async function mailQueueAct(action: "retry" | "delete" | "clearSent" | "clearDead" | "dispatch", id?: string) {
  mqActing.value = true;
  try {
    const r = await systemApi.mailQueueAction(action, id);
    if (action === "dispatch") {
      const d = r.dispatched!;
      ElMessage.success(`投递完成：发送 ${d.sent}，重试 ${d.failed}，死信 ${d.dead}`);
    } else if (action === "retry") ElMessage.success("已重置为待发送");
    else if (action === "delete") ElMessage.success("已删除");
    else ElMessage.success(`已清理 ${r.deleted} 条`);
    await loadMailQueue();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  } finally {
    mqActing.value = false;
  }
}
</script>

<template>
  <div class="page">
    <div class="page-header">
      <div>
        <h2 class="title">系统配置</h2>
        <p class="subtitle">公共配置面向站点展示；系统配置为邮件 / altcha / 审计 IP 打码（audit_ip_mask_org=1 时组织端 IP 部分隐藏）等参数</p>
      </div>
    </div>

    <div class="page-card">
      <el-tabs v-model="activeTab">
        <!-- 公共配置 -->
        <el-tab-pane name="cfg">
          <template #label>
            <span class="tab-label"><el-icon><Collection /></el-icon> 公共配置</span>
          </template>
          <el-alert
            type="info"
            :closable="false"
            show-icon
            title="站点名称、默认展示组织等公开读取的键值配置。读取公开；写入需 admin 及以上。"
            style="margin-bottom: 16px"
          />
          <div class="toolbar">
            <el-button size="small" :icon="Plus" @click="addRow('cfg')">新增配置项</el-button>
          </div>
          <el-table :data="cfgList" v-loading="loading" stripe>
            <el-table-column label="Key" width="260">
              <template #default="{ row }">
                <el-input v-model="row.key" :disabled="!row.isNew" placeholder="配置键名" />
              </template>
            </el-table-column>
            <el-table-column label="Value">
              <template #default="{ row }">
                <el-input v-model="row.value" placeholder="配置值（JSON 字符串）" />
              </template>
            </el-table-column>
            <el-table-column label="操作" width="170">
              <template #default="{ $index, row }">
                <el-button size="small" type="primary" :disabled="!auth.hasRole('admin')" @click="saveRow('cfg', row, $index)">
                  保存
                </el-button>
                <el-button
                  v-if="row.isNew"
                  size="small"
                  type="danger"
                  plain
                  :icon="Delete"
                  @click="removeRow('cfg', $index)"
                />
              </template>
            </el-table-column>
          </el-table>
        </el-tab-pane>

        <!-- 系统配置 -->
        <el-tab-pane v-if="auth.isSuperadmin" name="config">
          <template #label>
            <span class="tab-label"><el-icon><Lock /></el-icon> 系统配置</span>
          </template>
          <el-alert
            type="warning"
            :closable="false"
            show-icon
            title="邮件 SMTP、altcha 密钥等敏感配置，仅超级管理员可见。值为 JSON 字符串。"
            style="margin-bottom: 16px"
          />
          <div class="toolbar">
            <el-button size="small" :icon="Plus" @click="addRow('config')">新增配置项</el-button>
          </div>
          <el-table :data="configList" v-loading="loading" stripe>
            <el-table-column label="Key" width="260">
              <template #default="{ row }">
                <el-input v-model="row.key" :disabled="!row.isNew" placeholder="配置键名" />
              </template>
            </el-table-column>
            <el-table-column label="Value">
              <template #default="{ row }">
                <el-input v-model="row.value" type="password" show-password placeholder="配置值" />
              </template>
            </el-table-column>
            <el-table-column label="操作" width="170">
              <template #default="{ $index, row }">
                <el-button size="small" type="primary" @click="saveRow('config', row, $index)">保存</el-button>
                <el-button
                  v-if="row.isNew"
                  size="small"
                  type="danger"
                  plain
                  :icon="Delete"
                  @click="removeRow('config', $index)"
                />
              </template>
            </el-table-column>
          </el-table>
        </el-tab-pane>
        <!-- 数据导出 -->
        <el-tab-pane v-if="auth.isSuperadmin" name="export">
          <template #label>
            <span class="tab-label"><el-icon><Download /></el-icon> 数据导出</span>
          </template>
          <el-alert
            type="info"
            :closable="false"
            show-icon
            title="完整导出组织/系统/公共/存档数据。时间段作用于积分流水、附件、日程及日程事件的创建时间；导出行为会写入审计日志。"
            style="margin-bottom: 16px"
          />
          <el-form label-width="92px" style="max-width: 720px">
            <el-form-item label="导出范围">
              <el-select v-model="exScope" style="width: 340px">
                <el-option v-for="o in exScopeOptionsVisible" :key="o.value" :value="o.value" :label="o.label" />
              </el-select>
            </el-form-item>
            <el-form-item v-if="exOrgPickerVisible" label="组织">
              <el-select v-model="exOrgId" filterable style="width: 340px" placeholder="选择组织">
                <el-option v-for="o in exportOrgs" :key="o.id" :value="o.id" :label="o.name" />
              </el-select>
            </el-form-item>
            <el-form-item label="时间范围">
              <el-date-picker
                v-model="exRange"
                type="daterange"
                value-format="YYYY-MM-DD"
                range-separator="至"
                start-placeholder="开始日期"
                end-placeholder="结束日期"
                style="width: 340px"
                clearable
              />
              <span class="hint">留空 = 不限时间</span>
            </el-form-item>
            <el-form-item label="文件格式">
              <el-radio-group v-model="exFormat">
                <el-radio-button value="xlsx">XLSX（多表）</el-radio-button>
                <el-radio-button value="json">JSON（全量）</el-radio-button>
                <el-radio-button value="csv">CSV（单表）</el-radio-button>
              </el-radio-group>
            </el-form-item>
            <el-form-item v-if="exFormat === 'csv'" label="数据集">
              <el-select v-model="exDataset" style="width: 340px">
                <el-option v-for="d in exDatasetOptions" :key="d.value" :value="d.value" :label="d.label" />
              </el-select>
            </el-form-item>
            <el-form-item v-if="['org'].includes(exScope)" label="包含存档">
              <el-switch v-model="exIncludeArchived" />
              <span class="hint">关闭则仅导出未归档的启用数据</span>
            </el-form-item>
            <el-form-item>
              <el-button type="primary" :icon="Download" @click="doExport">导出</el-button>
            </el-form-item>
          </el-form>
        </el-tab-pane>
        <!-- 系统设置 -->
        <el-tab-pane v-if="auth.isSuperadmin" name="settings">
          <template #label>
            <span class="tab-label"><el-icon><Lock /></el-icon> 系统设置</span>
          </template>
          <el-alert
            type="info"
            :closable="false"
            show-icon
            title="设置项优先存数据库，未设置时回退 .env 环境变量。密码类留空 = 不修改。"
            style="margin-bottom: 16px"
          />
          <template v-for="g in ['site', 'mail', 'security', 'notify', 'report', 'monitor']" :key="g">
            <div class="set-group">{{ GROUP_LABELS[g] }}</div>
            <el-form label-width="150px" style="max-width: 760px">
              <template v-for="it in settingItems.filter((x) => x.group === g)" :key="it.key">
                <!-- 只读项 -->
                <el-form-item v-if="it.type === 'info'" :label="it.label">
                  <el-input :model-value="it.value" disabled />
                  <div class="set-desc">{{ it.description }}</div>
                </el-form-item>
                <!-- 布尔开关 -->
                <el-form-item v-else-if="it.type === 'bool'" :label="it.label">
                  <el-switch
                    :model-value="(settingForm[it.key] ?? it.value) === '1'"
                    active-text="开启"
                    inactive-text="关闭"
                    @update:model-value="(v: unknown) => (settingForm[it.key] = v ? '1' : '0')"
                  />
                  <div class="set-desc">{{ it.description }}</div>
                </el-form-item>
                <!-- 公开组织多选 -->
                <el-form-item v-else-if="it.type === 'orglist'" :label="it.label">
                  <el-select v-model="publicOrgIdsSelected" multiple filterable placeholder="选择要展示的公开组织（可多个）" style="width: 100%">
                    <el-option v-for="o in exportOrgs" :key="o.id" :value="o.id" :label="o.name" />
                  </el-select>
                  <div class="set-desc">{{ it.description }}（当前 {{ publicOrgIdsSelected.length }} 个）</div>
                </el-form-item>
                <!-- 枚举选择（带 options 的 string） -->
                <el-form-item v-else-if="it.type === 'string' && it.options" :label="it.label">
                  <el-select v-model="settingForm[it.key]" style="width: 220px">
                    <el-option v-for="o in it.options" :key="o" :value="o" :label="o" />
                  </el-select>
                  <div class="set-desc">{{ it.description }}</div>
                </el-form-item>
                <!-- 时区选择（IANA 时区下拉搜索） -->
                <el-form-item v-else-if="it.type === 'timezone'" :label="it.label">
                  <el-select v-model="settingForm[it.key]" filterable clearable placeholder="跟随服务器系统时区" style="width: 320px">
                    <el-option v-for="z in timezoneOptions" :key="z.value" :value="z.value" :label="z.label" />
                  </el-select>
                  <div class="set-desc">{{ it.description }}（本机时区：{{ browserTz || "未知" }}）</div>
                </el-form-item>
                <!-- 密码 -->
                <el-form-item v-else-if="it.type === 'password'" :label="it.label">
                  <el-input
                    v-model="settingForm[it.key]"
                    type="password"
                    show-password
                    :placeholder="it.hasValue ? '已配置（留空不修改）' : '未配置'"
                  />
                  <div class="set-desc">{{ it.description }}</div>
                </el-form-item>
                <!-- 文本/数字 -->
                <el-form-item v-else :label="it.label">
                  <el-input v-model="settingForm[it.key]" :placeholder="it.source === 'env' ? `环境变量已配置：${it.value}（清空保存 = 回退环境变量）` : it.description" clearable />
                  <div class="set-desc">{{ it.description }}{{ it.source === 'db' ? '（当前来自数据库设置）' : it.source === 'env' ? '（当前来自环境变量）' : '（未配置）' }}</div>
                </el-form-item>
              </template>
              <el-form-item v-if="g === 'mail'" label="测试邮件">
                <div class="mail-test">
                  <el-input v-model="testMailTo" placeholder="收件邮箱（留空发给自己）" clearable />
                  <el-button :loading="testMailSending" @click="sendTestMail">发送测试邮件</el-button>
                </div>
              </el-form-item>
            </el-form>
          </template>
          <div class="set-save">
            <el-button type="primary" :loading="settingSaving" @click="saveSettings">保存设置</el-button>
          </div>
        </el-tab-pane>
        <!-- 邮件通知队列 -->
        <el-tab-pane v-if="auth.isSuperadmin" name="notify">
          <template #label>
            <span class="tab-label"><el-icon><Bell /></el-icon> 通知队列</span>
          </template>
          <el-alert
            type="info"
            :closable="false"
            show-icon
            title="所有通知类邮件均入队由调度器批量投递：积分变动 / 日程指派 / 审核请求与结果 / 系统公告。投递参数在「系统设置 → 通知队列」中配置。"
            style="margin-bottom: 16px"
          />
          <div class="mq-stats">
            <el-tag v-for="(meta, key) in STATUS_META" :key="key" :type="meta.type" effect="plain" size="large">
              {{ meta.label }} {{ mailQueueData?.stats[key] ?? 0 }}
            </el-tag>
            <el-button type="primary" plain :loading="mqActing" @click="mailQueueAct('dispatch')">立即投递一轮</el-button>
            <el-button :loading="mqActing" @click="mailQueueAct('clearSent')">清理已发送</el-button>
            <el-button type="danger" plain :loading="mqActing" @click="mailQueueAct('clearDead')">清理死信</el-button>
          </div>
          <div class="mq-filter">
            <el-select v-model="mqStatus" placeholder="全部状态" clearable style="width: 140px" @change="mqPage = 1; loadMailQueue()">
              <el-option v-for="(meta, key) in STATUS_META" :key="key" :value="key" :label="meta.label" />
            </el-select>
            <el-select v-model="mqKind" placeholder="全部类型" clearable style="width: 140px" @change="mqPage = 1; loadMailQueue()">
              <el-option v-for="(label, key) in KIND_LABEL" :key="key" :value="key" :label="label" />
            </el-select>
            <el-button :icon="Message" :loading="mqLoading" @click="loadMailQueue">刷新</el-button>
          </div>
          <el-table :data="mailQueueData?.list ?? []" v-loading="mqLoading" size="small">
            <el-table-column label="时间" width="165">
              <template #default="{ row }">{{ fmtTime(row.createdAt) }}</template>
            </el-table-column>
            <el-table-column prop="to" label="收件人" min-width="170" show-overflow-tooltip />
            <el-table-column prop="subject" label="主题" min-width="200" show-overflow-tooltip />
            <el-table-column label="类型" width="90">
              <template #default="{ row }">{{ KIND_LABEL[row.kind] ?? row.kind }}</template>
            </el-table-column>
            <el-table-column label="状态" width="90">
              <template #default="{ row }">
                <el-tag :type="STATUS_META[row.status]?.type ?? 'info'" size="small">{{ STATUS_META[row.status]?.label ?? row.status }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column label="尝试" width="60">
              <template #default="{ row }">{{ row.attempts }}/{{ row.maxAttempts }}</template>
            </el-table-column>
            <el-table-column label="下次尝试" width="165">
              <template #default="{ row }">{{ ['pending', 'failed'].includes(row.status) ? fmtTime(row.nextAttemptAt) : '—' }}</template>
            </el-table-column>
            <el-table-column prop="lastError" label="备注/错误" min-width="180" show-overflow-tooltip />
            <el-table-column label="操作" width="130" fixed="right">
              <template #default="{ row }">
                <el-button
                  v-if="['failed', 'dead', 'sent'].includes(row.status)"
                  link
                  type="primary"
                  size="small"
                  @click="mailQueueAct('retry', row.id)"
                >重发</el-button>
                <el-button link type="danger" size="small" :icon="Delete" @click="mailQueueAct('delete', row.id)" />
              </template>
            </el-table-column>
          </el-table>
          <el-pagination
            v-if="(mailQueueData?.total ?? 0) > 15"
            layout="prev, pager, next"
            :total="mailQueueData?.total ?? 0"
            :page-size="15"
            :current-page="mqPage"
            @current-change="(p: number) => { mqPage = p; loadMailQueue(); }"
            style="margin-top: 12px; justify-content: flex-end"
          />
        </el-tab-pane>
        <el-tab-pane v-if="auth.isSuperadmin" name="mailtarget">
          <template #label>
            <span class="tab-label"><el-icon><Aim /></el-icon> 邮件投递</span>
          </template>
          <MailTargets />
        </el-tab-pane>

        <el-tab-pane v-if="auth.isSuperadmin" name="systask">
          <template #label>
            <span class="tab-label"><el-icon><Tickets /></el-icon> 系统任务</span>
          </template>
          <SystemTasks />
        </el-tab-pane>
      </el-tabs>
    </div>
  </div>
</template>

<style scoped>
.tab-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.hint {
  margin-left: 10px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}
.set-group {
  font-weight: 600;
  margin: 8px 0 12px;
}
.set-desc {
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
  margin-top: 2px;
}
.mail-test {
  display: flex;
  gap: 10px;
  width: 100%;
}
.set-save {
  margin: 8px 0 16px 150px;
}
.mq-stats {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.mq-filter {
  display: flex;
  gap: 10px;
  margin-bottom: 12px;
}
</style>
