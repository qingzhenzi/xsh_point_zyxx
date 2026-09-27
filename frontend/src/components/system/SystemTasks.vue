<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { CaretRight, Document, Plus, Refresh } from "@element-plus/icons-vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { orgApi, systemApi, type ScheduledTask, type ScheduledTaskRun, type LoadSnapshot } from "@/api";

/**
 * 系统级定时任务（仅超管）：动作为「邮件备份导出」，定时把全站/指定范围数据打包发往投递邮箱。
 */
const list = ref<ScheduledTask[]>([]);
const total = ref(0);
const loading = ref(false);
const query = reactive({ page: 1, pageSize: 20, type: "" as "" | "active" | "archive" });

async function load() {
  loading.value = true;
  try {
    const data = await systemApi.taskList({
      page: query.page,
      pageSize: query.pageSize,
      active: (query.type === "archive" ? "false" : undefined) as string | undefined,
    });
    list.value = data.list;
    total.value = data.total;
  } finally {
    loading.value = false;
  }
}

const weekLabels = ["日", "一", "二", "三", "四", "五", "六"];
const SCOPE_LABEL: Record<string, string> = { all: "全站", org: "指定组织", users: "系统用户", public: "公共统计", archive: "存档数据" };
const TARGET_LABEL: Record<string, string> = { system: "系统邮箱", org: "组织邮箱", both: "系统+组织" };
const FORMAT_LABEL: Record<string, string> = { xlsx: "XLSX 多表", json: "JSON 全量", csv: "CSV 单表" };

function fmtTime(d?: string | null) {
  return d ? new Date(d).toLocaleString("zh-CN", { hour12: false }) : "-";
}

function toLocalInput(d?: string | null) {
  if (!d) return "";
  const dt = new Date(d);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
}

function triggerText(t: ScheduledTask) {
  switch (t.triggerType) {
    case "once": return `一次性 · ${fmtTime(t.onceAt)}`;
    case "daily": return `每天 ${t.runTime}`;
    case "weekly": return `每周${weekLabels[t.weekday ?? 0]} ${t.runTime}`;
    case "monthly": return `每月 ${t.dayOfMonth} 日 ${t.runTime}`;
    case "yearly": return `每年 ${t.month} 月 ${t.dayOfMonth} 日 ${t.runTime}`;
    default: return t.triggerType;
  }
}

/* ---------- 组织选项（备份范围为 org 时） ---------- */
const orgs = ref<{ id: string; name: string }[]>([]);
async function loadOrgs() {
  try {
    const data = await orgApi.allOrgs({ pageSize: 100 });
    orgs.value = data.list.map((o) => ({ id: o.id, name: o.name }));
  } catch {
    /* 静默 */
  }
}

/* ---------- 创建/编辑 ---------- */
const dialogVisible = ref(false);
const saving = ref(false);
const editingId = ref<string | null>(null);
const form = reactive({
  name: "",
  triggerType: "daily" as "once" | "daily" | "weekly" | "monthly" | "yearly",
  runTime: "09:00",
  weekday: 1,
  dayOfMonth: 1,
  month: 1,
  onceAt: "",
  backupScope: "all" as "all" | "org" | "users" | "public" | "archive",
  backupOrgId: "",
  backupFormat: "xlsx" as "xlsx" | "json" | "csv",
  backupDataset: "point_logs",
  backupTargetScope: "system" as "system" | "org" | "both",
});

