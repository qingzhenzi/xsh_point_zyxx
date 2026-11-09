<script setup lang="ts">
/** 定时任务管理：创建/编辑/立即执行/归档恢复/执行记录（对齐桌面 OrgScheduleTasks） */
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { orgApi, type ScheduledTask, type ScheduledTaskRun, type TimeSlot, type PointTemplate, type WorkTemplate, type TaskTargetInput } from "@/api";
import { useOrgCtx } from "@app/stores/orgctx";
import TargetPicker, { type PoolItem } from "@app/components/TargetPicker.vue";
import MemberMultiPicker from "@app/components/MemberMultiPicker.vue";
import PointField from "@app/components/PointField.vue";
import { useSafeBack } from "@app/composables/navigation";
import { useLatest, withRefresh } from "@app/composables/latest";

const onBack = useSafeBack();

const router = useRouter();
const ctx = useOrgCtx();

const list = ref<ScheduledTask[]>([]);
const page = ref(1);
const loading = ref(false);
const finished = ref(false);
const refreshing = ref(false);
const active = ref(true);
/** 竞态守卫：快速切「在用/已归档」或连点刷新时旧响应丢弃 */
const L = useLatest();

async function loadPage(reset = false) {
  if (!ctx.orgId) return;
  const s = L.begin();
  if (reset) {
    page.value = 1;
    finished.value = false;
  }
  loading.value = true;
  try {
    const d = await orgApi.scheduleTask.list(ctx.orgId, { page: page.value, pageSize: 20, active: active.value ? "true" : "false" });
    if (!L.is(s)) return;
    list.value = reset ? d.list : [...list.value, ...d.list];
    if (list.value.length >= d.total || d.list.length < 20) finished.value = true;
    else page.value += 1;
  } catch (e) {
    if (L.is(s)) {
      showToast(e instanceof Error ? e.message : "加载失败");
      finished.value = true;
    }
  } finally {
    if (L.is(s)) {
      loading.value = false;
      refreshing.value = false; // 下拉刷新收尾：无论成败都复位，避免一直显示"刷新中"
    }
  }
}

const slots = ref<TimeSlot[]>([]);
const templates = ref<PointTemplate[]>([]);
const works = ref<WorkTemplate[]>([]);
async function loadBase() {
  // 拉全量（含停用）：编辑旧任务时，原配置可能挂在已停用的时段/模板上，不能从选择器消失
  const [s, t, w] = await Promise.all([
    orgApi.listTimeSlots(ctx.orgId!, { page: 1, pageSize: 200 }).catch(() => ({ list: [] as TimeSlot[] })),
    orgApi.listTemplates(ctx.orgId!, { page: 1, pageSize: 200 }).catch(() => ({ list: [] as PointTemplate[] })),
    orgApi.listWorks(ctx.orgId!, { page: 1, pageSize: 200 }).catch(() => ({ list: [] as WorkTemplate[] })),
  ]);
  slots.value = s.list;
  templates.value = t.list;
  works.value = w.list;
}

const TRIGGER_TEXT: Record<string, string> = { once: "单次", daily: "每天", weekly: "每周", monthly: "每月", yearly: "每年", member_created: "新成员加入时" };
/** 备份任务不支持 member_created 条件触发（后端校验），选择器中隐藏 */
const triggerOptions = computed(() =>
  Object.entries(TRIGGER_TEXT).filter(([k]) => form.value.actionType !== "backup" || k !== "member_created")
);
/** 组织级 CSV 数据集（与桌面组织备份一致，不含用户/公共表） */
const ORG_CSV_DATASETS: { value: string; label: string }[] = [
  { value: "org_info", label: "组织信息" },
  { value: "members", label: "成员" },
  { value: "org_users", label: "组织用户" },
  { value: "time_slots", label: "时段" },
  { value: "point_templates", label: "积分模板" },
  { value: "work_templates", label: "工作模板" },
  { value: "groups", label: "分组" },
  { value: "group_members", label: "组成员" },
  { value: "point_logs", label: "积分流水" },
  { value: "schedules", label: "日程" },
  { value: "schedule_events", label: "日程事件" },
  { value: "change_requests", label: "日程申请" },
  { value: "notices", label: "公告" },
];
const BACKUP_SCOPE_TEXT: Record<string, string> = { org: "本组织", archive: "存档数据", public: "公共统计" };
const BACKUP_FMT_TEXT: Record<string, string> = { xlsx: "XLSX", json: "JSON", csv: "CSV" };
const dsLabel = (v: string) => ORG_CSV_DATASETS.find((d) => d.value === v)?.label ?? v;
const showDs = ref(false);
function onActionType(t: "schedule" | "point" | "backup") {
  form.value.actionType = t;
  // 备份任务不支持条件触发；切换到备份时回落到每天
  if (t === "backup" && form.value.triggerType === "member_created") form.value.triggerType = "daily";
}
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

