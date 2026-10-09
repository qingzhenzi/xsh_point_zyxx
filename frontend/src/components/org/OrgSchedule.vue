<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { Plus, Refresh, View } from "@element-plus/icons-vue";
import { ElMessage, ElMessageBox, type TableInstance } from "element-plus";
import { orgApi, type GroupPreset, type PointTemplate, type Schedule, type ScheduleChangeRequest, type ScheduleEvent, type TimeSlot, type WorkTemplate } from "@/api";
import MemberSelect from "./MemberSelect.vue";
import MemberPoolSelect, { type PoolItem } from "./MemberPoolSelect.vue";

const props = defineProps<{ orgId: string }>();

/* ---------- 列表 ---------- */
const list = ref<Schedule[]>([]);
const total = ref(0);
const loading = ref(false);
const query = reactive({
  page: 1,
  pageSize: 20,
  orgMemberId: "",
  timeSlotId: "",
  status: "",
  expired: false,
  q: "",
  type: "" as "" | "active" | "archive",
});

/* ---------- 批量选择/批量直审 ---------- */
const scheduleTable = ref<TableInstance>();
const selection = ref<Schedule[]>([]);
const batchReviewing = ref(false);
function isSelectableRow(row: Schedule) {
  return row.active && row.status === "pending";
}
function onSelectionChange(rows: Schedule[]) {
  selection.value = rows;
}
async function batchReview(targetType: "done" | "failed") {
  const rows = selection.value.filter(isSelectableRow);
  if (!rows.length) return;
  const label = targetType === "done" ? "完成" : "未完成";
  let note = "";
  try {
    const { value } = await ElMessageBox.prompt(
      `将把选中的 ${rows.length} 条日程直接标记为「${label}」，分值按各自模板默认发放（未配模板不发分）；如需不发分（不产生流水），请逐条直审并勾选「不发分」。`,
      `批量标记${label}`,
      {
        inputPlaceholder: "结评原因（必填）",
        inputValue: "",
        type: "warning",
        confirmButtonText: "确认标记",
        cancelButtonText: "取消",
        inputValidator: (v: string) => {
          const t = (v || "").trim();
          if (!t) return "请填写结评原因";
          return t.length <= 200 || "原因最长 200 字";
        },
      }
    );
    note = (value || "").trim();
  } catch {
    return;
  }
  batchReviewing.value = true;
  let okCount = 0;
  const failed: string[] = [];
  for (const row of rows) {
    try {
      await orgApi.schedule.review(row.id, { targetType, content: note });
      okCount++;
    } catch {
      failed.push(row.title);
    }
  }
  batchReviewing.value = false;
  scheduleTable.value?.clearSelection();
  if (failed.length) ElMessage.warning(`批量完成：成功 ${okCount} 条，失败 ${failed.length} 条（${failed.slice(0, 3).join("、")}${failed.length > 3 ? "…" : ""}）`);
  else ElMessage.success(`已批量标记 ${okCount} 条日程为「${label}」`);
  load();
}

async function load() {
  loading.value = true;
  try {
    const data = await orgApi.schedule.list(props.orgId, {
      page: query.page,
      pageSize: query.pageSize,
      orgMemberId: query.orgMemberId || undefined,
      timeSlotId: query.timeSlotId || undefined,
      status: query.status || undefined,
      expired: query.expired ? "1" : undefined,
      q: query.q || undefined,
      active: (query.type === "archive" ? "false" : undefined) as string | undefined,
    });
    list.value = data.list;
    total.value = data.total;
  } finally {
    loading.value = false;
  }
}

function applyFilter() {
  query.page = 1;
  load();
}