const DATASETS: Record<string, { title: string; scopes: string[] }> = {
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
const datasetOptions = ref<{ value: string; label: string }[]>([]);
function refreshDatasets() {
  datasetOptions.value = Object.entries(DATASETS)
    .filter(([, v]) => v.scopes.includes(form.backupScope))
    .map(([k, v]) => ({ value: k, label: `${v.title} (${k})` }));
}

function openCreate() {
  editingId.value = null;
  Object.assign(form, {
    name: "", triggerType: "daily", runTime: "09:00", weekday: 1, dayOfMonth: 1, month: 1, onceAt: "",
    backupScope: "all", backupOrgId: "", backupFormat: "xlsx", backupDataset: "point_logs", backupTargetScope: "system",
  });
  refreshDatasets();
  dialogVisible.value = true;
}

function openEdit(row: ScheduledTask) {
  editingId.value = row.id;
  Object.assign(form, {
    name: row.name,
    triggerType: row.triggerType === "member_created" ? "daily" : row.triggerType,
    runTime: row.runTime ?? "09:00",
    weekday: row.weekday ?? 1,
    dayOfMonth: row.dayOfMonth ?? 1,
    month: row.month ?? 1,
    onceAt: toLocalInput(row.onceAt),
    backupScope: row.backupScope ?? "all",
    backupOrgId: row.backupOrgId ?? "",
    backupFormat: row.backupFormat ?? "xlsx",
    backupDataset: row.backupDataset ?? "point_logs",
    backupTargetScope: row.backupTargetScope ?? "system",
  });
  refreshDatasets();
  dialogVisible.value = true;
}

function buildPayload() {
  return {
    name: form.name.trim(),
    triggerType: form.triggerType,
    runTime: form.triggerType !== "once" ? form.runTime : null,
    weekday: form.triggerType === "weekly" ? form.weekday : null,
    dayOfMonth: ["monthly", "yearly"].includes(form.triggerType) ? form.dayOfMonth : null,
    month: form.triggerType === "yearly" ? form.month : null,
    onceAt: form.triggerType === "once" && form.onceAt ? new Date(form.onceAt).toISOString() : null,
    actionType: "backup" as const,
    backupScope: form.backupScope,
    backupOrgId: form.backupScope === "org" ? form.backupOrgId || null : null,
    backupFormat: form.backupFormat,
    backupDataset: form.backupFormat === "csv" ? form.backupDataset : null,
    backupTargetScope: form.backupTargetScope,
  };
}

function validateForm(): string | null {
  if (!form.name.trim()) return "请输入任务名称";
  if (form.triggerType === "once" && !form.onceAt) return "请选择触发时间";
  if (form.backupScope === "org" && !form.backupOrgId) return "请选择备份的目标组织";
  return null;
}

async function submitForm() {
  const err = validateForm();
  if (err) return ElMessage.warning(err);
  saving.value = true;
  try {
    if (editingId.value) {
      await systemApi.taskUpdate(editingId.value, buildPayload());
      ElMessage.success("已保存");
    } else {
      await systemApi.taskCreate(buildPayload());
      ElMessage.success("任务已创建");
    }
    dialogVisible.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "保存失败");
  } finally {
    saving.value = false;
  }
}

/* ---------- 归档/恢复 ---------- */
async function toggleArchive(row: ScheduledTask) {
  const toArchive = row.active;
  let archiveReason: string | undefined;
  if (toArchive) {
    try {
      const { value } = await ElMessageBox.prompt("归档后任务停止执行，可随时恢复。请填写归档原因：", "归档任务", {
        type: "warning",
        confirmButtonText: "确定归档",
        cancelButtonText: "取消",
        inputPlaceholder: "必填，1~100 字",
        inputValidator: (v: string) => (v?.trim() ? true : "归档原因不能为空"),
      });
      archiveReason = value?.trim();
    } catch {
      return;
    }
  }
  try {
    await systemApi.taskArchive(row.id, !toArchive, archiveReason);
    ElMessage.success(toArchive ? "已归档" : "已恢复");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  }
}

/* ---------- 立即执行 ---------- */
const runningId = ref<string | null>(null);
async function runNow(row: ScheduledTask) {
  runningId.value = row.id;
  try {
    const { run } = await systemApi.taskRunNow(row.id);
    if (run.result === "success") {
      const d = run.detail ?? {};
      ElMessage.success(`备份已入队：${d.recipients ?? 0} 个目标，附件 ${(d.filename as string) ?? "-"}`);
    } else {
      ElMessage.error(`执行失败：${run.detail?.error ?? "未知错误"}`);
    }
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "执行失败");
  } finally {
    runningId.value = null;
  }
}

/* ---------- 执行记录 ---------- */
const runsVisible = ref(false);
const runsLoading = ref(false);
const runsTask = ref<ScheduledTask | null>(null);
const runs = ref<ScheduledTaskRun[]>([]);
const runsTotal = ref(0);
const runsPage = ref(1);

async function openRuns(row: ScheduledTask) {
  runsTask.value = row;
  runsVisible.value = true;
  runsPage.value = 1;
  await loadRuns();
}