function triggerDesc(t: ScheduledTask) {
  if (t.triggerType === "once") return t.onceAt ? new Date(t.onceAt).toLocaleString() : "未设置";
  if (t.triggerType === "daily") return `每天 ${t.runTime ?? "--:--"}`;
  if (t.triggerType === "weekly") return `每${WEEKDAYS[t.weekday ?? 0] ?? "周?"} ${t.runTime ?? "--:--"}`;
  if (t.triggerType === "monthly") return `每月 ${t.dayOfMonth ?? "?"} 日 ${t.runTime ?? "--:--"}`;
  if (t.triggerType === "yearly") return `每年 ${t.month ?? "?"} 月 ${t.dayOfMonth ?? "?"} 日 ${t.runTime ?? "--:--"}`;
  return "新成员加入时自动执行";
}

function triggerName(t: ScheduledTask) {
  return TRIGGER_TEXT[t.triggerType] ?? "定时";
}

/** 执行记录摘要（对齐桌面 runDetailText：schedule 类型后端不含 issued） */
function runDetailText(r: ScheduledTaskRun) {
  const d = r.detail;
  if (!d) return "—";
  const prefix = d.trigger === "member_created" && d.memberName ? `新成员「${d.memberName}」` : "";
  if (d.action === "backup") return `备份已入队 ${d.recipients ?? 0} 个邮箱 · ${(d.filename as string) ?? ""}`;
  if (d.action === "schedule") return `${prefix}创建日程 ${d.created ?? 0} 条`;
  if (d.action === "point") return `${prefix}发放积分 ${d.issued ?? 0}/${d.total ?? 0} 人`;
  if (d.trigger === "member_created") return `新成员「${d.memberName ?? ""}」自动加入目标`;
  return d.error ?? "—";
}

function targetDesc(t: ScheduledTask) {
  if (t.targets?.length) {
    return t.targets
      .map((x) => (x.kind === "member" ? (x.orgMember?.name ?? "成员") : `${x.group?.name ?? "组"}（动态）`))
      .slice(0, 4)
      .join("、") + (t.targets.length > 4 ? ` 等 ${t.targets.length} 个` : "");
  }
  if (t.targetType === "all") return "全部成员";
  if (t.targetType === "group") return t.targetGroup?.name ?? "分组";
  return t.targetUser?.name ?? "单个成员";
}

/* ---------- 创建/编辑表单 ---------- */
const showForm = ref(false);
const saving = ref(false);
const editingTask = ref<ScheduledTask | null>(null);
const form = ref({
  name: "",
  triggerType: "daily" as ScheduledTask["triggerType"],
  runTime: "08:00",
  weekday: 1,
  dayOfMonth: 1,
  month: 1,
  onceAt: "",
  actionType: "schedule" as "schedule" | "point" | "backup",
  // 邮件备份（actionType=backup）：组织级仅本组织/存档/公共，无目标池/日程/积分字段
  backupScope: "org" as "org" | "archive" | "public",
  backupFormat: "xlsx" as "xlsx" | "json" | "csv",
  backupDataset: "point_logs",
  backupTargetScope: "org" as "org" | "both" | "system",
  pool: [] as PoolItem[],
  title: "",
  content: "",
  slotIds: [] as string[],
  workTemplateId: "",
  pointTemplateId: "",
  failPointTemplateId: "",
  /** 发分任务实际分（空 = 模板默认分） */
  point: undefined as number | undefined,
  expireHours: undefined as number | undefined,
  /** 代打卡人（schedule 动作：触发生成的日程统一写入的授权） */
  proxyPool: [] as { id: string; name: string }[],
});
const showProxyPick = ref(false);

function openCreate() {
  editingTask.value = null;
  form.value = { name: "", triggerType: "daily", runTime: "08:00", weekday: 1, dayOfMonth: 1, month: 1, onceAt: "", actionType: "schedule", backupScope: "org", backupFormat: "xlsx", backupDataset: "point_logs", backupTargetScope: "org", pool: [], title: "", content: "", slotIds: [], workTemplateId: "", pointTemplateId: "", failPointTemplateId: "", point: undefined, expireHours: undefined, proxyPool: [] };
  showForm.value = true;
}

