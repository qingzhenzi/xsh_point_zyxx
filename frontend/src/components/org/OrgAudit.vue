<template>
  <div class="org-audit">
    <div class="toolbar">
      <el-radio-group v-model="viewMode" @change="switchView">
        <el-radio-button value="logs">日志</el-radio-button>
        <el-radio-button value="actors">操作环境</el-radio-button>
      </el-radio-group>
      <template v-if="viewMode === 'logs'">
        <el-select v-model="query.scope" placeholder="全部类型" clearable filterable style="width: 150px" @change="applyFilter">
          <el-option v-for="(label, key) in scopeLabels" :key="key" :label="`${label}`" :value="key" />
        </el-select>
        <el-select v-model="query.operatorType" placeholder="操作人类型" clearable style="width: 130px" @change="applyFilter">
          <el-option label="用户操作" value="user" />
          <el-option label="系统执行" value="system" />
        </el-select>
        <el-date-picker
          v-model="dateRange"
          type="daterange"
          value-format="YYYY-MM-DD"
          start-placeholder="开始日期"
          end-placeholder="结束日期"
          style="width: 240px"
          @change="applyFilter"
        />
        <el-input v-model="query.q" placeholder="搜索对象/操作人" clearable style="width: 200px" @keyup.enter="applyFilter" @clear="applyFilter" />
      </template>
      <el-button :icon="Search" v-if="viewMode === 'logs'" @click="applyFilter" />
      <div class="toolbar-space" />
      <el-button v-if="viewMode === 'logs'" :icon="Download" :loading="exporting" @click="exportCsv">导出 CSV</el-button>
      <el-button :icon="Refresh" @click="viewMode === 'logs' ? load() : loadActors()" />
    </div>

    <el-tag v-if="query.operatorActorId" closable type="info" @close="clearActorFilter">已筛选：指定操作环境 {{ shortId(query.operatorActorId) }}</el-tag>

    <template v-if="viewMode === 'logs'">
    <el-table :data="list" v-loading="loading" border stripe>
      <el-table-column label="时间" width="170">
        <template #default="{ row }"><span class="td-muted">{{ fmtTime(row.createdAt) }}</span></template>
      </el-table-column>
      <el-table-column label="操作人" min-width="230">
        <template #default="{ row }">
          <el-tag v-if="row.operatorType === 'system'" size="small" type="warning" effect="light">系统</el-tag>
          <template v-else>
            <span class="op-name">{{ row.operatorName ?? "未知用户" }}</span>
            <span class="op-id" :title="row.operatorUserId ?? ''">{{ shortId(row.operatorUserId) }}</span>
            <el-popover v-if="row.operatorActor" placement="top-start" width="360" trigger="hover">
              <template #reference>
                <span class="op-env">{{ envBrief(row.operatorActor) }}</span>
              </template>
              <div class="actor-card">
                <div class="actor-row"><span class="actor-k">IP 地址</span><span class="actor-v mono">{{ row.operatorActor.ip ?? "-" }}</span></div>
                <div class="actor-row"><span class="actor-k">浏览器</span><span class="actor-v">{{ row.operatorActor.browser ?? "-" }}</span></div>
                <div class="actor-row"><span class="actor-k">操作系统</span><span class="actor-v">{{ row.operatorActor.os ?? "-" }}</span></div>
                <div class="actor-row"><span class="actor-k">设备类型</span><span class="actor-v">{{ deviceLabels[row.operatorActor.device ?? ""] ?? row.operatorActor.device ?? "-" }}</span></div>
                <div class="actor-row"><span class="actor-k">设备标识</span><span class="actor-v mono">{{ row.operatorActor.clientId ?? "-" }}</span></div>
                <div class="actor-row"><span class="actor-k">首次活跃</span><span class="actor-v">{{ fmtTime(row.operatorActor.firstSeenAt) }}</span></div>
                <div class="actor-row"><span class="actor-k">最近活跃</span><span class="actor-v">{{ fmtTime(row.operatorActor.lastSeenAt) }}</span></div>
                <div class="actor-row" v-if="row.operatorActor.referer"><span class="actor-k">来源页</span><span class="actor-v ellipsis">{{ row.operatorActor.referer }}</span></div>
                <div class="actor-ua" :title="row.operatorActor.userAgent ?? ''">UA：{{ row.operatorActor.userAgent ?? "-" }}</div>
              </div>
            </el-popover>
          </template>
        </template>
      </el-table-column>
      <el-table-column label="类型" width="110">
        <template #default="{ row }">
          <el-tag size="small" effect="plain">{{ scopeLabels[row.scope] ?? row.scope }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="动作" width="100">
        <template #default="{ row }">
          <span :class="actionClass(row.action)">{{ actionLabels[row.action] ?? row.action }}</span>
        </template>
      </el-table-column>
      <el-table-column label="对象" min-width="180" show-overflow-tooltip>
        <template #default="{ row }">
          <span>{{ row.targetLabel ?? "-" }}</span>
          <span class="op-id" :title="row.targetId">{{ shortId(row.targetId) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="详情" min-width="220">
        <template #default="{ row }">
          <el-popover v-if="row.detail && Object.keys(row.detail).length" placement="left" width="400" trigger="hover">
            <template #reference>
              <span class="detail-preview">{{ detailPreview(row.detail) }}</span>
            </template>
            <div class="detail-zh">{{ formatAuditDetailZh(row.detail) || "（无摘要）" }}</div>
            <div class="detail-raw-title">原始数据</div>
            <pre class="detail-json">{{ JSON.stringify(row.detail, null, 2) }}</pre>
          </el-popover>
          <span v-else class="td-muted">-</span>
        </template>
      </el-table-column>
    </el-table>

    <div class="pager">
      <el-pagination
        layout="total, prev, pager, next"
        :total="total"
        :page-size="query.pageSize"
        v-model:current-page="query.page"
        @current-change="load"
      />
    </div>
    </template>

    <template v-else>
      <el-table :data="actors" v-loading="actorsLoading" border stripe @row-click="viewActorLogs" row-class-name="clickable-row">
        <el-table-column label="最近操作" width="170">
          <template #default="{ row }"><span class="td-muted">{{ fmtTime(row.lastLogAt) }}</span></template>
        </el-table-column>
        <el-table-column label="IP 地址" min-width="140">
          <template #default="{ row }"><span class="mono">{{ row.ip ?? "-" }}</span></template>
        </el-table-column>
        <el-table-column label="浏览器" min-width="120">
          <template #default="{ row }">{{ row.browser ?? "-" }}</template>
        </el-table-column>
        <el-table-column label="操作系统" min-width="110">
          <template #default="{ row }">{{ row.os ?? "-" }}</template>
        </el-table-column>
        <el-table-column label="设备" width="90">
          <template #default="{ row }">
            <el-tag size="small" effect="plain" :type="row.device === 'bot' ? 'warning' : 'info'">{{ deviceLabels[row.device ?? ""] ?? row.device ?? "-" }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作人数" width="90" align="center">
          <template #default="{ row }">{{ row.userCount }}</template>
        </el-table-column>
        <el-table-column label="操作次数" width="90" align="center">
          <template #default="{ row }">{{ row.logCount }}</template>
        </el-table-column>
        <el-table-column label="首次活跃" width="170">
          <template #default="{ row }"><span class="td-muted">{{ fmtTime(row.firstSeenAt) }}</span></template>
        </el-table-column>
      </el-table>
      <p class="env-hint">共 {{ actors.length }} 个环境（最多展示 200 个），点击行可查看该环境的全部操作日志</p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { ElMessage } from "element-plus";
import { Download, Refresh, Search } from "@element-plus/icons-vue";
import { auditApi, type AuditActor, type AuditActorSummary, type AuditLog } from "@/api";
import { formatAuditDetailZh } from "@/api/auditdict";

const props = defineProps<{ orgId: string }>();

const list = ref<AuditLog[]>([]);
const total = ref(0);
const loading = ref(false);
const dateRange = ref<[string, string] | null>(null);
const viewMode = ref<"logs" | "actors">("logs");
const actors = ref<AuditActorSummary[]>([]);
const actorsLoading = ref(false);
const query = reactive({
  page: 1,
  pageSize: 20,
  scope: "",
  operatorType: "",
  q: "",
  operatorActorId: "",
});

const scopeLabels: Record<string, string> = {
  org: "组织",
  orgUser: "组织成员",
  point: "积分发放",
  pointLog: "积分流水",
  pointTemplate: "积分模板",
  work: "工作模板",
  timeSlot: "时段",
  group: "组",
  groupMember: "组成员",
  schedule: "日程",
  scheduleRequest: "日程申请",
  task: "定时任务",
  alert: "公告",
  user: "用户管理",
  systemCfg: "系统配置",
};

const actionLabels: Record<string, string> = {
  create: "创建",
  update: "修改",
  archive: "归档",
  restore: "恢复",
  delete: "删除",
  exec: "发放",
  review: "审核",
  submit: "提交申请",
  submitProxy: "代提交申请（代打卡）",
  run: "手动执行",
  "system-run": "自动触发",
  "password-reset": "重置密码",
  reconcile: "每日对账",
  alert: "异常告警",
};

function actionClass(action: string) {
  return {
    "action-danger": action === "delete" || action === "archive",
    "action-success": action === "create" || action === "restore",
  };
}

function fmtTime(d?: string | null) {
  return d ? new Date(d).toLocaleString("zh-CN", { hour12: false }) : "-";
}

function shortId(id?: string | null) {
  if (!id) return "";
  return ` #${id.slice(-6)}`;
}

const deviceLabels: Record<string, string> = {
  desktop: "桌面端",
  mobile: "移动端",
  tablet: "平板",
  bot: "脚本/Bot",
};

/** 操作环境简述：IP · 浏览器 · 系统 */
function envBrief(a: AuditActor) {
  const browser = a.browser?.split(" ")[0];
  return [a.ip, browser, a.os].filter(Boolean).join(" · ");
}

function detailPreview(detail: Record<string, unknown>) {
  const text = formatAuditDetailZh(detail) || "…";
  return text.length > 40 ? text.slice(0, 40) + "…" : text;
}

function applyFilter() {
  query.page = 1;
  load();
}

/** 按当前筛选导出 CSV（后端上限 10000 条） */
const exporting = ref(false);
async function exportCsv() {
  exporting.value = true;
  try {
    const blob = await auditApi.exportCsv({
      ...(props.orgId && { orgId: props.orgId }),
      ...(query.scope && { scope: query.scope }),
      ...(query.operatorType && { operatorType: query.operatorType }),
      ...(query.operatorActorId && { operatorActorId: query.operatorActorId }),
      ...(query.q && { q: query.q }),
      ...(dateRange.value?.[0] && { startDate: dateRange.value[0] }),
      ...(dateRange.value?.[1] && { endDate: dateRange.value[1] }),
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `审计日志_${new Date().toISOString().slice(0, 19).replace("T", "_").replaceAll(":", "-")}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    ElMessage.success("已导出");
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "导出失败");
  } finally {
    exporting.value = false;
  }
}

function switchView(mode: string | number | boolean | undefined) {
  if (mode === "actors") loadActors();
}

async function loadActors() {
  actorsLoading.value = true;
  try {
    const data = await auditApi.actors({ orgId: props.orgId });
    actors.value = data.list;
  } finally {
    actorsLoading.value = false;
  }
}

/** 环境行点击 → 切回日志视图并按该环境筛选 */
function viewActorLogs(row: AuditActorSummary) {
  viewMode.value = "logs";
  query.operatorActorId = row.id;
  applyFilter();
}

function clearActorFilter() {
  query.operatorActorId = "";
  applyFilter();
}

async function load() {
  loading.value = true;
  try {
    const data = await auditApi.list({
      orgId: props.orgId,
      scope: query.scope || undefined,
      operatorType: query.operatorType || undefined,
      q: query.q || undefined,
      operatorActorId: query.operatorActorId || undefined,
      startDate: dateRange.value?.[0],
      endDate: dateRange.value?.[1],
      page: query.page,
      pageSize: query.pageSize,
    });
    list.value = data.list;
    total.value = data.total;
  } finally {
    loading.value = false;
  }
}

onMounted(load);

defineExpose({ reload: load });
</script>

<style scoped>
.org-audit { display: flex; flex-direction: column; gap: 12px; }
.toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.toolbar-space { flex: 1; }
.pager { display: flex; justify-content: flex-end; }
.td-muted { color: var(--el-text-color-secondary); font-size: 12px; }
.op-name { font-weight: 500; }
.op-id { color: var(--el-text-color-placeholder); font-size: 11px; margin-left: 6px; font-family: monospace; }
.op-env {
  display: inline-block;
  margin-left: 8px;
  padding: 0 6px;
  font-size: 11px;
  line-height: 18px;
  color: var(--el-text-color-secondary);
  background: var(--el-fill-color-light);
  border-radius: 3px;
  cursor: default;
  vertical-align: middle;
}
.actor-card { font-size: 12px; }
.actor-row { display: flex; margin-bottom: 6px; }
.actor-k { width: 64px; flex-shrink: 0; color: var(--el-text-color-secondary); }
.actor-v { color: var(--el-text-color-primary); word-break: break-all; }
.actor-v.mono { font-family: monospace; }
.actor-v.ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.actor-ua {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--el-border-color-lighter);
  color: var(--el-text-color-placeholder);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.detail-preview { font-size: 12px; color: var(--el-text-color-secondary); cursor: default; }
.detail-zh { font-size: 13px; color: var(--el-text-color-primary); line-height: 1.7; margin-bottom: 8px; }
.detail-raw-title { font-size: 11px; color: var(--el-text-color-secondary); margin-bottom: 4px; }
.detail-json { font-size: 12px; margin: 0; max-height: 220px; overflow: auto; }
.action-danger { color: var(--el-color-danger); }
.action-success { color: var(--el-color-success); }
.mono { font-family: monospace; }
.env-hint { margin: 0; font-size: 12px; color: var(--el-text-color-placeholder); }
:deep(.clickable-row) { cursor: pointer; }
</style>