async function loadRuns() {
  if (!runsTask.value) return;
  runsLoading.value = true;
  try {
    const data = await systemApi.taskRuns(runsTask.value.id, { page: runsPage.value, pageSize: 20 });
    runs.value = data.list;
    runsTotal.value = data.total;
  } finally {
    runsLoading.value = false;
  }
}

function runDetailText(run: ScheduledTaskRun) {
  const d = run.detail;
  if (!d) return "-";
  if (d.action === "backup") {
    if (run.result === "success") return `已入队 ${d.recipients ?? 0} 个目标 · ${FORMAT_LABEL[d.format ?? ""] ?? d.format} · ${(d.filename as string) ?? ""}`;
    return d.error ?? "失败";
  }
  return d.error ?? "-";
}

onMounted(async () => {
  await Promise.all([load(), loadOrgs(), loadScheduler()]);
});

/* ---------- 调度器健康（看门狗心跳） ---------- */
const scheduler = ref<{ beatAt: string | null; stale: boolean; staleMs: number; load: LoadSnapshot | null } | null>(null);
async function loadScheduler() {
  try {
    scheduler.value = await systemApi.schedulerStatus();
  } catch {
    scheduler.value = null; // 无权（非超管）或接口异常时不展示状态条
  }
}

/** 负载快照摘要（容器部署时主机与容器分列） */
function loadText(load: LoadSnapshot | null): string {
  if (!load) return "";
  const parts: string[] = [];
  const env = load.env;
  parts.push(
    env.inContainer
      ? `部署环境：容器${env.ctCpuCores ? ` · CPU 配额 ${env.ctCpuCores} 核` : " · 未检测到 CPU 限额"}${env.ctMemLimitMB ? ` · 内存限额 ${env.ctMemLimitMB} MB` : " · 未检测到内存限额"}`
      : "部署环境：主机（非容器）"
  );
  const h = load.host;
  parts.push(`主机 CPU ${h.cpuPct == null ? "-" : h.cpuPct.toFixed(1)}% · 内存 ${h.memPct}%（共 ${h.totalMemMB} MB）· 磁盘 ${load.diskPct == null ? "-" : load.diskPct + "%"}${load.ioMbps == null ? "" : ` · IO ${load.ioMbps} MB/s`}`);
  if (load.container) {
    const c = load.container;
    const seg: string[] = [];
    if (c.cpuPct != null) seg.push(`CPU ${c.cpuPct.toFixed(1)}%（配额 ${load.env.ctCpuCores} 核）`);
    if (c.memPct != null) seg.push(`内存 ${c.memPct}%（限额 ${load.env.ctMemLimitMB} MB）`);
    if (seg.length) parts.push(`容器：${seg.join(" · ")}`);
  }
  return parts.join("\n");
}

function fmtDateTime(v: string): string {
  return new Date(v).toLocaleString("zh-CN", { hour12: false });
}
</script>