function openEdit(t: ScheduledTask) {
  editingTask.value = t;
  form.value = {
    name: t.name,
    triggerType: t.triggerType,
    runTime: t.runTime ?? "08:00",
    weekday: t.weekday ?? 1,
    dayOfMonth: t.dayOfMonth ?? 1,
    month: t.month ?? 1,
    onceAt: t.onceAt ? t.onceAt.slice(0, 16) : "",
    actionType: t.actionType,
    backupScope: (t.backupScope as "org" | "archive" | "public") ?? "org",
    backupFormat: (t.backupFormat as "xlsx" | "json" | "csv") ?? "xlsx",
    backupDataset: t.backupDataset ?? "point_logs",
    backupTargetScope: (t.backupTargetScope as "org" | "both" | "system") ?? "org",
    pool: (t.targets ?? []).map<TargetPoolItem>((x) =>
      x.kind === "member"
        ? { key: `member:${x.orgMemberId}`, kind: "member", orgMemberId: x.orgMemberId, name: x.orgMember?.name ?? "成员", overrides: { workTemplateId: x.workTemplateId ?? "", pointTemplateId: x.pointTemplateId ?? "", failPointTemplateId: x.failPointTemplateId ?? "" } }
        : { key: `group:${x.groupId}`, kind: "group", groupId: x.groupId, name: x.group?.name ?? "分组", overrides: { workTemplateId: x.workTemplateId ?? "", pointTemplateId: x.pointTemplateId ?? "", failPointTemplateId: x.failPointTemplateId ?? "" } }
    ),
    title: t.title ?? "",
    content: t.content ?? "",
    slotIds: t.slots?.map((s) => s.timeSlotId) ?? (t.timeSlotId ? [t.timeSlotId] : []),
    workTemplateId: t.workTemplateId ?? "",
    pointTemplateId: t.pointTemplateId ?? "",
    failPointTemplateId: t.failPointTemplateId ?? "",
    point: t.point ?? undefined,
    expireHours: t.expireHours ?? undefined,
    proxyPool: (t.proxySubmitters ?? []).map((p) => ({ id: p.id, name: p.name })),
  };
  showForm.value = true;
}
type TargetPoolItem = PoolItem;

const tplName = (id: string) => {
  const t = templates.value.find((x) => x.id === id);
  return t ? t.name + (t.active === false ? "（停用）" : "") : "";
};
const workName = (id: string) => {
  const w = works.value.find((x) => x.id === id);
  return w ? w.name + (w.active === false ? "（停用）" : "") : "";
};
const pickField = ref<"" | "workTemplateId" | "pointTemplateId" | "failPointTemplateId">("");
const pickOptions = computed(() => {
  if (pickField.value === "workTemplateId") return works.value.map((w) => ({ id: w.id, name: w.name + (w.active === false ? "（停用）" : "") }));
  return templates.value.map((t) => ({ id: t.id, name: t.name + (t.active === false ? "（停用）" : "") }));
});
function setTemplate(id: string) {
  if (pickField.value) form.value = { ...form.value, [pickField.value]: id };
  pickField.value = "";
}

function buildPayload() {
  const f = form.value;
  // 邮件备份任务：无目标池/日程/积分字段；组织级只能备本组织
  if (f.actionType === "backup") {
    return {
      name: f.name.trim(),
      triggerType: f.triggerType,
      runTime: f.triggerType !== "once" ? f.runTime : null,
      weekday: f.triggerType === "weekly" ? f.weekday : null,
      dayOfMonth: ["monthly", "yearly"].includes(f.triggerType) ? f.dayOfMonth : null,
      month: f.triggerType === "yearly" ? f.month : null,
      onceAt: f.triggerType === "once" && f.onceAt ? new Date(f.onceAt).toISOString() : null,
      actionType: "backup" as const,
      backupScope: f.backupScope,
      backupOrgId: f.backupScope === "org" ? ctx.orgId : null,
      backupFormat: f.backupFormat,
      backupDataset: f.backupFormat === "csv" ? f.backupDataset : null,
      backupTargetScope: f.backupTargetScope,
    };
  }
  const targets: TaskTargetInput[] = f.pool.map((p) => ({
    kind: p.kind,
    orgMemberId: p.orgMemberId ?? undefined,
    groupId: p.groupId ?? undefined,
    ...(p.overrides && Object.values(p.overrides).some((v) => v) && {
      workTemplateId: p.overrides.workTemplateId || null,
      pointTemplateId: p.overrides.pointTemplateId || null,
      failPointTemplateId: p.overrides.failPointTemplateId || null,
    }),
  }));
  const base = {
    name: f.name.trim(),
    triggerType: f.triggerType,
    runTime: ["daily", "weekly", "monthly", "yearly"].includes(f.triggerType) ? f.runTime : null,
    weekday: f.triggerType === "weekly" ? f.weekday : null,
    dayOfMonth: ["monthly", "yearly"].includes(f.triggerType) ? f.dayOfMonth : null,
    month: f.triggerType === "yearly" ? f.month : null,
    onceAt: f.triggerType === "once" ? new Date(f.onceAt).toISOString() : null,
    actionType: f.actionType,
    ...(targets.length ? { targets } : {}),
    ...(f.actionType === "schedule" && {
      title: f.title.trim() || f.name.trim(),
      content: f.content.trim() || null,
      timeSlotIds: f.slotIds,
      expireHours: f.expireHours ?? null,
      // 始终传（空数组 = 清空），避免编辑时删光授权不生效
      proxyMemberIds: f.proxyPool.map((p) => p.id),
    }),
    workTemplateId: f.workTemplateId || null,
    pointTemplateId: f.pointTemplateId || null,
    failPointTemplateId: f.failPointTemplateId || null,
    ...(f.actionType === "point" && { point: f.point ?? null }),
  };
  return base;
}

