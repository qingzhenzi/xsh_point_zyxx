<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { CaretRight, Document, Plus, Refresh } from "@element-plus/icons-vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { orgApi, type GroupPreset, type PointTemplate, type ScheduledTask, type ScheduledTaskRun, type TimeSlot, type WorkTemplate } from "@/api";
import MemberPoolSelect, { type PoolItem } from "./MemberPoolSelect.vue";

const props = defineProps<{ orgId: string }>();

/* ---------- 列表 ---------- */
const list = ref<ScheduledTask[]>([]);
const total = ref(0);
const loading = ref(false);
const query = reactive({ page: 1, pageSize: 20, type: "" as "" | "active" | "archive" });

async function load() {
  loading.value = true;
  try {
    const data = await orgApi.scheduleTask.list(props.orgId, {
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

defineExpose({ reload: load });

function fmtTime(d?: string | null) {
  return d ? new Date(d).toLocaleString("zh-CN", { hour12: false }) : "-";
}

/** 存储的 UTC 瞬时 → 日期选择器用的本地时间串（直接 slice 会展示成 UTC，相差时区） */
function toLocalInput(d?: string | null) {
  if (!d) return "";
  const dt = new Date(d);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
}

const weekLabels = ["日", "一", "二", "三", "四", "五", "六"];

function triggerText(t: ScheduledTask) {
  switch (t.triggerType) {
    case "once": return `一次性 · ${fmtTime(t.onceAt)}`;
    case "daily": return `每天 ${t.runTime}`;
    case "weekly": return `每周${weekLabels[t.weekday ?? 0]} ${t.runTime}`;
    case "monthly": return `每月 ${t.dayOfMonth} 日 ${t.runTime}`;
    case "yearly": return `每年 ${t.month} 月 ${t.dayOfMonth} 日 ${t.runTime}`;
    case "member_created": return "新成员加入时（条件）";
    default: return t.triggerType;
  }
}

function actionText(t: ScheduledTask) {
  if (t.actionType === "backup") {
    const scopeLabel: Record<string, string> = { all: "全站", org: "本组织", users: "系统用户", public: "公共统计", archive: "存档数据" };
    const fmtLabel: Record<string, string> = { xlsx: "XLSX", json: "JSON", csv: "CSV" };
    return `备份 ${scopeLabel[t.backupScope ?? "org"]} → ${fmtLabel[t.backupFormat ?? "xlsx"]} 邮件`;
  }
  if (t.actionType === "schedule") return `建日程「${t.title ?? "-"}」`;
  if (t.actionType === "backup") return desc;
  const actual = t.point != null ? ` · 实际 ${t.point} 分` : "";
  return `发积分「${t.pointTemplate?.name ?? "-"}」${actual}`;
}

function targetText(t: ScheduledTask) {
  if (t.triggerType === "member_created") return "新加入的成员";
  if (t.targets?.length) {
    const members = t.targets.filter((x) => x.kind === "member");
    const groups2 = t.targets.filter((x) => x.kind === "group");
    const parts: string[] = [];
    if (members.length) parts.push(members.length > 3 ? `${members.length} 名成员` : members.map((x) => x.orgMember?.name ?? "成员").join("、"));
    if (groups2.length) parts.push(`组：${groups2.map((x) => x.group?.name ?? "-").join("、")}（动态）`);
    return parts.join(" + ");
  }
  if (t.targetType === "user") return t.targetUser?.name ?? "指定成员";
  if (t.targetType === "group") return `组：${t.targetGroup?.name ?? "-"}`;
  return "全体成员";
}

/* ---------- 基础选项 ---------- */
const timeSlots = ref<TimeSlot[]>([]);
const templates = ref<PointTemplate[]>([]);

/** 发分任务所选模板的分数约束（实际分输入范围；未选模板 = 不限） */
const issueRange = computed(() => {
  const t = templates.value.find((x) => x.id === form.pointTemplateId);
  if (!t) return null;
  if (t.minPoint == null && t.maxPoint == null) return { fixed: true, lo: t.point, hi: t.point, def: t.point };
  const lo = Math.min(t.minPoint ?? t.point, t.maxPoint ?? t.point);
  const hi = Math.max(t.minPoint ?? t.point, t.maxPoint ?? t.point);
  return { fixed: false, lo, hi, def: t.point >= lo && t.point <= hi ? t.point : lo };
});
const issueRangeHint = computed(() => {
  if (!issueRange.value) return "留空 = 模板默认分";
  return issueRange.value.fixed
    ? `固定分模板，实际分需为 ${issueRange.value.def} 分或留空`
    : `范围 ${issueRange.value.lo}~${issueRange.value.hi}，留空 = 默认 ${issueRange.value.def} 分`;
});
const works = ref<WorkTemplate[]>([]);
const groups = ref<GroupPreset[]>([]);
/** 代打卡人选项（schedule 动作；kind=member 拉取，含已授权成员名） */
const memberOptions = ref<{ id: string; name: string; description?: string | null }[]>([]);

async function loadOptions() {
  const [slots, tpls, wk, gs, ms] = await Promise.all([
    orgApi.listTimeSlots(props.orgId, { page: 1, pageSize: 100 }).catch(() => null),
    orgApi.listTemplates(props.orgId, { page: 1, pageSize: 100 }).catch(() => null),
    orgApi.listWorks(props.orgId, { page: 1, pageSize: 100 }).catch(() => null),
    orgApi.listGroups(props.orgId, { page: 1, pageSize: 100 }).catch(() => null),
    orgApi.scheduleTargets(props.orgId, { kind: "member", page: 1, pageSize: 200 }).catch(() => null),
  ]);
  timeSlots.value = slots?.list ?? [];
  templates.value = tpls?.list ?? [];
  works.value = wk?.list ?? [];
  groups.value = gs?.list ?? [];
  memberOptions.value = ms?.list ?? [];
}

function slotLabel(s: TimeSlot) {
  return s.startTime && s.endTime ? `${s.name}（${s.startTime}~${s.endTime}）` : s.name;
}

/* ---------- 创建/编辑 ---------- */
const dialogVisible = ref(false);
const saving = ref(false);
const editingId = ref<string | null>(null);
const form = reactive({
  name: "",
  triggerType: "daily" as "once" | "daily" | "weekly" | "monthly" | "yearly" | "member_created",
  runTime: "09:00",
  weekday: 1,
  dayOfMonth: 1,
  month: 1,
  onceAt: "",
  actionType: "schedule" as "schedule" | "point" | "backup",
  // 邮件备份（actionType=backup）：组织级仅本组织/存档/公共
  backupScope: "org" as "org" | "archive" | "public",
  backupFormat: "xlsx" as "xlsx" | "json" | "csv",
  backupDataset: "point_logs",
  backupTargetScope: "org" as "org" | "both" | "system",
  targetAll: false,
  title: "",
  content: "",
  timeSlotIds: [] as string[],
  workTemplateId: "",
  pointTemplateId: "",
  failPointTemplateId: "",
  /** 发分任务实际分（空 = 模板默认分） */
  point: undefined as number | undefined,
  expireHours: undefined as number | undefined,
  /** 代打卡人（schedule 动作：触发生成的日程统一写入的授权） */
  proxyMemberIds: [] as string[],
});
const targetPool = ref<PoolItem[]>([]);

function openCreate() {
  editingId.value = null;
  targetPool.value = [];
  Object.assign(form, {
    name: "", triggerType: "daily", runTime: "09:00", weekday: 1, dayOfMonth: 1, month: 1, onceAt: "",
    actionType: "schedule", targetAll: false,
    backupScope: "org", backupFormat: "xlsx", backupDataset: "point_logs", backupTargetScope: "org",
    title: "", content: "", timeSlotIds: [] as string[], workTemplateId: "", pointTemplateId: "", failPointTemplateId: "", point: undefined, expireHours: undefined, proxyMemberIds: [] as string[],
  });
  dialogVisible.value = true;
}

function openEdit(row: ScheduledTask) {
  editingId.value = row.id;
  // 多目标池回填；旧任务（无 targets）回落到单目标字段展示
  if (row.targets?.length) {
    targetPool.value = row.targets.map((t) =>
      t.kind === "member"
        ? { key: `member:${t.orgMemberId}`, kind: "member" as const, orgMemberId: t.orgMemberId!, name: t.orgMember?.name ?? t.orgMemberId!, overrides: t.workTemplateId || t.pointTemplateId || t.failPointTemplateId ? { workTemplateId: t.workTemplateId ?? undefined, pointTemplateId: t.pointTemplateId ?? undefined, failPointTemplateId: t.failPointTemplateId ?? undefined } : undefined }
        : { key: `group:${t.groupId}`, kind: "group" as const, groupId: t.groupId!, name: t.group?.name ?? t.groupId! }
    );
  } else {
    // 旧单目标任务回填：user → 成员节点；group → 组动态节点（语义等价，保存后迁移为 targets）；all → 勾选全体
    targetPool.value =
      row.targetType === "user" && row.targetUserId
        ? [{ key: `member:${row.targetUserId}`, kind: "member", orgMemberId: row.targetUserId, name: row.targetUser?.name ?? row.targetUserId }]
        : row.targetType === "group" && row.targetGroupId
          ? [{ key: `group:${row.targetGroupId}`, kind: "group", groupId: row.targetGroupId, name: row.targetGroup?.name ?? row.targetGroupId }]
          : [];
  }
  Object.assign(form, {
    name: row.name,
    triggerType: row.triggerType,
    runTime: row.runTime ?? "09:00",
    weekday: row.weekday ?? 1,
    dayOfMonth: row.dayOfMonth ?? 1,
    month: row.month ?? 1,
    onceAt: toLocalInput(row.onceAt),
    actionType: row.actionType,
    backupScope: (row.backupScope as "org" | "archive" | "public") ?? "org",
    backupFormat: (row.backupFormat as "xlsx" | "json" | "csv") ?? "xlsx",
    backupDataset: row.backupDataset ?? "point_logs",
    backupTargetScope: (row.backupTargetScope as "org" | "both" | "system") ?? "org",
    targetAll: !row.targets?.length && row.targetType === "all" && row.triggerType !== "member_created" && row.actionType !== "backup",
    title: row.title ?? "",
    content: row.content ?? "",
    timeSlotIds: (row.slots ?? []).map((s) => s.timeSlotId),
    workTemplateId: row.workTemplateId ?? "",
    pointTemplateId: row.pointTemplateId ?? "",
    failPointTemplateId: row.failPointTemplateId ?? "",
    point: row.point ?? undefined,
    expireHours: row.expireHours ?? undefined,
    proxyMemberIds: row.proxyMemberIds ?? [],
  });
  // 已授权但不在选项内的成员（超出拉取页或已归档）合入，避免回显成 id
  const extra = (row.proxySubmitters ?? []).filter((p) => !memberOptions.value.some((m) => m.id === p.id));
  if (extra.length) memberOptions.value = [...extra, ...memberOptions.value];
  dialogVisible.value = true;
}

function buildPayload() {
  // 备份任务：无目标池/日程/积分字段，组织级只能备本组织
  if (form.actionType === "backup") {
    return {
      orgId: props.orgId,
      name: form.name.trim(),
      triggerType: form.triggerType === "member_created" ? "daily" : form.triggerType,
      runTime: form.triggerType !== "once" ? form.runTime : null,
      weekday: form.triggerType === "weekly" ? form.weekday : null,
      dayOfMonth: ["monthly", "yearly"].includes(form.triggerType) ? form.dayOfMonth : null,
      month: form.triggerType === "yearly" ? form.month : null,
      onceAt: form.triggerType === "once" && form.onceAt ? new Date(form.onceAt).toISOString() : null,
      actionType: "backup" as const,
      backupScope: form.backupScope,
      backupOrgId: form.backupScope === "org" ? props.orgId : null,
      backupFormat: form.backupFormat,
      backupDataset: form.backupFormat === "csv" ? form.backupDataset : null,
      backupTargetScope: form.backupTargetScope,
    };
  }
  // 条件任务（member_created）：无时间配置，目标 = 触发时新加入的成员，无需提交目标
  const isEvent = form.triggerType === "member_created";
  return {
    orgId: props.orgId,
    name: form.name.trim(),
    triggerType: form.triggerType,
    runTime: !isEvent && form.triggerType !== "once" ? form.runTime : null,
    weekday: form.triggerType === "weekly" ? form.weekday : null,
    dayOfMonth: ["monthly", "yearly"].includes(form.triggerType) ? form.dayOfMonth : null,
    month: form.triggerType === "yearly" ? form.month : null,
    onceAt: form.triggerType === "once" && form.onceAt ? new Date(form.onceAt).toISOString() : null,
    actionType: form.actionType,
    ...(isEvent
      ? {}
      : form.targetAll
        ? { targetType: "all" as const }
        : { targets: targetPool.value.map((p) => ({
            kind: p.kind,
            orgMemberId: p.kind === "member" ? p.orgMemberId ?? null : null,
            groupId: p.kind === "group" ? p.groupId ?? null : null,
            workTemplateId: p.overrides?.workTemplateId || null,
            pointTemplateId: p.overrides?.pointTemplateId || null,
            failPointTemplateId: p.overrides?.failPointTemplateId || null,
          })) }),
    title: form.actionType === "schedule" ? form.title || null : null,
    content: form.actionType === "schedule" ? form.content || null : null,
    timeSlotIds: form.actionType === "schedule" ? form.timeSlotIds : null,
    workTemplateId: form.actionType === "schedule" ? form.workTemplateId || null : null,
    pointTemplateId: form.pointTemplateId || null,
    failPointTemplateId: form.actionType === "schedule" ? form.failPointTemplateId || null : null,
    point: form.actionType === "point" ? form.point ?? null : null,
    expireHours: form.actionType === "schedule" ? form.expireHours ?? null : null,
    proxyMemberIds: form.actionType === "schedule" ? form.proxyMemberIds : null,
  };
}

function validateForm(): string | null {
  if (!form.name.trim()) return "请输入任务名称";
  if (form.triggerType === "member_created") {
    // 条件任务：无时间/目标配置
    if (form.actionType === "schedule" && !form.title.trim()) return "请填写生成的日程标题";
    if (form.actionType === "point" && !form.pointTemplateId) return "请选择积分模板";
    return null;
  }
  if (form.triggerType === "once" && !form.onceAt) return "请选择触发时间";
  if (form.actionType === "backup") {
    if (form.backupFormat === "csv" && !form.backupDataset) return "CSV 格式请选择数据集";
    return null;
  }
  if (form.actionType === "schedule" && !form.title.trim()) return "请填写生成的日程标题";
  if (form.actionType === "point" && !form.pointTemplateId) return "请选择积分模板";
  if (!form.targetAll && !targetPool.value.length) return "请选择目标成员/组或勾选全体成员";
  return null;
}

async function submitForm() {
  const err = validateForm();
  if (err) return ElMessage.warning(err);
  saving.value = true;
  try {
    if (editingId.value) {
      const { orgId: _o, ...payload } = buildPayload();
      await orgApi.scheduleTask.update(editingId.value, payload);
      ElMessage.success("已保存");
    } else {
      await orgApi.scheduleTask.create(buildPayload());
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
    await orgApi.scheduleTask.archive(row.id, !toArchive, archiveReason);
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
    const { run } = await orgApi.scheduleTask.runNow(row.id);
    if (run.result === "success") {
      const d = run.detail ?? {};
      ElMessage.success(
        d.action === "schedule"
          ? `已创建 ${d.created ?? 0} 条日程`
          : d.action === "backup"
            ? `备份已入队：${d.recipients ?? 0} 个邮箱 · ${(d.filename as string) ?? ""}`
            : `已为 ${d.issued ?? 0}/${d.total ?? 0} 人发放积分`
      );
    } else {
      const errs = run.detail?.errors?.length ? `：${run.detail.errors[0]}` : `：${run.detail?.error ?? "未知错误"}`;
      ElMessage.error(`执行失败${errs}`);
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
const runsArchived = ref(false);

async function openRuns(row: ScheduledTask) {
  runsTask.value = row;
  runsVisible.value = true;
  runsArchived.value = false;
  await loadRuns();
}

async function loadRuns() {
  if (!runsTask.value) return;
  runsLoading.value = true;
  try {
    const data = await orgApi.scheduleTask.runs(runsTask.value.id, {
      page: runsPage.value,
      pageSize: 20,
      active: (runsArchived.value ? "false" : undefined) as string | undefined,
    });
    runs.value = data.list;
    runsTotal.value = data.total;
  } finally {
    runsLoading.value = false;
  }
}

async function toggleRunArchive(run: ScheduledTaskRun) {
  const toArchive = run.active;
  let archiveReason: string | undefined;
  if (toArchive) {
    try {
      const { value } = await ElMessageBox.prompt("请填写归档原因：", "归档执行记录", {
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
    await orgApi.scheduleTask.archiveRun(runsTask.value!.id, run.id, !toArchive, archiveReason);
    ElMessage.success(toArchive ? "已归档" : "已恢复");
    loadRuns();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  }
}

function runDetailText(run: ScheduledTaskRun) {
  const d = run.detail;
  if (!d) return "-";
  const prefix = d.trigger === "member_created" && d.memberName ? `新成员「${d.memberName}」加入：` : "";
  if (d.action === "schedule") return `${prefix}创建日程 ${d.created ?? 0} 条`;
  if (d.action === "backup") {
    if (run.result === "success") return `备份已入队 ${d.recipients ?? 0} 个邮箱 · ${(d.filename as string) ?? ""}`;
    return d.error ?? "备份失败";
  }
  if (d.action === "point") {
    let s = `${prefix}发放 ${d.issued ?? 0}/${d.total ?? 0} 人`;
    if (d.errors?.length) s += `，失败：${d.errors.join("；")}`;
    return s;
  }
  return d.error ? `${prefix}${d.error}` : "-";
}

onMounted(async () => {
  await loadOptions();
  load();
});
</script>

<template>
  <div class="org-tasks">
    <div class="toolbar">
      <el-radio-group v-model="query.type" @change="() => { query.page = 1; load(); }">
        <el-radio-button value="">正常</el-radio-button>
        <el-radio-button value="archive">归档</el-radio-button>
      </el-radio-group>
      <div class="toolbar-space" />
      <el-button :icon="Refresh" @click="load" />
      <el-button type="primary" :icon="Plus" @click="openCreate">新建任务</el-button>
    </div>

    <el-table :data="list" v-loading="loading" border stripe>
      <el-table-column label="任务名称" min-width="150" show-overflow-tooltip>
        <template #default="{ row }">{{ row.name }}</template>
      </el-table-column>
      <el-table-column label="触发规则" width="180">
        <template #default="{ row }">
          <span class="trigger-text">{{ triggerText(row) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="动作" min-width="160" show-overflow-tooltip>
        <template #default="{ row }">
          <el-tag size="small" :type="row.actionType === 'schedule' ? 'primary' : row.actionType === 'backup' ? 'warning' : 'success'" effect="plain">
            {{ row.actionType === "schedule" ? "创建日程" : row.actionType === "backup" ? "邮件备份" : "发放积分" }}
          </el-tag>
          <span class="action-text">{{ actionText(row) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="目标" width="130">
        <template #default="{ row }">{{ targetText(row) }}</template>
      </el-table-column>
      <el-table-column label="下次触发" width="170">
        <template #default="{ row }">
          <span v-if="row.triggerType === 'member_created'" class="trigger-text">事件触发</span>
          <span v-else class="td-muted">{{ fmtTime(row.nextRunAt) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="90">
        <template #default="{ row }">
          <el-tag :type="row.active ? 'success' : 'info'" size="small" effect="light">{{ row.active ? "启用" : "归档" }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="执行次数" width="90" align="center">
        <template #default="{ row }"><span class="td-muted">{{ row._count?.runs ?? 0 }}</span></template>
      </el-table-column>
      <el-table-column label="操作" width="270" fixed="right">
        <template #default="{ row }">
          <el-button size="small" type="primary" plain :icon="Document" @click="openRuns(row)">记录</el-button>
          <el-button
            v-if="row.active && row.triggerType !== 'member_created'" size="small" type="success" plain :icon="CaretRight"
            :loading="runningId === row.id" @click="runNow(row)"
          >执行</el-button>
          <el-button
            v-else-if="row.active && row.triggerType === 'member_created'" size="small" type="success" plain
            :disabled="true" :title="'条件任务由新成员加入事件自动触发'"
          >执行</el-button>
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

    <!-- 创建/编辑任务 -->
    <el-dialog v-model="dialogVisible" :title="editingId ? '编辑任务' : '新建任务'" width="680px" destroy-on-close>
      <el-form label-width="120px">
        <el-form-item label="任务名称" required>
          <el-input v-model="form.name" maxlength="50" placeholder="如：每日值班提醒" />
        </el-form-item>
        <el-form-item label="触发规则" required>
          <el-radio-group v-model="form.triggerType">
            <el-radio-button value="once">单次</el-radio-button>
            <el-radio-button value="daily">每天</el-radio-button>
            <el-radio-button value="weekly">每周</el-radio-button>
            <el-radio-button value="monthly">每月</el-radio-button>
            <el-radio-button value="yearly">每年</el-radio-button>
            <el-radio-button value="member_created">新成员加入</el-radio-button>
          </el-radio-group>
          <div v-if="form.triggerType === 'member_created'" class="field-hint">
            条件任务：每当有新成员加入组织（含批量添加）时自动执行一次，目标为该新成员，无需选择时间与目标。
          </div>
        </el-form-item>
        <el-form-item v-if="form.triggerType === 'once'" label="触发时间" required>
          <el-date-picker v-model="form.onceAt" type="datetime" value-format="YYYY-MM-DDTHH:mm:ss" style="width: 100%" />
        </el-form-item>
        <template v-else-if="form.triggerType !== 'member_created'">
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
        <el-form-item label="动作" required>
          <el-radio-group v-model="form.actionType">
            <el-radio-button value="schedule">创建日程</el-radio-button>
            <el-radio-button value="point">发放积分</el-radio-button>
            <el-radio-button value="backup">邮件备份</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="form.triggerType !== 'member_created' && form.actionType !== 'backup'" label="目标" required>
          <div style="width: 100%">
            <el-checkbox v-model="form.targetAll">全体成员（执行时取当时启用的成员）</el-checkbox>
            <MemberPoolSelect
              v-if="!form.targetAll"
              v-model="targetPool"
              :org-id="orgId"
              mode="dynamic"
              placeholder="搜索成员或组加入名单（组在执行时动态展开）"
              :works="works"
              :templates="templates"
              style="margin-top: 6px"
            />
            <div v-if="!form.targetAll" class="field-hint" style="margin-top: 4px">选成员/组混选；点 tag 上的齿轮可为该成员单独指定模板（留空跟随全局）</div>
          </div>
        </el-form-item>
        <el-form-item v-else label="目标">
          <el-text size="small" type="info">新加入的成员（自动，无需选择）</el-text>
        </el-form-item>

        <template v-if="form.actionType === 'backup'">
          <el-divider content-position="left">备份内容</el-divider>
          <el-form-item label="备份范围" required>
            <el-select v-model="form.backupScope" style="width: 100%">
              <el-option value="org" label="本组织（成员、日程、积分流水等）" />
              <el-option value="archive" label="存档数据（归档的成员/流水等）" />
              <el-option value="public" label="公共统计（公示排行等）" />
            </el-select>
            <div class="field-hint">组织任务不可备份全站数据；全站备份请由超管在「系统设置 → 系统任务」中配置</div>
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
              <el-option value="org_info" label="组织信息" />
              <el-option value="members" label="成员" />
              <el-option value="org_users" label="组织用户" />
              <el-option value="time_slots" label="时段" />
              <el-option value="point_templates" label="积分模板" />
              <el-option value="work_templates" label="工作模板" />
              <el-option value="groups" label="分组" />
              <el-option value="group_members" label="组成员" />
              <el-option value="point_logs" label="积分流水" />
              <el-option value="schedules" label="日程" />
              <el-option value="schedule_events" label="日程事件" />
              <el-option value="change_requests" label="日程申请" />
              <el-option value="notices" label="公告" />
            </el-select>
          </el-form-item>
          <el-form-item label="收件邮箱">
            <el-radio-group v-model="form.backupTargetScope">
              <el-radio-button value="org">组织邮箱</el-radio-button>
              <el-radio-button value="both">系统+组织邮箱</el-radio-button>
            </el-radio-group>
            <div class="field-hint">发送到「邮件投递」页签中订阅了「定时备份」的邮箱（无需是系统用户）</div>
          </el-form-item>
        </template>
        <template v-else-if="form.actionType === 'schedule'">
          <el-divider content-position="left">生成的日程内容</el-divider>
          <el-form-item label="日程标题" required>
            <el-input v-model="form.title" maxlength="100" />
          </el-form-item>
          <el-form-item label="日程内容">
            <el-input v-model="form.content" type="textarea" :rows="2" maxlength="2000" />
          </el-form-item>
          <el-form-item label="时段">
            <el-select
              v-model="form.timeSlotIds"
              multiple
              filterable
              collapse-tags
              collapse-tags-tooltip
              placeholder="时段（可选多个；每个时段独立发奖励/负奖励一次）"
              style="width: 100%"
            >
              <el-option v-for="s in timeSlots" :key="s.id" :label="slotLabel(s)" :value="s.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="工作模板">
            <el-select v-model="form.workTemplateId" clearable filterable style="width: 100%">
              <el-option v-for="w in works" :key="w.id" :label="w.name" :value="w.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="完成奖励">
            <el-select v-model="form.pointTemplateId" clearable filterable style="width: 100%">
              <el-option v-for="t in templates" :key="t.id" :label="`${t.name}（${t.point}分）`" :value="t.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="失败触发">
            <el-select v-model="form.failPointTemplateId" clearable filterable style="width: 100%">
              <el-option v-for="t in templates" :key="t.id" :label="`${t.name}（${t.point}分）`" :value="t.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="过期时长">
            <el-input-number v-model="form.expireHours" :min="1" :max="8760" placeholder="小时" />
            <span class="field-hint" style="margin-left: 8px">触发后 N 小时过期（选填）</span>
          </el-form-item>
          <el-form-item label="代打卡人">
            <el-select v-model="form.proxyMemberIds" multiple filterable clearable collapse-tags collapse-tags-tooltip placeholder="可选，多个成员可代任意目标提交打卡" style="width: 100%">
              <el-option v-for="m in memberOptions" :key="m.id" :label="m.name" :value="m.id" />
            </el-select>
            <span class="field-hint" style="display: block; width: 100%">任务触发生成的日程，被授权成员可在移动端「我代打卡」中代任意目标成员提交（写入独立审计）</span>
          </el-form-item>
        </template>
        <template v-else>
          <el-divider content-position="left">发放设置</el-divider>
          <el-form-item label="积分模板" required>
            <el-select v-model="form.pointTemplateId" filterable style="width: 100%">
              <el-option v-for="t in templates" :key="t.id" :label="`${t.name}（${t.point}分）`" :value="t.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="实际分">
            <el-input-number
              v-model="form.point"
              :min="issueRange?.lo"
              :max="issueRange?.hi"
              placeholder="模板默认分"
            />
            <span class="field-hint" style="margin-left: 8px">{{ issueRangeHint }}</span>
          </el-form-item>
        </template>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitForm">保存</el-button>
      </template>
    </el-dialog>

    <!-- 执行记录抽屉 -->
    <el-drawer v-model="runsVisible" :title="`执行记录 - ${runsTask?.name ?? ''}`" size="560px">
      <div class="runs-toolbar">
        <el-radio-group v-model="runsArchived" size="small" @change="() => { runsPage = 1; loadRuns(); }">
          <el-radio-button :value="false">正常</el-radio-button>
          <el-radio-button :value="true">归档</el-radio-button>
        </el-radio-group>
        <el-button size="small" :icon="Refresh" @click="loadRuns" />
      </div>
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
        <el-table-column label="操作" width="90" fixed="right">
          <template #default="{ row }">
            <el-button v-if="row.active" size="small" type="warning" plain @click="toggleRunArchive(row)">归档</el-button>
            <el-button v-else size="small" type="success" plain @click="toggleRunArchive(row)">恢复</el-button>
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
.org-tasks { display: flex; flex-direction: column; gap: 12px; }
.toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.toolbar-space { flex: 1; }
.pager { display: flex; justify-content: flex-end; margin-top: 10px; }
.td-muted { color: var(--el-text-color-secondary); font-size: 12px; }
.trigger-text { font-size: 13px; }
.action-text { font-size: 12px; color: var(--el-text-color-secondary); margin-left: 6px; }
.field-hint { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.4; margin-top: 2px; }
.runs-toolbar { display: flex; justify-content: space-between; margin-bottom: 10px; }
.run-detail { font-size: 12px; color: var(--el-text-color-secondary); margin-top: 4px; word-break: break-all; }
</style>