<template>
  <div class="sys-tasks">
    <el-alert
      v-if="scheduler"
      :type="scheduler.stale ? 'error' : 'success'"
      :closable="false"
      show-icon
      :title="
        scheduler.stale
          ? `调度器可能停摆：超过 ${Math.round(scheduler.staleMs / 60000)} 分钟没有心跳（最后心跳：${scheduler.beatAt ? fmtDateTime(scheduler.beatAt) : '无记录'}），定时任务不会触发，请检查服务进程 / 容器是否存活`
          : `调度器运行中（每 30s 巡检）· 最后心跳：${fmtDateTime(scheduler.beatAt!)}`
      "
      :description="scheduler.load ? loadText(scheduler.load) : undefined"
      style="margin-bottom: 14px"
    />
    <el-alert
      type="info"
      :closable="false"
      show-icon
      title="系统级定时任务：按计划把选定范围的数据完整导出并通过邮件附件发送到投递邮箱（系统设置 → 邮件投递 中配置，订阅「定时备份」）。任务连续 3 次执行失败会向订阅「异常告警」的邮箱自动发邮件。"
      style="margin-bottom: 14px"
    />
    <div class="toolbar">
      <el-radio-group v-model="query.type" @change="() => { query.page = 1; load(); }">
        <el-radio-button value="">正常</el-radio-button>
        <el-radio-button value="archive">归档</el-radio-button>
      </el-radio-group>
      <div class="toolbar-space" />
      <el-button :icon="Refresh" @click="load" />
      <el-button type="primary" :icon="Plus" @click="openCreate">新建备份任务</el-button>
    </div>

    <el-table :data="list" v-loading="loading" border stripe>
      <el-table-column label="任务名称" min-width="150" show-overflow-tooltip>
        <template #default="{ row }">{{ row.name }}</template>
      </el-table-column>
      <el-table-column label="触发规则" width="180">
        <template #default="{ row }">{{ triggerText(row) }}</template>
      </el-table-column>
      <el-table-column label="备份范围" min-width="170" show-overflow-tooltip>
        <template #default="{ row }">
          <el-tag size="small" type="warning" effect="plain">邮件备份</el-tag>
          <span class="action-text">
            {{ SCOPE_LABEL[row.backupScope ?? "all"] }}{{ row.backupScope === "org" ? ` · ${orgs.find((o) => o.id === row.backupOrgId)?.name ?? row.backupOrgId}` : "" }}
            · {{ FORMAT_LABEL[row.backupFormat ?? "xlsx"] }}
          </span>
        </template>
      </el-table-column>
      <el-table-column label="收件" width="110">
        <template #default="{ row }">{{ TARGET_LABEL[row.backupTargetScope ?? "system"] }}</template>
      </el-table-column>
      <el-table-column label="下次触发" width="170">
        <template #default="{ row }"><span class="td-muted">{{ fmtTime(row.nextRunAt) }}</span></template>
      </el-table-column>
      <el-table-column label="状态" width="90">
        <template #default="{ row }">
          <el-tag :type="row.active ? 'success' : 'info'" size="small" effect="light">{{ row.active ? "启用" : "归档" }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="执行次数" width="90" align="center">
        <template #default="{ row }"><span class="td-muted">{{ row._count?.runs ?? 0 }}</span></template>
      </el-table-column>
      <el-table-column label="操作" width="250" fixed="right">
        <template #default="{ row }">
          <el-button size="small" type="primary" plain :icon="Document" @click="openRuns(row)">记录</el-button>
          <el-button v-if="row.active" size="small" type="success" plain :icon="CaretRight" :loading="runningId === row.id" @click="runNow(row)">执行</el-button>
          <el-button v-if="row.active" size="small" @click="openEdit(row)">编辑</el-button>
          <el-button v-if="row.active" size="small" type="warning" plain @click="toggleArchive(row)">归档</el-button>
          <el-button v-else size="small" type="success" plain @click="toggleArchive(row)">恢复</el-button>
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

    <!-- 创建/编辑 -->
    <el-dialog v-model="dialogVisible" :title="editingId ? '编辑备份任务' : '新建备份任务'" width="620px" destroy-on-close>
      <el-form label-width="120px">
        <el-form-item label="任务名称" required>
          <el-input v-model="form.name" maxlength="50" placeholder="如：每日全站备份" />
        </el-form-item>
        <el-form-item label="触发规则" required>
          <el-radio-group v-model="form.triggerType">
            <el-radio-button value="once">单次</el-radio-button>
            <el-radio-button value="daily">每天</el-radio-button>
            <el-radio-button value="weekly">每周</el-radio-button>
            <el-radio-button value="monthly">每月</el-radio-button>
            <el-radio-button value="yearly">每年</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="form.triggerType === 'once'" label="触发时间" required>
          <el-date-picker v-model="form.onceAt" type="datetime" value-format="YYYY-MM-DDTHH:mm:ss" style="width: 100%" />
        </el-form-item>
        <template v-else>
          <el-form-item label="触发时刻" required>
            <el-time-picker v-model="form.runTime" format="HH:mm" value-format="HH:mm" placeholder="HH:mm" style="width: 120px" />
          </el-form-item>
          <el-form-item v-if="form.triggerType === 'weekly'" label="星期" required>
            <el-select v-model="form.weekday" style="width: 120px">
              <el-option v-for="(w, i) in weekLabels" :key="i" :label="`周${w}`" :value="i" />
            </el-select>
          </el-form-item>
          <el-form-item v-if="['monthly', 'yearly'].includes(form.triggerType)" label="日期" required>
            <el-input-number v-model="form.dayOfMonth" :min="1" :max="31" />
            <span class="field-hint" style="margin-left: 8px">超出当月天数时按当月最后一天触发</span>
          </el-form-item>
          <el-form-item v-if="form.triggerType === 'yearly'" label="月份" required>
            <el-select v-model="form.month" style="width: 120px">
              <el-option v-for="m in 12" :key="m" :label="`${m} 月`" :value="m" />
            </el-select>
          </el-form-item>
        </template>

        <el-divider content-position="left">备份内容</el-divider>
        <el-form-item label="备份范围" required>
          <el-select v-model="form.backupScope" style="width: 100%" @change="refreshDatasets">
            <el-option value="all" label="全站（组织+用户+公共+存档）" />
            <el-option value="org" label="指定组织" />
            <el-option value="users" label="系统用户" />
            <el-option value="public" label="公共统计" />
            <el-option value="archive" label="存档数据" />
          </el-select>
        </el-form-item>
        <el-form-item v-if="form.backupScope === 'org'" label="目标组织" required>
          <el-select v-model="form.backupOrgId" filterable placeholder="选择组织" style="width: 100%">
            <el-option v-for="o in orgs" :key="o.id" :value="o.id" :label="o.name" />
          </el-select>
        </el-form-item>
        <el-form-item label="文件格式" required>
          <el-radio-group v-model="form.backupFormat">
            <el-radio-button value="xlsx">XLSX（多表）</el-radio-button>
            <el-radio-button value="json">JSON（全量）</el-radio-button>
            <el-radio-button value="csv">CSV（单表）</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="form.backupFormat === 'csv'" label="数据集" required>
          <el-select v-model="form.backupDataset" style="width: 100%">
            <el-option v-for="d in datasetOptions" :key="d.value" :value="d.value" :label="d.label" />
          </el-select>
        </el-form-item>
        <el-form-item label="收件范围">
          <el-radio-group v-model="form.backupTargetScope">
            <el-radio-button value="system">系统邮箱</el-radio-button>
            <el-radio-button value="both">系统+组织邮箱</el-radio-button>
          </el-radio-group>
          <div class="field-hint">发送到「邮件投递」中订阅了「定时备份」的邮箱；本页任务无组织归属，组织邮箱仅在备份范围为指定组织且收件范围为“系统+组织”时收到</div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitForm">保存</el-button>
      </template>
    </el-dialog>

    <!-- 执行记录抽屉 -->
    <el-drawer v-model="runsVisible" :title="`执行记录 - ${runsTask?.name ?? ''}`" size="560px">
      <el-table :data="runs" v-loading="runsLoading" border size="small">
        <el-table-column label="计划触发" width="165">
          <template #default="{ row }"><span class="td-muted">{{ fmtTime(row.scheduledAt) }}</span></template>
        </el-table-column>
        <el-table-column label="实际执行" width="165">
          <template #default="{ row }"><span class="td-muted">{{ fmtTime(row.executedAt) }}</span></template>
        </el-table-column>
        <el-table-column label="结果" min-width="180">
          <template #default="{ row }">
            <el-tag size="small" :type="row.result === 'success' ? 'success' : 'danger'" effect="light">
              {{ row.result === "success" ? "成功" : "失败" }}
            </el-tag>
            <div class="run-detail">{{ runDetailText(row) }}</div>
          </template>
        </el-table-column>
      </el-table>
      <div class="pager">
        <el-pagination
          layout="total, prev, pager, next" small
          :total="runsTotal" :page-size="20"
          v-model:current-page="runsPage" @current-change="loadRuns"
        />
      </div>
    </el-drawer>
  </div>
</template>

<style scoped>
.sys-tasks { display: flex; flex-direction: column; gap: 12px; }
.toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.toolbar-space { flex: 1; }
.pager { display: flex; justify-content: flex-end; margin-top: 10px; }
.td-muted { color: var(--el-text-color-secondary); font-size: 12px; }
.action-text { font-size: 12px; color: var(--el-text-color-secondary); margin-left: 6px; }
.field-hint { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.4; margin-top: 2px; }
.run-detail { font-size: 12px; color: var(--el-text-color-secondary); margin-top: 4px; word-break: break-all; }
</style>