async function saveForm() {
  const f = form.value;
  if (!f.name.trim()) return showToast("请输入任务名称");
  if (f.triggerType === "once" && !f.onceAt) return showToast("请设置执行时间");
  if (f.actionType === "backup") {
    if (f.backupFormat === "csv" && !f.backupDataset) return showToast("CSV 格式请选择数据集");
  } else {
    if (f.actionType === "schedule") {
      if (!f.slotIds.length) return showToast("日程任务需至少选择一个时段");
      if (!f.pool.length) return showToast("请选择目标");
    }
  }
  saving.value = true;
  try {
    if (editingTask.value) await orgApi.scheduleTask.update(editingTask.value.id, buildPayload());
    else await orgApi.scheduleTask.create({ orgId: ctx.orgId!, ...buildPayload() });
    navigator.vibrate?.(20);
    showToast({ type: "success", message: editingTask.value ? "已保存" : "已创建" });
    showForm.value = false;
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    saving.value = false;
  }
}

/* ---------- 立即执行 / 归档 ---------- */
async function runNow(t: ScheduledTask) {
  try {
    await showConfirmDialog({ title: "立即执行", message: `手动执行「${t.name}」？将按规则立即创建日程/发放积分` });
  } catch {
    return;
  }
  try {
    await orgApi.scheduleTask.runNow(t.id);
    navigator.vibrate?.(20);
    showToast({ type: "success", message: "已触发执行" });
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "执行失败");
  }
}

/* ---------- 归档/恢复（需填写归档原因，对齐桌面） ---------- */
const showArchive = ref(false);
const archiveTarget = ref<ScheduledTask | null>(null);
const archiveReason = ref("");
const archiveSaving = ref(false);

function archiveTask(t: ScheduledTask) {
  if (!t.active) {
    // 恢复无需原因，直接确认
    doArchiveTask(t, true, undefined);
    return;
  }
  archiveTarget.value = t;
  archiveReason.value = "";
  showArchive.value = true;
}

async function doArchiveTask(t: ScheduledTask, active: boolean, reason?: string) {
  try {
    await showConfirmDialog({
      title: active ? "恢复任务" : "归档任务",
      message: active ? `恢复「${t.name}」自动执行？` : `归档「${t.name}」后不再自动执行`,
    });
  } catch {
    return;
  }
  archiveSaving.value = true;
  try {
    await orgApi.scheduleTask.archive(t.id, active, active ? undefined : reason);
    navigator.vibrate?.(20);
    showToast({ type: "success", message: active ? "已恢复" : "已归档" });
    showArchive.value = false;
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  } finally {
    archiveSaving.value = false;
  }
}

function confirmArchiveTask() {
  const reason = archiveReason.value.trim();
  if (!archiveTarget.value) return;
  if (!reason) return showToast("归档必须填写归档原因");
  doArchiveTask(archiveTarget.value, false, reason);
}

/* ---------- 执行记录 ---------- */
const runsTarget = ref<ScheduledTask | null>(null);
const runs = ref<ScheduledTaskRun[]>([]);
const runsLoading = ref(false);
async function openRuns(t: ScheduledTask) {
  runsTarget.value = t;
  runs.value = [];
  runsLoading.value = true;
  try {
    const d = await orgApi.scheduleTask.runs(t.id, { page: 1, pageSize: 30 });
    runs.value = d.list;
  } catch {
    /* ignore */
  } finally {
    runsLoading.value = false;
  }
}