function resetFilter() {
  query.orgMemberId = "";
  query.timeSlotId = "";
  query.status = "";
  query.expired = false;
  query.q = "";
  query.type = "";
  query.page = 1;
  load();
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

function isExpired(row: Schedule) {
  return row.status === "pending" && !!row.expireTime && new Date(row.expireTime).getTime() < Date.now();
}

const statusMap: Record<string, { label: string; type: "warning" | "success" | "danger" | "info" }> = {
  pending: { label: "进行中", type: "warning" },
  done: { label: "已完成", type: "success" },
  failed: { label: "未完成", type: "danger" },
  error: { label: "异常", type: "info" },
};

/* ---------- 基础选项 ---------- */
const timeSlots = ref<TimeSlot[]>([]);
const templates = ref<PointTemplate[]>([]);
const works = ref<WorkTemplate[]>([]);
const groups = ref<GroupPreset[]>([]);

async function loadOptions() {
  const [slots, tpls, wk, gs] = await Promise.all([
    orgApi.listTimeSlots(props.orgId, { page: 1, pageSize: 100 }).catch(() => null),
    orgApi.listTemplates(props.orgId, { page: 1, pageSize: 100 }).catch(() => null),
    orgApi.listWorks(props.orgId, { page: 1, pageSize: 100 }).catch(() => null),
    orgApi.listGroups(props.orgId, { page: 1, pageSize: 100 }).catch(() => null),
  ]);
  timeSlots.value = slots?.list ?? [];
  templates.value = tpls?.list ?? [];
  works.value = wk?.list ?? [];
  groups.value = gs?.list ?? [];
}

function slotLabel(s: TimeSlot) {
  return s.startTime && s.endTime ? `${s.name}（${s.startTime}~${s.endTime}）` : s.name;
}

/* ---------- 创建日程 ---------- */
const createVisible = ref(false);
const creating = ref(false);
const createPool = ref<PoolItem[]>([]);
const createForm = reactive({
  title: "",
  content: "",
  timeSlotIds: [] as string[],
  workTemplateId: "",
  pointTemplateId: "",
  failPointTemplateId: "",
  expireTime: "" as string,
});

function openCreate() {
  createPool.value = [];
  Object.assign(createForm, {
    title: "", content: "",
    timeSlotIds: [], workTemplateId: "", pointTemplateId: "", failPointTemplateId: "", expireTime: "",
  });
  createVisible.value = true;
}

async function submitCreate() {
  if (!createForm.title.trim()) return ElMessage.warning("请填写日程标题");
  const memberIds = [...new Set(createPool.value.filter((p) => p.kind === "member" && p.orgMemberId).map((p) => p.orgMemberId!))];
  const groupItems = createPool.value.filter((p) => p.kind === "group" && p.groupId);
  if (!memberIds.length && !groupItems.length) return ElMessage.warning("请选择目标成员或组");
  // 逐成员模板覆盖（仅手工添加/展开成员可配；覆盖过的成员提交覆盖字段）
  const memberOverrides: Record<string, { workTemplateId?: string; pointTemplateId?: string; failPointTemplateId?: string }> = {};
  for (const p of createPool.value) {
    if (p.kind === "member" && p.orgMemberId && p.overrides && (p.overrides.workTemplateId || p.overrides.pointTemplateId || p.overrides.failPointTemplateId)) {
      memberOverrides[p.orgMemberId] = {
        workTemplateId: p.overrides.workTemplateId || undefined,
        pointTemplateId: p.overrides.pointTemplateId || undefined,
        failPointTemplateId: p.overrides.failPointTemplateId || undefined,
      };
    }
  }
  creating.value = true;
  try {
    const res = await orgApi.schedule.create({
      orgId: props.orgId,
      title: createForm.title.trim(),
      content: createForm.content || null,
      timeSlotIds: createForm.timeSlotIds.length ? createForm.timeSlotIds : null,
      ...(memberIds.length ? { orgMemberIds: memberIds } : {}),
      ...(!memberIds.length && groupItems.length ? { groupId: groupItems[0].groupId! } : {}),
      ...(Object.keys(memberOverrides).length ? { memberOverrides } : {}),
      workTemplateId: createForm.workTemplateId || null,
      pointTemplateId: createForm.pointTemplateId || null,
      failPointTemplateId: createForm.failPointTemplateId || null,
      expireTime: createForm.expireTime ? new Date(createForm.expireTime).toISOString() : null,
    });
    ElMessage.success(res.created > 1 ? `已为 ${res.created} 位成员创建日程` : "日程已创建");
    createVisible.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "创建失败");
  } finally {
    creating.value = false;
  }
}

/* ---------- 编辑 ---------- */
const editVisible = ref(false);
const editing = ref(false);
const editRow = ref<Schedule | null>(null);
const editForm = reactive({
  title: "", content: "", orgMemberId: "", timeSlotIds: [] as string[],
  workTemplateId: "", pointTemplateId: "", failPointTemplateId: "", expireTime: "",
});

function openEdit(row: Schedule) {
  editRow.value = row;
  Object.assign(editForm, {
    title: row.title,
    content: row.content ?? "",
    orgMemberId: row.orgMemberId ?? "",
    timeSlotIds: (row.slots ?? []).map((s) => s.timeSlotId),
    workTemplateId: row.workTemplateId ?? "",
    pointTemplateId: row.pointTemplateId ?? "",
    failPointTemplateId: row.failPointTemplateId ?? "",
    expireTime: toLocalInput(row.expireTime),
  });
  editVisible.value = true;
}

async function submitEdit() {
  if (!editRow.value) return;
  if (!editForm.title.trim()) return ElMessage.warning("标题不能为空");
  editing.value = true;
  try {
    await orgApi.schedule.update(editRow.value.id, {
      title: editForm.title.trim(),
      content: editForm.content || null,
      orgMemberId: editForm.orgMemberId || null,
      timeSlotIds: editForm.timeSlotIds,
      workTemplateId: editForm.workTemplateId || null,
      pointTemplateId: editForm.pointTemplateId || null,
      failPointTemplateId: editForm.failPointTemplateId || null,
      expireTime: editForm.expireTime ? new Date(editForm.expireTime).toISOString() : null,
    });
    ElMessage.success("已保存（原内容见详情事件流）");
    editVisible.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "保存失败");
  } finally {
    editing.value = false;
  }
}