/* ---------- 执行记录归档/恢复 ---------- */
const showRunArchive = ref(false);
const runArchiveTarget = ref<ScheduledTaskRun | null>(null);
const runArchiveReason = ref("");

function archiveRun(r: ScheduledTaskRun) {
  if (r.active) {
    runArchiveTarget.value = r;
    runArchiveReason.value = "";
    showRunArchive.value = true;
    return;
  }
  doArchiveRun(r, true, undefined);
}

async function doArchiveRun(r: ScheduledTaskRun, active: boolean, reason?: string) {
  if (!runsTarget.value) return;
  try {
    await showConfirmDialog({ title: active ? "恢复执行记录" : "归档执行记录", message: active ? "恢复该记录到默认列表？" : "归档后默认列表不显示" });
  } catch {
    return;
  }
  try {
    await orgApi.scheduleTask.archiveRun(runsTarget.value.id, r.id, active, active ? undefined : reason);
    navigator.vibrate?.(15);
    showToast({ type: "success", message: active ? "已恢复" : "已归档" });
    openRuns(runsTarget.value);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}

function confirmArchiveRun() {
  const reason = runArchiveReason.value.trim();
  if (!runArchiveTarget.value) return;
  if (!reason) return showToast("归档必须填写归档原因");
  doArchiveRun(runArchiveTarget.value, false, reason);
}

onMounted(async () => {
  await loadBase();
  loadPage(true);
});
</script>

<template>
  <div>
    <van-nav-bar title="定时任务" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack" />
    <div class="switch-row">
      <van-switch v-model="active" size="20px" active-label="在用" inactive-label="已归档" @change="() => loadPage(true)" />
    </div>

    <van-pull-refresh v-model="refreshing" @refresh="() => { navigator.vibrate?.(10); void withRefresh(refreshing, () => loadPage(true)); }">
      <div v-if="loading && !list.length" class="sk-skeleton" aria-hidden="true">
      <div v-for="n in 5" :key="n" class="sk-row">
        <div class="sk-block round" style="width: 40px; height: 40px; flex-shrink: 0" />
        <div style="flex: 1">
          <div class="sk-block" style="height: 14px; width: 50%; margin-bottom: 8px" />
          <div class="sk-block" style="height: 12px; width: 80%" />
        </div>
      </div>
    </div>
    <van-list v-show="!loading || list.length" v-model:loading="loading" :finished="finished" finished-text="没有更多了" @update:loading="(v: boolean) => v && !refreshing && loadPage()">
        <van-swipe-cell v-for="t in list" :key="t.id">
          <div class="m-card task-row" @click="openRuns(t)">
            <div class="t-top">
              <span class="t-name">{{ t.name }}</span>
              <van-tag plain :type="t.actionType === 'schedule' ? 'primary' : t.actionType === 'backup' ? 'warning' : 'success'">{{ t.actionType === "schedule" ? "生成日程" : t.actionType === "backup" ? "邮件备份" : "发积分" }}</van-tag>
              <van-tag v-if="!t.active" type="default">已归档</van-tag>
            </div>
            <div class="t-meta">
              <span>{{ triggerName(t) }} · {{ triggerDesc(t) }}</span>
            </div>
            <div v-if="t.actionType === 'backup'" class="t-meta">备份：{{ BACKUP_SCOPE_TEXT[t.backupScope ?? "org"] }} → {{ BACKUP_FMT_TEXT[t.backupFormat ?? "xlsx"] }} · 收件：{{ t.backupTargetScope === "both" ? "系统+组织" : t.backupTargetScope === "system" ? "系统" : "组织" }}</div>
            <template v-else>
              <div v-if="t.actionType === 'point'" class="t-meta">发放：{{ tplName(t.pointTemplateId) || "按目标覆盖模板" }}{{ t.point != null ? ` · 实际 ${t.point} 分` : " · 模板默认分" }}</div>
              <div class="t-meta">目标：{{ targetDesc(t) }}</div>
              <div v-if="t.proxySubmitters?.length" class="t-meta">代打卡：{{ t.proxySubmitters.map((p) => p.name).join("、") }}</div>
            </template>
            <div v-if="t.nextRunAt && t.active" class="t-next">下次执行：{{ new Date(t.nextRunAt).toLocaleString() }}</div>
          </div>
          <template #right>
            <van-button square type="primary" text="编辑" class="sq" @click="openEdit(t)" />
            <van-button square type="warning" text="执行" class="sq" @click="runNow(t)" />
            <van-button square :type="t.active ? 'danger' : 'success'" :text="t.active ? '归档' : '恢复'" class="sq" @click="archiveTask(t)" />
          </template>
        </van-swipe-cell>
        <van-empty v-if="finished && !list.length" :description="active ? '暂无定时任务' : '暂无归档任务'" />
      </van-list>
    </van-pull-refresh>

    <van-floating-bubble axis="y" icon="plus" @click="openCreate" />

    <!-- 创建/编辑 -->
    <van-popup v-model:show="showForm" position="bottom" round :style="{ height: '94vh' }">
      <div class="popup-title">{{ editingTask ? "编辑任务" : "新建任务" }}</div>
      <div class="form-scroll">
        <van-cell-group inset>
          <van-field v-model="form.name" label="任务名称" maxlength="30" placeholder="如：每日早自习检查" />
        </van-cell-group>

        <div class="form-sec">触发规则</div>
        <div class="chips">
          <span v-for="[key, label] in triggerOptions" :key="key" class="chip" :class="{ on: form.triggerType === key }" @click="form.triggerType = key">{{ label }}</span>
        </div>
        <van-cell-group inset>
          <van-field v-if="form.triggerType === 'once'" v-model="form.onceAt" label="执行时间" type="datetime-local" />
          <van-field v-if="['daily', 'weekly', 'monthly', 'yearly'].includes(form.triggerType)" v-model="form.runTime" label="执行时刻" type="time" />
          <van-field v-if="form.triggerType === 'weekly'" label="星期">
            <template #input>
              <div class="chips" style="padding: 0">
                <span v-for="(w, i) in WEEKDAYS" :key="i" class="chip" :class="{ on: form.weekday === i }" @click="form.weekday = i">{{ w }}</span>
              </div>
            </template>
          </van-field>
          <van-field v-if="form.triggerType === 'monthly' || form.triggerType === 'yearly'" v-model.number="form.dayOfMonth" label="几号" type="digit" />
          <van-field v-if="form.triggerType === 'yearly'" v-model.number="form.month" label="几月" type="digit" />
        </van-cell-group>

        <div class="form-sec">动作</div>
        <div class="chips">
          <span class="chip" :class="{ on: form.actionType === 'schedule' }" @click="onActionType('schedule')">生成日程</span>
          <span class="chip" :class="{ on: form.actionType === 'point' }" @click="onActionType('point')">发放积分</span>
          <span class="chip" :class="{ on: form.actionType === 'backup' }" @click="onActionType('backup')">邮件备份</span>
        </div>

        <template v-if="form.actionType === 'backup'">
          <div class="form-sec">备份内容</div>
          <div class="chips">
            <span v-for="(label, s) in BACKUP_SCOPE_TEXT" :key="s" class="chip" :class="{ on: form.backupScope === s }" @click="form.backupScope = s">{{ label }}</span>
          </div>
          <div class="chip-hint">组织任务不可备份全站数据；全站备份请由超管在系统设置 → 系统任务中配置</div>
          <div class="chips">
            <span class="chip" :class="{ on: form.backupFormat === 'xlsx' }" @click="form.backupFormat = 'xlsx'">XLSX（多表）</span>
            <span class="chip" :class="{ on: form.backupFormat === 'json' }" @click="form.backupFormat = 'json'">JSON（全量）</span>
            <span class="chip" :class="{ on: form.backupFormat === 'csv' }" @click="form.backupFormat = 'csv'">CSV（单表）</span>
          </div>
          <van-cell-group inset>
            <van-cell v-if="form.backupFormat === 'csv'" title="数据集" :value="dsLabel(form.backupDataset)" is-link @click="showDs = true" />
            <van-cell title="收件邮箱" :value="form.backupTargetScope === 'both' ? '系统+组织邮箱' : form.backupTargetScope === 'system' ? '系统邮箱' : '组织邮箱'" />
          </van-cell-group>
          <div class="chip-hint">收件为「邮件投递」中订阅了备份的邮箱；组织邮箱仅备份范围为本组织时收到</div>
          <div class="chips">
            <span class="chip" :class="{ on: form.backupTargetScope === 'org' }" @click="form.backupTargetScope = 'org'">组织邮箱</span>
            <span class="chip" :class="{ on: form.backupTargetScope === 'both' }" @click="form.backupTargetScope = 'both'">系统+组织</span>
            <span class="chip" :class="{ on: form.backupTargetScope === 'system' }" @click="form.backupTargetScope = 'system'">系统邮箱</span>
          </div>
        </template>

        <template v-else>
          <div class="form-sec">目标（成员固定 / 分组动态展开）</div>
          <div class="pad-h">
            <TargetPicker v-model="form.pool" :org-id="ctx.orgId!" mode="task" :works="works" :templates="templates" />
          </div>
        </template>

        <template v-if="form.actionType === 'schedule'">
          <div class="form-sec">日程内容</div>
          <van-cell-group inset>
            <van-field v-model="form.title" label="日程标题" maxlength="50" :placeholder="form.name || '默认同任务名'" />
            <van-field v-model="form.content" label="说明" type="textarea" rows="2" autosize maxlength="200" />
          </van-cell-group>
          <div class="form-sec">时段（可多选）</div>
          <div class="chips">
            <span v-for="s in slots" :key="s.id" class="chip" :class="{ on: form.slotIds.includes(s.id) }" @click="form.slotIds.includes(s.id) ? form.slotIds.splice(form.slotIds.indexOf(s.id), 1) : form.slotIds.push(s.id)">{{ s.name }}{{ s.active === false ? "（停用）" : "" }}</span>
            <span v-if="!slots.length" class="chip-empty">请先创建时段</span>
          </div>
          <van-cell-group inset>
            <van-field v-model.number="form.expireHours" label="过期(小时)" type="digit" placeholder="选填，超时未完成标记过期" />
          </van-cell-group>
          <div class="form-sec proxy-sec">
            代打卡人（可选）
            <span class="sec-action" @click="showProxyPick = true">{{ form.proxyPool.length ? "编辑" : "添加" }}</span>
          </div>
          <div v-if="form.proxyPool.length" class="proxy-names">{{ form.proxyPool.map((p) => p.name).join("、") }}</div>
          <div class="form-hint">任务触发生成的日程，被授权成员可代任意目标成员提交打卡申请</div>
        </template>

        <template v-if="form.actionType !== 'backup'">
          <div class="form-sec">模板</div>
          <van-cell-group inset>
            <van-cell title="工作模板" :value="workName(form.workTemplateId) || '不指定'" is-link @click="pickField = 'workTemplateId'" />
            <van-cell title="奖励模板" :value="tplName(form.pointTemplateId) || '不指定'" is-link @click="pickField = 'pointTemplateId'" />
            <van-cell title="失败模板" :value="tplName(form.failPointTemplateId) || '不指定'" is-link @click="pickField = 'failPointTemplateId'" />
          </van-cell-group>
        </template>
        <template v-if="form.actionType === 'point'">
          <div class="form-sec">实际分（选填）</div>
          <van-cell-group inset>
            <PointField v-model="form.point" optional label="实际分" placeholder="留空 = 模板默认分" />
          </van-cell-group>
          <div class="form-hint">范围模板需在模板范围内，执行时按每名成员实际所选模板校验；0 分 = 仅记录</div>
        </template>
        <div style="height: 20px" />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showForm = false">取消</van-button>
        <van-button block round type="primary" :loading="saving" @click="saveForm">保存</van-button>
      </div>
    </van-popup>

    <!-- 代打卡人选择（MemberMultiPicker 轻量复用，即点即选） -->
    <van-popup :show="showProxyPick" position="bottom" round :style="{ height: '70vh' }" @update:show="(v: boolean) => !v && (showProxyPick = false)">
      <div class="popup-title">选择代打卡人（{{ form.proxyPool.length }} 人已选）</div>
      <MemberMultiPicker v-if="ctx.orgId" v-model="form.proxyPool" :org-id="ctx.orgId" />
    </van-popup>

    <!-- 执行记录 -->
    <van-popup :show="!!runsTarget" position="bottom" round :style="{ height: '70vh' }" @update:show="(v: boolean) => !v && (runsTarget = null)">
      <div class="popup-title">执行记录 · {{ runsTarget?.name }}</div>
      <div class="runs-scroll">
        <van-loading v-if="runsLoading" class="pg-pad" />
        <van-swipe-cell v-for="r in runs" :key="r.id">
          <div class="m-card run-row">
            <div class="r-top">
              <van-tag :type="r.result === 'success' ? 'success' : 'danger'">{{ r.result === "success" ? "成功" : "失败" }}</van-tag>
              <van-tag v-if="!r.active" plain type="warning">已归档</van-tag>
              <span class="r-time">{{ new Date(r.executedAt).toLocaleString() }}</span>
            </div>
            <div class="r-detail">
              {{ runDetailText(r) }}
            </div>
            <div v-if="r.detail?.errors?.length" class="r-err">{{ r.detail.errors.slice(0, 2).join("；") }}</div>
            <div v-if="!r.active && r.archiveReason" class="r-reason">归档原因：{{ r.archiveReason }}</div>
          </div>
          <template #right>
            <van-button square :type="r.active ? 'danger' : 'success'" :text="r.active ? '归档' : '恢复'" class="sq" @click="archiveRun(r)" />
          </template>
        </van-swipe-cell>
        <van-empty v-if="!runsLoading && !runs.length" description="暂无执行记录" :image-size="60" />
      </div>
    </van-popup>

    <!-- 任务归档原因 -->
    <van-popup :show="showArchive" position="bottom" round @update:show="(v: boolean) => !v && (showArchive = false)">
      <div class="popup-title">归档任务 · {{ archiveTarget?.name }}</div>
      <van-cell-group inset>
        <van-field v-model="archiveReason" label="归档原因" type="textarea" rows="2" autosize maxlength="100" placeholder="必填，如：学期结束不再执行" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showArchive = false">取消</van-button>
        <van-button block round type="danger" :loading="archiveSaving" @click="confirmArchiveTask">确认归档</van-button>
      </div>
    </van-popup>

    <!-- 执行记录归档原因 -->
    <van-popup :show="showRunArchive" position="bottom" round @update:show="(v: boolean) => !v && (showRunArchive = false)">
      <div class="popup-title">归档执行记录</div>
      <van-cell-group inset>
        <van-field v-model="runArchiveReason" label="归档原因" type="textarea" rows="2" autosize maxlength="100" placeholder="必填" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showRunArchive = false">取消</van-button>
        <van-button block round type="danger" @click="confirmArchiveRun">确认归档</van-button>
      </div>
    </van-popup>

    <!-- CSV 数据集选择 -->
    <van-popup :show="showDs" position="bottom" round @update:show="(v: boolean) => !v && (showDs = false)">
      <div class="popup-title">选择 CSV 数据集</div>
      <div class="chips" style="padding-bottom: calc(16px + var(--safe-bottom))">
        <span v-for="d in ORG_CSV_DATASETS" :key="d.value" class="chip" @click="form.backupDataset = d.value; showDs = false">{{ d.label }}</span>
      </div>
    </van-popup>

    <!-- 模板选择 -->
    <van-popup :show="!!pickField" position="bottom" round @update:show="(v: boolean) => !v && (pickField = '')">
      <div class="popup-title">选择模板</div>
      <div class="chips" style="padding-bottom: calc(16px + var(--safe-bottom))">
        <span class="chip" @click="setTemplate('')">不指定</span>
        <span v-for="o in pickOptions" :key="o.id" class="chip" @click="setTemplate(o.id)">{{ o.name }}</span>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.switch-row { display: flex; align-items: center; padding: 8px 16px 0; }
.task-row { display: flex; flex-direction: column; gap: 4px; cursor: pointer; }
.task-row:active { background: #f2f3f5; }
.t-top { display: flex; align-items: center; gap: 8px; }
.t-name { flex: 1; font-size: 15px; font-weight: 500; color: #323233; }
.t-meta { font-size: 12px; color: #969799; }
.t-next { font-size: 12px; color: #1989fa; }
.sq { height: 100%; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.form-scroll { overflow-y: auto; max-height: calc(94vh - 110px); }
.form-sec { font-size: 13px; font-weight: 600; color: #646566; padding: 14px 18px 8px; }
.proxy-sec { display: flex; align-items: center; gap: 8px; }
.sec-action { margin-left: auto; font-size: 13px; font-weight: 400; color: #1989fa; padding: 2px 6px; }
.proxy-names { font-size: 13px; color: #323233; padding: 2px 18px; }
.form-hint { font-size: 12px; color: #969799; padding: 6px 18px 0; line-height: 1.5; }
.pad-h { padding: 0 16px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 16px 10px; }
.chip { padding: 7px 13px; border-radius: 16px; background: #fff; border: 1px solid #ebedf0; font-size: 13px; color: #323233; }
.chip.on { border-color: #1989fa; color: #1989fa; background: #e8f3ff; }
.chip-empty { font-size: 12px; color: #c8c9cc; }
.chip-hint { font-size: 12px; color: #969799; padding: 0 16px 8px; }
.popup-foot { display: flex; gap: 12px; padding: 10px 16px calc(12px + max(var(--app-kb), var(--safe-bottom))); }
.runs-scroll { overflow-y: auto; max-height: calc(70vh - 60px); padding-bottom: 20px; }
.run-row { display: flex; flex-direction: column; gap: 5px; }
.r-top { display: flex; align-items: center; gap: 8px; }
.r-time { font-size: 12px; color: #969799; }
.r-detail { font-size: 13px; color: #323233; }
.r-err { font-size: 12px; color: #ee0a24; }
.r-reason { font-size: 12px; color: #969799; }
</style>