/* ---------- 直接审核（自提自批） ---------- */
const reviewVisible = ref(false);
const reviewing = ref(false);
const reviewRow = ref<Schedule | null>(null);
/** 从「去审核」进入时记录的申请 id：选驳回时走申请驳回（保持受理中） */
const reviewRequestId = ref<string | null>(null);
const reviewForm = reactive({
  targetType: "done" as "done" | "failed" | "reject",
  point: undefined as number | undefined,
  content: "",
  /** 结评时段（多时段日程可选：本次完成/失败覆盖哪些时段） */
  timeSlotIds: [] as string[],
  /** 直接标记状态但不结评发分：不产生任何积分流水（仅整条结评支持） */
  noPoint: false,
});

/** 当前结论对应的发放模板（done→完成奖励，failed→失败模板） */
const reviewActiveTpl = computed(
  () => (reviewForm.targetType === "done" ? reviewRow.value?.pointTemplate : reviewRow.value?.failPointTemplate) ?? null
);
/** 覆盖分可输入范围（范围分模板的 min/max） */
const reviewPointBounds = computed(() => ({
  min: reviewActiveTpl.value?.minPoint ?? undefined,
  max: reviewActiveTpl.value?.maxPoint ?? undefined,
}));
/** 固定分模板（min/max 均未配置）→ 分值由模板唯一确定，不可覆盖 */
const reviewPointLocked = computed(
  () => !!reviewActiveTpl.value && reviewActiveTpl.value.minPoint == null && reviewActiveTpl.value.maxPoint == null
);
/** 未配置对应模板 → 不发分 */
const reviewNoTpl = computed(() => {
  const row = reviewRow.value;
  if (!row) return true;
  return reviewForm.targetType === "done" ? !row.pointTemplateId : !row.failPointTemplateId;
});
/** 被审核申请的期望分（仅供审核人参考，不自动发放） */
const reviewClaimPoint = computed(() => {
  if (!reviewRequestId.value || !detail.value) return null;
  const req = detail.value.changeRequests.find((r) => r.id === reviewRequestId.value);
  return req?.events.find((e) => e.getActive === null && e.active)?.point ?? null;
});
const reviewPointHint = computed(() => {
  if (reviewForm.targetType === "reject") return "驳回不涉及积分，可在下方填写驳回原因";
  const tpl = reviewActiveTpl.value;
  if (!tpl) return reviewForm.targetType === "done" ? "该日程未配置完成奖励模板，不会发分" : "该日程未配置失败模板，不会发分";
  const claim = reviewClaimPoint.value != null ? `成员期望 ${reviewClaimPoint.value} 分（仅供参考），` : "";
  if (tpl.minPoint == null && tpl.maxPoint == null) return `${claim}模板「${tpl.name}」为固定分模板（${tpl.point} 分），不可覆盖`;
  const range = `，覆盖需在 ${tpl.minPoint ?? "无下限"}~${tpl.maxPoint ?? "无上限"} 分内`;
  return `${claim}留空按模板「${tpl.name}」的 ${tpl.point} 分发放${range}`;
});

function openReview(row: Schedule) {
  reviewRow.value = row;
  reviewForm.targetType = "done";
  reviewForm.point = undefined;
  reviewForm.content = "";
  reviewForm.timeSlotIds = [];
  reviewForm.noPoint = false;
  reviewFromRequest.value = false;
  reviewRequestId.value = null;
  reviewVisible.value = true;
}

async function submitReview() {
  if (!reviewRow.value) return;
  // 直接结评（完成/失败）必填原因：写入状态事件/审核意见/积分流水备注，成员端可见
  if (reviewForm.targetType !== "reject" && !reviewForm.content.trim()) {
    ElMessage.error("请填写结评原因");
    return;
  }
  reviewing.value = true;
  try {
    // 驳回：走申请驳回，保持受理中，成员可重新提交；日程状态/积分不变
    if (reviewForm.targetType === "reject") {
      if (!reviewRequestId.value) {
        ElMessage.error("找不到对应的申请单");
        return;
      }
      await orgApi.scheduleRequest.review(reviewRequestId.value, {
        result: "failed",
        ...(reviewForm.content && { content: reviewForm.content }),
      });
      ElMessage.success("已驳回，申请保持受理中，成员可补充材料后重新提交");
      reviewVisible.value = false;
      if (detailVisible.value && detail.value?.id === reviewRow.value.id) {
        detail.value = await orgApi.schedule.detail(reviewRow.value.id);
      }
      return;
    }
    const res = await orgApi.schedule.review(reviewRow.value.id, {
      targetType: reviewForm.targetType,
      ...(reviewForm.point != null && { point: reviewForm.point }),
      content: reviewForm.content,
      // 不发分仅支持整条结评：勾了时段且不发分时去掉时段，按整条提交（后端时段级不支持 noPoint/附件）
      ...(!(reviewForm.targetType !== "reject" && reviewForm.noPoint) && reviewForm.timeSlotIds.length && { timeSlotIds: reviewForm.timeSlotIds }),
      ...(reviewForm.targetType !== "reject" && reviewForm.noPoint && { noPoint: true }),
    });
    ElMessage.success(
      reviewForm.noPoint && reviewForm.targetType !== "reject"
        ? `已直接标记${reviewForm.targetType === "done" ? "完成" : "失败"}（未结评发分，无积分流水）`
        : res.issuedPoint != null
          ? `已标记${reviewForm.targetType === "done" ? "完成" : "失败"}并发放 ${res.issuedPoint} 分`
          : "已标记"
    );
    reviewVisible.value = false;
    load();
    // 详情抽屉若开着，同步刷新申请线程（直审已回写并关闭未决申请）
    if (detailVisible.value && detail.value?.id === reviewRow.value.id) {
      detail.value = await orgApi.schedule.detail(reviewRow.value.id);
    }
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  } finally {
    reviewing.value = false;
  }
}

/* ---------- 归档/恢复 ---------- */
async function toggleArchive(row: Schedule) {
  const toArchive = row.active;
  let archiveReason: string | undefined;
  if (toArchive) {
    try {
      const { value } = await ElMessageBox.prompt("归档后成员端不可见，可随时恢复。请填写归档原因：", "归档日程", {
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
    await orgApi.schedule.archive(row.id, !toArchive, archiveReason);
    ElMessage.success(toArchive ? "已归档" : "已恢复");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  }
}

/* ---------- 详情（事件流 + 申请线程） ---------- */
const detailVisible = ref(false);
const detailLoading = ref(false);
const detail = ref<(Schedule & { events: ScheduleEvent[]; changeRequests: ScheduleChangeRequest[] }) | null>(null);

/** 变更记录倒序展示（最新在最上）；字段 diff 的上一条 = 倒序数组的下一条 */
const detailEventsDesc = computed(() => (detail.value ? [...detail.value.events].reverse() : []));
function prevEventOf(idx: number) {
  const arr = detailEventsDesc.value;
  return idx < arr.length - 1 ? arr[idx + 1] : null;
}

async function openDetail(row: Schedule) {
  detailVisible.value = true;
  detailLoading.value = true;
  detail.value = null;
  try {
    detail.value = await orgApi.schedule.detail(row.id);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "获取详情失败");
    detailVisible.value = false;
  } finally {
    detailLoading.value = false;
  }
}

import { scheduleEventChanges, scheduleEventInitial } from "@/utils/scheduleEventDiff";

const eventTypeMap: Record<string, string> = { create: "创建", edit: "修改", status: "状态变更", task: "定时生成" };
const evStatusLabels: Record<string, string> = { done: "已完成", failed: "未完成", error: "异常", pending: "进行中" };

function attachmentUrl(id: string, download = false) {
  return orgApi.scheduleAttachmentUrl(id, download);
}

/** 从申请线程打开「直接标记」弹窗：确认后同步回写并关闭未决申请；也可驳回打回 */
const reviewFromRequest = ref(false);
function openReviewFromRequest(req: ScheduleChangeRequest) {
  if (!detail.value) return;
  reviewRow.value = detail.value;
  reviewRequestId.value = req.id;
  reviewForm.targetType = req.events.find((e) => e.getActive === null && e.active)?.putActive === "failed" ? "failed" : "done";
  reviewForm.point = undefined;
  reviewForm.content = "";
  reviewFromRequest.value = true;
  reviewVisible.value = true;
}

onMounted(async () => {
  await loadOptions();
  load();
});
</script>

<template>
  <div class="org-schedule">
    <!-- 筛选工具条 -->
    <div class="toolbar">
      <MemberSelect :org-id="orgId" width="180px" placeholder="按成员筛选" v-model="query.orgMemberId" @update:model-value="applyFilter" />
      <el-select v-model="query.status" placeholder="状态" clearable style="width: 120px" @change="applyFilter">
        <el-option label="进行中" value="pending" />
        <el-option label="已完成" value="done" />
        <el-option label="未完成" value="failed" />
      </el-select>
      <el-select v-model="query.timeSlotId" placeholder="时段" clearable filterable style="width: 160px" @change="applyFilter">
        <el-option v-for="s in timeSlots" :key="s.id" :label="slotLabel(s)" :value="s.id" />
      </el-select>
      <el-checkbox v-model="query.expired" @change="applyFilter">仅已过期</el-checkbox>
      <el-input v-model="query.q" placeholder="搜索标题/内容" clearable style="width: 180px" @keyup.enter="applyFilter" @clear="applyFilter" />
      <el-radio-group v-model="query.type" @change="applyFilter">
        <el-radio-button value="">正常</el-radio-button>
        <el-radio-button value="archive">归档</el-radio-button>
      </el-radio-group>
      <div class="toolbar-space" />
      <el-button :icon="Refresh" @click="load" />
      <el-button type="primary" :icon="Plus" @click="openCreate">创建日程</el-button>
    </div>

    <div v-if="selection.length" class="batch-bar">
      <span class="batch-info">已选 {{ selection.length }} 条（仅进行中日程可标记，分值按各自模板默认发放）</span>
      <el-button size="small" type="success" :disabled="batchReviewing" :loading="batchReviewing" @click="batchReview('done')">批量标记完成</el-button>
      <el-button size="small" type="danger" :disabled="batchReviewing" @click="batchReview('failed')">批量标记未完成</el-button>
      <el-button size="small" text @click="scheduleTable?.clearSelection()">取消选择</el-button>
    </div>

    <el-table ref="scheduleTable" :data="list" v-loading="loading" border stripe @selection-change="onSelectionChange">
      <el-table-column type="selection" width="42" :selectable="isSelectableRow" />
      <el-table-column label="标题" min-width="180" show-overflow-tooltip>
        <template #default="{ row }">
          <span class="row-title" @click="openDetail(row)">{{ row.title }}</span>
          <div v-if="row.content" class="row-sub">{{ row.content }}</div>
        </template>
      </el-table-column>
      <el-table-column label="成员" width="120">
        <template #default="{ row }">{{ row.orgMember?.name ?? "-" }}</template>
      </el-table-column>
      <el-table-column label="时段" min-width="150">
        <template #default="{ row }">
          <template v-if="(row.slots ?? []).length > 1">
            <el-tag v-for="s in row.slots" :key="s.id" size="small" effect="plain" style="margin: 1px 4px 1px 0">{{ s.timeSlot?.name ?? s.timeSlotId }}</el-tag>
          </template>
          <span v-else class="td-muted">{{ row.timeSlot?.name ?? "-" }}</span>
        </template>
      </el-table-column>
      <el-table-column label="完成奖励" width="140">
        <template #default="{ row }">
          <el-tag v-if="row.pointTemplate" size="small" effect="plain" type="success">{{ row.pointTemplate.name }}（{{ row.pointTemplate.point }}分）</el-tag>
          <span v-else class="td-muted">-</span>
        </template>
      </el-table-column>
      <el-table-column label="过期时间" width="170">
        <template #default="{ row }">
          <span v-if="row.expireTime" :class="isExpired(row) ? 'expired-text' : 'td-muted'">
            {{ fmtTime(row.expireTime) }}
            <el-tag v-if="isExpired(row)" size="small" type="danger" effect="light" style="margin-left: 4px">已过期</el-tag>
          </span>
          <span v-else class="td-muted">-</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="100">
        <template #default="{ row }">
          <el-tooltip v-if="row.status === 'pending' && row.openRejected" content="最新申请已被驳回，可补充材料后重新提交" placement="top">
            <el-tag type="danger" effect="plain">被驳回</el-tag>
          </el-tooltip>
          <el-tooltip v-else-if="row.status === 'pending' && row.openAwaiting" content="有状态申请待审核（去审核可处理）" placement="top">
            <el-tag type="warning" effect="light">待审核</el-tag>
          </el-tooltip>
          <el-tag v-else :type="statusMap[row.status]?.type ?? 'info'" effect="light">{{ statusMap[row.status]?.label ?? row.status }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="待审申请" width="90" align="center">
        <template #default="{ row }">
          <el-badge v-if="row._count?.changeRequests" :value="row._count.changeRequests" type="warning" />
          <span v-else class="td-muted">0</span>
        </template>
      </el-table-column>
      <el-table-column label="创建时间" width="170">
        <template #default="{ row }"><span class="td-muted">{{ fmtTime(row.createdAt) }}</span></template>
      </el-table-column>
      <el-table-column label="操作" width="230" fixed="right">
        <template #default="{ row }">
          <el-button size="small" type="primary" plain :icon="View" @click="openDetail(row)">详情</el-button>
          <el-button v-if="row.active && row.status === 'pending'" size="small" @click="openEdit(row)">编辑</el-button>
          <el-button v-if="row.active && row.status === 'pending'" size="small" type="success" plain @click="openReview(row)">直审</el-button>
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

    <!-- 创建日程 -->
    <el-dialog v-model="createVisible" title="创建日程" width="640px" destroy-on-close>
      <el-form label-width="110px">
        <el-form-item label="标题" required>
          <el-input v-model="createForm.title" maxlength="100" placeholder="日程标题" />
        </el-form-item>
        <el-form-item label="内容">
          <el-input v-model="createForm.content" type="textarea" :rows="3" maxlength="2000" placeholder="具体内容/要求（选填）" />
        </el-form-item>
        <el-form-item label="目标" required>
          <div style="width: 100%">
            <MemberPoolSelect
              v-model="createPool"
              :org-id="orgId"
              mode="expand"
              placeholder="搜索成员或组加入名单（组会展开成员；每人一条日程）"
              :works="works"
              :templates="templates"
            />
            <div class="field-hint" style="margin-top: 4px">选组 → 组内成员全部加入；点 tag 上的齿轮可为该成员单独指定模板</div>
          </div>
        </el-form-item>
        <el-form-item label="时段">
          <el-select
            v-model="createForm.timeSlotIds"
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
          <el-select v-model="createForm.workTemplateId" clearable filterable placeholder="关联工作（选填）" style="width: 100%">
            <el-option v-for="w in works" :key="w.id" :label="w.name" :value="w.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="完成奖励">
          <el-select v-model="createForm.pointTemplateId" clearable filterable placeholder="完成时发放的积分模板（选填）" style="width: 100%">
            <el-option v-for="t in templates" :key="t.id" :label="`${t.name}（${t.point}分）`" :value="t.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="失败触发">
          <el-select v-model="createForm.failPointTemplateId" clearable filterable placeholder="标记失败时发放的积分模板（选填）" style="width: 100%">
            <el-option v-for="t in templates" :key="t.id" :label="`${t.name}（${t.point}分）`" :value="t.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="过期时间">
          <el-date-picker
            v-model="createForm.expireTime"
            type="datetime"
            placeholder="到时未处理仅显示过期（选填）"
            value-format="YYYY-MM-DDTHH:mm:ss"
            style="width: 100%"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createVisible = false">取消</el-button>
        <el-button type="primary" :loading="creating" @click="submitCreate">创建</el-button>
      </template>
    </el-dialog>

    <!-- 编辑日程 -->
    <el-dialog v-model="editVisible" title="编辑日程" width="640px" destroy-on-close>
      <el-alert type="info" :closable="false" show-icon style="margin-bottom: 14px">
        仅进行中的日程可编辑，原内容保留在详情事件流中
      </el-alert>
      <el-form label-width="110px">
        <el-form-item label="标题" required>
          <el-input v-model="editForm.title" maxlength="100" />
        </el-form-item>
        <el-form-item label="内容">
          <el-input v-model="editForm.content" type="textarea" :rows="3" maxlength="2000" />
        </el-form-item>
        <el-form-item label="目标成员">
          <MemberSelect :org-id="orgId" width="100%" v-model="editForm.orgMemberId" />
        </el-form-item>
        <el-form-item label="时段">
          <el-select
            v-model="editForm.timeSlotIds"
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
          <el-select v-model="editForm.workTemplateId" clearable filterable style="width: 100%">
            <el-option v-for="w in works" :key="w.id" :label="w.name" :value="w.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="完成奖励">
          <el-select v-model="editForm.pointTemplateId" clearable filterable style="width: 100%">
            <el-option v-for="t in templates" :key="t.id" :label="`${t.name}（${t.point}分）`" :value="t.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="失败触发">
          <el-select v-model="editForm.failPointTemplateId" clearable filterable style="width: 100%">
            <el-option v-for="t in templates" :key="t.id" :label="`${t.name}（${t.point}分）`" :value="t.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="过期时间">
          <el-date-picker
            v-model="editForm.expireTime"
            type="datetime"
            value-format="YYYY-MM-DDTHH:mm:ss"
            style="width: 100%"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="editing" @click="submitEdit">保存</el-button>
      </template>
    </el-dialog>

    <!-- 直接审核 -->
    <el-dialog v-model="reviewVisible" :title="`直接标记 - ${reviewRow?.title ?? ''}`" width="480px" destroy-on-close>
      <el-alert
        v-if="reviewFromRequest"
        type="info"
        :closable="false"
        show-icon
        title="该日程有待审核的状态申请：选完成/失败 → 采纳为最终结论并关闭申请；选驳回 → 打回给成员重新提交，申请保持受理中"
        style="margin-bottom: 14px"
      />
      <el-form label-width="90px">
        <el-form-item label="结论" required>
          <el-radio-group v-model="reviewForm.targetType">
            <el-radio-button value="done">完成</el-radio-button>
            <el-radio-button value="failed">失败</el-radio-button>
            <el-radio-button v-if="reviewFromRequest" value="reject">驳回</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="发放分值">
          <el-input-number
            v-model="reviewForm.point"
            :min="reviewPointBounds.min"
            :max="reviewPointBounds.max"
            :disabled="reviewForm.targetType === 'reject' || reviewNoTpl || reviewPointLocked || reviewForm.noPoint"
          />
          <div class="field-hint">{{ reviewPointHint }}</div>
        </el-form-item>
        <el-form-item v-if="reviewForm.targetType !== 'reject'" label="不发分">
          <el-checkbox v-model="reviewForm.noPoint">直接标记状态，不按模板发分（不产生任何积分流水）</el-checkbox>
          <div v-if="reviewForm.noPoint" class="field-hint">勾选后不可调整分值、结评时段将被忽略（按时段结评需发分）</div>
        </el-form-item>
        <el-form-item v-if="reviewForm.targetType !== 'reject' && (reviewRow?.slots?.length ?? 0) > 1" label="结评时段">
          <el-checkbox-group v-model="reviewForm.timeSlotIds">
            <el-checkbox v-for="s in reviewRow?.slots ?? []" :key="s.id" :value="s.id">{{ s.timeSlot?.name ?? s.timeSlotId }}</el-checkbox>
          </el-checkbox-group>
          <div class="field-hint">选填：勾选后为每个时段各记一条状态记录（动态可见）；不选则仅整条结评</div>
        </el-form-item>
        <el-form-item label="状态说明">
          <el-input v-model="reviewForm.content" type="textarea" :rows="2" maxlength="500" :placeholder="reviewForm.targetType === 'reject' ? '驳回原因（建议填写，成员可见）' : '结评原因（必填，成员可见）'" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="reviewVisible = false">取消</el-button>
        <el-button type="primary" :loading="reviewing" @click="submitReview">确认标记</el-button>
      </template>
    </el-dialog>

    <!-- 详情抽屉 -->
    <el-drawer v-model="detailVisible" :title="detail?.title ?? '日程详情'" size="560px">
      <div v-loading="detailLoading">
        <template v-if="detail">
          <el-descriptions :column="1" border size="small">
            <el-descriptions-item label="成员">{{ detail.orgMember?.name ?? "-" }}</el-descriptions-item>
            <el-descriptions-item label="状态">
              <el-tag :type="statusMap[detail.status]?.type ?? 'info'" effect="light">{{ statusMap[detail.status]?.label ?? detail.status }}</el-tag>
              <el-tag v-if="isExpired(detail)" size="small" type="danger" effect="light" style="margin-left: 6px">已过期</el-tag>
            </el-descriptions-item>
            <el-descriptions-item label="内容"><span :class="detail.content ? '' : 'td-muted'">{{ detail.content || "（无）" }}</span></el-descriptions-item>
            <el-descriptions-item label="时段">
              <template v-if="(detail.slots ?? []).length > 1">
                <el-tag v-for="s in detail.slots" :key="s.id" size="small" effect="plain" style="margin-right: 4px">{{ s.timeSlot?.name ?? s.timeSlotId }}</el-tag>
              </template>
              <template v-else>{{ detail.timeSlot ? slotLabel(detail.timeSlot as TimeSlot) : "-" }}</template>
            </el-descriptions-item>
            <el-descriptions-item label="完成奖励">{{ detail.pointTemplate ? `${detail.pointTemplate.name}（${detail.pointTemplate.point}分）` : "-" }}</el-descriptions-item>
            <el-descriptions-item label="失败触发">{{ detail.failPointTemplate ? `${detail.failPointTemplate.name}（${detail.failPointTemplate.point}分）` : "-" }}</el-descriptions-item>
            <el-descriptions-item label="过期时间">{{ fmtTime(detail.expireTime) }}</el-descriptions-item>
            <el-descriptions-item label="创建时间">{{ fmtTime(detail.createdAt) }}</el-descriptions-item>
          </el-descriptions>

          <div class="section-title">变更记录</div>
          <el-timeline style="padding-left: 4px">
            <el-timeline-item
              v-for="(ev, idx) in detailEventsDesc"
              :key="ev.id"
              :timestamp="`${fmtTime(ev.createdAt)} · ${ev.operatorName ?? '系统'}${ev.operatorUserId ? ' #' + ev.operatorUserId.slice(-6) : ''}`"
              :type="ev.type === 'create' ? 'primary' : ev.type === 'status' ? (ev.status === 'done' ? 'success' : ev.status === 'failed' ? 'danger' : 'warning') : 'info'"
            >
              <div class="ev-head">
                <el-tag size="small" effect="plain">{{ eventTypeMap[ev.type] ?? ev.type }}</el-tag>
                <el-tag v-if="ev.type === 'status'" size="small" :type="ev.status === 'done' ? 'success' : ev.status === 'failed' ? 'danger' : 'info'" effect="light">
                  {{ evStatusLabels[ev.status] ?? ev.status }}
                </el-tag>
              </div>
              <!-- 创建/定时生成：初始配置 -->
              <div v-if="ev.type === 'create' || ev.type === 'task'" class="ev-diff">
                <div v-for="c in scheduleEventInitial(ev)" :key="c.label" class="ev-diff-row">
                  <span class="ev-diff-label">{{ c.label }}</span><span>{{ c.to }}</span>
                </div>
              </div>
              <!-- 修改：与前一条事件的字段级差异 -->
              <template v-else-if="ev.type === 'edit'">
                <div v-if="scheduleEventChanges(ev, prevEventOf(idx)).length" class="ev-diff">
                  <div v-for="c in scheduleEventChanges(ev, prevEventOf(idx))" :key="c.label" class="ev-diff-row">
                    <span class="ev-diff-label">{{ c.label }}</span>
                    <span class="ev-diff-from">{{ c.from }}</span>
                    <span class="ev-diff-arrow">→</span>
                    <span>{{ c.to }}</span>
                  </div>
                </div>
                <div v-else class="td-muted">无实质字段变动</div>
              </template>
              <!-- 状态变更：审核备注 -->
              <div v-else-if="ev.statusNote" class="ev-body">{{ ev.statusNote }}</div>
            </el-timeline-item>
          </el-timeline>

          <div class="section-title">状态申请（{{ detail.changeRequests.length }}）</div>
          <el-empty v-if="!detail.changeRequests.length" description="暂无申请" :image-size="60" />
          <div v-for="req in detail.changeRequests" :key="req.id" class="req-card">
            <div class="req-head">
              <el-tag :type="req.status === 'open' ? 'warning' : 'info'" size="small" effect="light">
                {{ req.status === "open" ? "受理中" : "已关闭" }}
              </el-tag>
              <span class="td-muted">{{ fmtTime(req.createdAt) }}</span>
              <el-button
                v-if="req.status === 'open' && detail?.status === 'pending' && req.events.some((e) => e.getActive === null && e.active)"
                size="small" type="success" plain
                @click="openReviewFromRequest(req)"
              >去审核</el-button>
            </div>
            <div v-for="ev in req.events" :key="ev.id" class="req-event">
              <div class="req-event-main">
                <el-tag size="small" :type="ev.getActive === 'done' ? 'success' : ev.getActive === 'failed' ? 'danger' : ev.getActive === 'close' ? 'info' : 'warning'" effect="light">
                  {{ ev.getActive === null ? "待审核" : ev.getActive === "done" ? "已通过" : ev.getActive === "failed" ? "已驳回" : "已关闭" }}
                </el-tag>
                <span>主张「{{ ev.putActive === "done" ? "完成" : "失败" }}」</span>
                <el-tag v-if="ev.scheduleSlot" size="small" effect="outline" style="margin-left: 4px">时段：{{ ev.scheduleSlot.timeSlot?.name ?? ev.scheduleSlot.timeSlotId }}</el-tag>
                <span v-if="ev.point != null && ev.submitterUserId !== ev.reviewerUserId" class="td-muted">期望 {{ ev.point }} 分</span>
                <span v-if="ev.issuedPoint != null" class="td-muted">
                  {{ ev.submitterUserId === ev.reviewerUserId ? "发放" : "实发" }} {{ ev.issuedPoint }} 分
                </span>
              </div>
              <div v-if="ev.title || ev.content" class="req-event-body">{{ ev.title }}<template v-if="ev.content">：{{ ev.content }}</template></div>
              <div v-if="ev.reviewContent" class="req-event-review">审核备注：{{ ev.reviewContent }}</div>
              <div class="req-event-meta td-muted">{{ fmtTime(ev.createdAt) }} · {{ ev.submitterName ?? "-" }}<template v-if="ev.reviewerName"> → 审核人 {{ ev.reviewerName }}</template></div>
              <div v-if="ev.attachments?.length" class="req-att">
                <a v-for="a in ev.attachments" :key="a.id" :href="attachmentUrl(a.id)" target="_blank" class="att-link">📎 {{ a.fileName }}</a>
              </div>
            </div>
          </div>
        </template>
      </div>
    </el-drawer>
  </div>
</template>

<style scoped>
.org-schedule { display: flex; flex-direction: column; gap: 12px; }
.toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.toolbar-space { flex: 1; }
.batch-bar { display: flex; align-items: center; gap: 10px; padding: 8px 12px; background: var(--el-color-primary-light-9); border: 1px solid var(--el-color-primary-light-7); border-radius: 6px; }
.batch-info { font-size: 13px; color: var(--el-text-color-regular); }
.pager { display: flex; justify-content: flex-end; }
.td-muted { color: var(--el-text-color-secondary); font-size: 12px; }
.row-title { cursor: pointer; color: var(--el-color-primary); font-weight: 500; }
.row-sub { color: var(--el-text-color-secondary); font-size: 12px; margin-top: 2px; max-width: 360px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.expired-text { color: var(--el-color-danger); font-size: 12px; }
.field-hint { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.4; margin-top: 2px; }
.section-title { font-weight: 600; margin: 18px 0 10px; font-size: 14px; }
.ev-head { display: flex; align-items: center; gap: 6px; }
.ev-status { font-size: 12px; color: var(--el-text-color-secondary); }
.ev-body { font-size: 13px; margin-top: 2px; }
.ev-diff { margin-top: 4px; font-size: 12px; }
.ev-diff-row { display: flex; align-items: baseline; gap: 6px; line-height: 1.9; }
.ev-diff-label { color: var(--el-text-color-secondary); flex: 0 0 56px; }
.ev-diff-from { color: var(--el-text-color-secondary); text-decoration: line-through; word-break: break-all; }
.ev-diff-arrow { color: var(--el-text-color-placeholder); }
.ev-diff-row span:last-child { word-break: break-all; }
.req-card { border: 1px solid var(--el-border-color-lighter); border-radius: 6px; padding: 10px; margin-bottom: 10px; }
.req-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.req-event { border-top: 1px dashed var(--el-border-color-lighter); padding: 8px 0; }
.req-event-main { display: flex; align-items: center; gap: 8px; font-size: 13px; }
.req-event-body { font-size: 13px; margin-top: 4px; }
.req-event-review { font-size: 12px; color: var(--el-color-success); margin-top: 2px; }
.req-event-meta { font-size: 12px; margin-top: 2px; }
.req-att { margin-top: 4px; display: flex; flex-direction: column; gap: 2px; }
.att-link { font-size: 12px; color: var(--el-color-primary); text-decoration: none; }
.att-link:hover { text-decoration: underline; }
</style>
