<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { CopyDocument, Download, View } from "@element-plus/icons-vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { orgApi, type PointLog, type TimeSlot } from "@/api";
import MemberSelect from "./MemberSelect.vue";
import DateRangeQuick from "../DateRangeQuick.vue";

const props = defineProps<{ orgId: string }>();

const list = ref<PointLog[]>([]);
const total = ref(0);
const loading = ref(false);
const loadingMore = ref(false);
const recalcing = ref(false);

/* ---------- 原地修正（激活流水可更正分值/模板/时段/日期/备注，完整留痕） ---------- */
const correctionVisible = ref(false);
const correcting = ref(false);
const correctionId = ref("");
const correctionPoint = ref(0);
const correctionTplId = ref("");
const correctionSlotId = ref("");
const correctionLogDate = ref("");
const correctionNote = ref("");
const correctionReason = ref("");
const correctionTemplates = ref<{ id: string; name: string; point: number; minPoint: number | null; maxPoint: number | null }[]>([]);

/** 加载积分模板（修正时选择模板用） */
async function loadTemplates() {
  const data = await orgApi.listTemplates(props.orgId, { page: 1, pageSize: 100 }).catch(() => null);
  correctionTemplates.value = data?.list ?? [];
}

/** 打开修正对话框（仅激活流水可用） */
function openCorrection(row: PointLog) {
  correctionId.value = row.id;
  correctionPoint.value = row.point;
  correctionTplId.value = row.pointTemplate?.id ?? "";
  correctionSlotId.value = row.timeSlot?.id ?? "";
  correctionLogDate.value = row.logDate ? fmtDayLocal(row.logDate) : "";
  correctionNote.value = row.note ?? "";
  correctionReason.value = "";
  correctionVisible.value = true;
}

async function doCorrection() {
  if (!correctionId.value) return;

  const tpl = correctionTemplates.value.find((t) => t.id === correctionTplId.value);
  if (correctionTplId.value && tpl && tpl.minPoint != null && tpl.maxPoint != null) {
    if (correctionPoint.value < tpl.minPoint || correctionPoint.value > tpl.maxPoint) {
      ElMessage.error(`分值需在 ${tpl.minPoint} ~ ${tpl.maxPoint} 之间`);
      return;
    }
  }

  correcting.value = true;
  try {
    await orgApi.archivePointLog(
      correctionId.value,
      true,
      correctionReason.value.trim() || undefined,
      {
        point: correctionPoint.value,
        ...(correctionTplId.value && { pointTemplateId: correctionTplId.value }),
        ...(correctionSlotId.value && { timeSlotId: correctionSlotId.value }),
        ...(correctionNote.value.trim() && { note: correctionNote.value.trim() }),
        ...(correctionLogDate.value.trim() && { logDate: correctionLogDate.value.trim() }),
      }
    );
    ElMessage.success("已修正");
    correctionVisible.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "修正失败");
  } finally {
    correcting.value = false;
  }
}

/** 当前页码（用于“加载更多”追加） */
let currentPage = 1;
/** 是否还有更多数据 */
const hasMore = ref(true);

/** 按流水重算组织全部成员余额（修复历史余额与流水不一致） */
async function recalcBalance() {
  try {
    await ElMessageBox.confirm(
      "将把全部成员余额重算为各自有效流水之和（用于修复历史遗留的余额不一致）。确定执行？",
      "按流水重算余额",
      { type: "warning", confirmButtonText: "重算", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  recalcing.value = true;
  try {
    const r = await orgApi.recalcPointBalance(props.orgId);
    if (r.fixed) {
      const lines = r.changed.slice(0, 10).map((c) => `${c.name}：${c.before} → ${c.after}`);
      ElMessageBox.alert(
        `<div style="font-size:13px;line-height:1.8">已扫描 ${r.scanned} 名成员，修正 ${r.fixed} 人${r.orphanRemoved ? `，清理孤立余额行 ${r.orphanRemoved} 条` : ""}：<br/>${lines.join("<br/>")}${r.fixed > lines.length ? "<br/>…" : ""}</div>`,
        "重算完成",
        { dangerouslyUseHTMLString: true, confirmButtonText: "知道了" }
      );
    } else {
      ElMessage.success(`已扫描 ${r.scanned} 名成员，余额全部一致，无需修正`);
    }
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "重算失败");
  } finally {
    recalcing.value = false;
  }
}
const query = reactive({
  orgMemberId: "",
  pageSize: 50, // 首屏一次多加载一些，减少翻页次数
  type: "" as "" | "active" | "archive",
  timeSlotId: "",
});
const dateRange = ref<[string, string] | null>(null);

/* 时段筛选选项（含停用，历史流水可能关联） */
const timeSlots = ref<TimeSlot[]>([]);

function slotLabel(s: TimeSlot) {
  return s.startTime && s.endTime ? `${s.name}（${s.startTime}~${s.endTime}）` : s.name;
}

async function loadTimeSlots() {
  const data = await orgApi.listTimeSlots(props.orgId, { page: 1, pageSize: 100 }).catch(() => null);
  timeSlots.value = data?.list ?? [];
}

function buildParams() {
  const [startDate, endDate] = dateRange.value ?? [];
  return {
    orgMemberId: query.orgMemberId || undefined,
    startDate: startDate || undefined,
    endDate: endDate || undefined,
    type: (query.type || undefined) as "active" | "archive" | undefined,
    timeSlotId: query.timeSlotId || undefined,
  };
}

/** 加载第一页（替换当前列表，用于初始化与筛选后刷新） */
async function load() {
  currentPage = 1;
  hasMore.value = true;
  list.value = [];
  await loadPage(currentPage);
}

/** 加载指定页并追加到列表（“加载更多”用） */
async function loadPage(page: number) {
  loading.value = page === 1;
  loadingMore.value = page > 1;
  try {
    const data = await orgApi.listPointLogs(props.orgId, {
      ...buildParams(),
      page,
      pageSize: query.pageSize,
    });
    if (page === 1) {
      list.value = data.list;
    } else {
      list.value = [...list.value, ...data.list];
    }
    total.value = data.total;
    hasMore.value = list.value.length < data.total;
  } finally {
    loading.value = false;
    loadingMore.value = false;
  }
}

/** 加载更多（追加下一页） */
async function loadMore() {
  if (loadingMore.value || !hasMore.value) return;
  currentPage += 1;
  await loadPage(currentPage);
}

function applyFilter() {
  load();
}

function resetFilter() {
  query.orgMemberId = "";
  query.type = "";
  query.timeSlotId = "";
  dateRange.value = null;
  load();
}

/** 导出当前筛选条件下的流水 CSV */
function exportCsv() {
  const a = document.createElement("a");
  a.href = orgApi.exportPointLogsUrl(props.orgId, buildParams());
  a.click();
}

function fmtTime(d: string) {
  return new Date(d).toLocaleString("zh-CN", { hour12: false });
}

/** 本地日期 YYYY-MM-DD（业务发生日期；避免 toISOString 时区偏移一天） */
function fmtDayLocal(d: string) {
  const x = new Date(d);
  if (isNaN(x.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}

/* ---------- 流水详情 ---------- */
const detailVisible = ref(false);
const detailLoading = ref(false);
const detail = ref<PointLog | null>(null);

async function openDetail(row: PointLog) {
  detailVisible.value = true;
  detailLoading.value = true;
  detail.value = null;
  try {
    detail.value = await orgApi.getPointLog(row.id);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "获取详情失败");
    detailVisible.value = false;
  } finally {
    detailLoading.value = false;
  }
}

/* ---------- 流水归档/恢复（归档 = 该笔不进入余额计算） ---------- */
const selectedLogs = ref<PointLog[]>([]);

function onSelectionChange(rows: PointLog[]) {
  selectedLogs.value = rows;
}

async function toggleArchive(row: PointLog) {
  const toArchive = row.active; // active 流水 → 本次归档；归档流水 → 本次恢复
  const targetActive = !toArchive;
  let archiveReason: string | undefined;
  if (toArchive) {
    try {
      const { value } = await ElMessageBox.prompt(
        `归档后 ${row.point > 0 ? `+${row.point}` : row.point} 分将不计入余额，可随时恢复。请填写归档原因：`,
        "归档流水",
        {
          type: "warning",
          confirmButtonText: "确定归档",
          cancelButtonText: "取消",
          inputPlaceholder: "必填，1~100 字，如「错记需作废」",
          inputValidator: (v: string) => (v?.trim() ? true : "归档原因不能为空"),
        }
      );
      archiveReason = value?.trim();
    } catch {
      return; // 用户取消
    }
  } else {
    try {
      const { value } = await ElMessageBox.prompt(
        `恢复后该笔分值将重新计入余额。恢复原因将作为该得分的最新备注：`,
        "恢复流水",
        {
          type: "warning",
          confirmButtonText: "确定恢复",
          cancelButtonText: "取消",
          inputPlaceholder: "必填，1~100 字，如「录入有误已更正」",
          inputValidator: (v: string) => (v?.trim() ? true : "恢复原因不能为空"),
        }
      );
      archiveReason = value?.trim();
    } catch {
      return; // 用户取消
    }
  }
  try {
    await orgApi.archivePointLog(row.id, targetActive, archiveReason);
    ElMessage.success(toArchive ? "已归档" : "已恢复");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : (toArchive ? "归档失败" : "恢复失败"));
  }
}

/** 批量归档/恢复：toArchive=true 归档所选 active 流水（统一原因），false 恢复所选归档流水 */
async function batchToggleArchive(toArchive: boolean) {
  const rows = selectedLogs.value.filter((r) => r.active === toArchive);
  if (!rows.length) {
    ElMessage.info(toArchive ? "所选流水均已计入计算（未归档）" : "所选流水均未计入计算（已归档）");
    return;
  }
  let archiveReason: string | undefined;
  if (toArchive) {
    try {
      const { value } = await ElMessageBox.prompt(
        `将对所选 ${rows.length} 条流水执行归档，对应分值将不计入余额，可随时恢复。请填写统一的归档原因：`,
        "批量归档",
        {
          type: "warning",
          confirmButtonText: "确定归档",
          cancelButtonText: "取消",
          inputPlaceholder: "必填，1~100 字",
          inputValidator: (v: string) => (v?.trim() ? true : "归档原因不能为空"),
        }
      );
      archiveReason = value?.trim();
    } catch {
      return; // 用户取消
    }
  } else {
    try {
      const { value } = await ElMessageBox.prompt(
        `将恢复所选 ${rows.length} 条流水，恢复原因将作为各得分的最新备注。请填写统一的恢复原因：`,
        "批量恢复",
        {
          type: "warning",
          confirmButtonText: "确定恢复",
          cancelButtonText: "取消",
          inputPlaceholder: "必填，1~100 字",
          inputValidator: (v: string) => (v?.trim() ? true : "恢复原因不能为空"),
        }
      );
      archiveReason = value?.trim();
    } catch {
      return; // 用户取消
    }
  }
  let success = 0;
  let failed = 0;
  for (const r of rows) {
    try {
      await orgApi.archivePointLog(r.id, !toArchive, archiveReason);
      success++;
    } catch {
      failed++;
    }
  }
  if (failed) ElMessage.warning(`批量完成：成功 ${success} 条，失败 ${failed} 条`);
  else ElMessage.success(toArchive ? `已归档 ${success} 条流水` : `已恢复 ${success} 条流水`);
  load();
}

function rowClass({ row }: { row: PointLog }) {
  return row.active ? "" : "archived-row";
}

function fmtSize(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(2)} MB`;
}

function isImage(mime: string) {
  return mime.startsWith("image/");
}

function downloadAttachment(id: string) {
  const a = document.createElement("a");
  a.href = orgApi.attachmentUrl(id, true);
  a.click();
}

function previewAttachment(id: string) {
  window.open(orgApi.attachmentUrl(id), "_blank");
}

onMounted(() => {
  load();
  loadTimeSlots();
  loadTemplates();
});
/* 供父组件在 tab 切换时刷新数据（跨 tab 操作保证一致性） */
defineExpose({ reload: load });
</script>

<template>
  <div>
    <div class="toolbar">
      <MemberSelect
        v-model="query.orgMemberId"
        :org-id="props.orgId"
        width="190px"
        placeholder="全部成员"
        @change="applyFilter"
      />
      <DateRangeQuick v-model="dateRange" width="260px" placeholder="日期" @change="applyFilter" />
      <el-select v-model="query.type" placeholder="全部类型" style="width: 130px" @change="applyFilter">
        <el-option label="全部类型" value="" />
        <el-option label="流水" value="active" />
        <el-option label="归档" value="archive" />
      </el-select>
      <el-select
        v-model="query.timeSlotId"
        placeholder="全部时段"
        clearable
        style="width: 170px"
        @change="applyFilter"
      >
        <el-option label="全部时段" value="" />
        <el-option v-for="s in timeSlots" :key="s.id" :value="s.id" :label="slotLabel(s)" />
      </el-select>
      <el-button @click="applyFilter">查询</el-button>
      <el-button @click="resetFilter">重置</el-button>
      <div class="spacer" />
      <el-button type="warning" plain :loading="recalcing" @click="recalcBalance">按流水重算余额</el-button>
      <el-button :disabled="!selectedLogs.length" @click="batchToggleArchive(true)">批量归档</el-button>
      <el-button :disabled="!selectedLogs.length" @click="batchToggleArchive(false)">批量恢复</el-button>
      <el-button type="success" plain :icon="Download" @click="exportCsv">导出 CSV</el-button>
    </div>

    <el-table :data="list" v-loading="loading" stripe @selection-change="onSelectionChange" :row-class-name="rowClass">
      <el-table-column type="selection" width="42" />
      <el-table-column label="成员" width="130">
        <template #default="{ row }">
          <span class="member-name">{{ row.orgMember?.name ?? row.snapshot?.memberName ?? "-" }}</span>
        </template>
      </el-table-column>
      <el-table-column label="变动" width="100">
        <template #default="{ row }">
          <span :class="row.point >= 0 ? 'delta plus' : 'delta minus'">
            {{ row.point > 0 ? `+${row.point}` : row.point }}
          </span>
        </template>
      </el-table-column>
      <el-table-column prop="note" label="备注" min-width="160">
        <template #default="{ row }">
          <span class="td-muted">{{ row.note || "-" }}</span>
          <div v-if="!row.active && row.archiveReason" class="archive-reason" :title="row.archiveReason">
            归档原因：{{ row.archiveReason }}
          </div>
        </template>
      </el-table-column>
      <el-table-column label="类型" min-width="150">
        <template #default="{ row }">
          <div class="type-cell">
            <el-tag :type="row.active ? 'primary' : 'info'" size="small" effect="light">
              {{ row.active ? "流水" : "归档" }}
            </el-tag>
            <el-tag
              v-if="row.pointTemplate"
              size="small"
              effect="plain"
              :type="row.pointTemplate.point >= 0 ? 'success' : 'danger'"
            >
              {{ row.pointTemplate.name }}
            </el-tag>
            <el-tooltip
              v-if="row.attachments?.length"
              :content="row.attachments.map((a) => a.fileName).join('、')"
              placement="top"
            >
              <span class="att-badge">📎 {{ row.attachments.length }}</span>
            </el-tooltip>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="时段" width="110">
        <template #default="{ row }">
          <span class="td-muted">{{ row.timeSlot?.name ?? "-" }}</span>
        </template>
      </el-table-column>
      <el-table-column label="时间" width="170">
        <template #default="{ row }">
          <span class="td-muted">{{ fmtTime(row.createdAt) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="140" fixed="right">
        <template #default="{ row }">
          <el-button size="small" type="primary" plain :icon="View" @click="openDetail(row)">详情</el-button>
          <el-button v-if="row.active" size="small" type="primary" plain @click="openCorrection(row)">修正</el-button>
          <el-button v-if="row.active" size="small" type="warning" plain @click="toggleArchive(row)">归档</el-button>
          <el-button v-else size="small" type="success" plain @click="toggleArchive(row)">恢复</el-button>
        </template>
      </el-table-column>
    </el-table>

    <div class="pager">
      <div v-if="list.length === 0 && total === 0" class="empty-hint">暂无流水</div>
      <div v-else-if="hasMore.value" class="load-more-bar">
        <el-button type="primary" :loading="loadingMore" @click="loadMore" icon="Plus">加载更多</el-button>
        <span class="load-more-tip">共 {{ total }} 条 · 已显示 {{ list.length }} 条</span>
      </div>
      <div v-else class="load-more-bar loaded-all">
        <span class="loaded-tip">已加载全部 {{ total }} 条</span>
      </div>
    </div>

    <!-- 流水详情 -->
    <el-dialog v-model="detailVisible" title="流水详情" width="560px">
      <div v-loading="detailLoading" class="detail-body">
        <template v-if="detail">
          <div class="detail-head">
            <span class="detail-member">{{ detail.orgMember?.name ?? detail.snapshot?.memberName ?? "-" }}</span>
            <span :class="detail.point >= 0 ? 'delta plus' : 'delta minus'" style="font-size: 24px">
              {{ detail.point > 0 ? `+${detail.point}` : detail.point }} 分
            </span>
            <el-tag :type="detail.active ? 'primary' : 'info'" size="small" effect="light">
              {{ detail.active ? "流水" : "归档" }}
            </el-tag>
          </div>
          <el-descriptions :column="2" border size="small" style="margin-top: 14px">
            <el-descriptions-item label="成员" :span="2">
              {{ detail.orgMember?.name ?? "-" }}
              <span v-if="detail.orgMember?.id" class="member-id">
                ID：{{ detail.orgMember.id }}
                <el-button text size="small" :icon="CopyDocument" class="copy-btn" @click="copyMemberId(detail.orgMember!.id)" />
              </span>
            </el-descriptions-item>
            <el-descriptions-item label="发生时间" :span="2">{{ fmtTime(detail.createdAt) }}</el-descriptions-item>
            <el-descriptions-item label="积分模板（当前）" :span="2">
              <template v-if="detail.pointTemplate">
                {{ detail.pointTemplate.name }}
                <span class="td-muted">（{{ detail.pointTemplate.point }} 分）</span>
              </template>
              <span v-else class="td-muted">未关联</span>
            </el-descriptions-item>
            <el-descriptions-item label="时段（当前）" :span="2">
              <template v-if="detail.timeSlot">
                {{ detail.timeSlot.name }}
                <span v-if="detail.timeSlot.startTime && detail.timeSlot.endTime" class="td-muted">
                  （{{ detail.timeSlot.startTime }}~{{ detail.timeSlot.endTime }}）
                </span>
              </template>
              <span v-else class="td-muted">未标记</span>
            </el-descriptions-item>
            <el-descriptions-item label="备注" :span="2">
              <span :class="detail.note ? '' : 'td-muted'">{{ detail.note || "（无）" }}</span>
            </el-descriptions-item>
            <el-descriptions-item v-if="!detail.active" label="归档原因" :span="2">
              <span :class="detail.archiveReason ? 'archive-reason-text' : 'td-muted'">{{ detail.archiveReason || "（未填写）" }}</span>
            </el-descriptions-item>
          </el-descriptions>

          <!-- 变动记录（归档/恢复留痕） -->
          <template v-if="detail.events?.length">
            <div class="detail-att-title">变动记录</div>
            <el-timeline style="padding-left: 2px">
              <el-timeline-item
                v-for="ev in detail.events"
                :key="ev.id"
                :type="ev.type === 'restore' ? 'success' : ev.type === 'correct' ? 'primary' : 'danger'"
                :timestamp="`${fmtTime(ev.createdAt)} · ${ev.operatorName ?? '系统'}`"
              >
                <el-tag :type="ev.type === 'restore' ? 'success' : ev.type === 'correct' ? 'primary' : 'danger'" size="small" effect="light">
                  {{ ev.type === "restore" ? "恢复" : ev.type === "correct" ? "修正" : "归档" }}
                </el-tag>
                <span :class="ev.content ? '' : 'td-muted'" style="margin-left: 6px">{{ ev.content || "（未填写原因）" }}</span>
              </el-timeline-item>
            </el-timeline>
          </template>

          <!-- 产生时状态快照（旧流水无快照则提示） -->
          <template v-if="detail.snapshot">
            <div class="detail-att-title">产生时状态</div>
            <el-descriptions :column="2" border size="small">
              <el-descriptions-item label="当时成员" :span="2">
                {{ detail.snapshot.memberName }}
                <span v-if="detail.orgMember && detail.snapshot.memberName !== detail.orgMember.name" class="stale-hint">（已改名）</span>
              </el-descriptions-item>
              <el-descriptions-item label="当时所在组" :span="2">
                <span v-if="detail.snapshot.groups.length">
                  {{ detail.snapshot.groups.map((g) => (g.work ? `${g.name} · ${g.work}` : g.name)).join("、") }}
                </span>
                <span v-else class="td-muted">未分组</span>
              </el-descriptions-item>
              <el-descriptions-item label="当时模板" :span="2">
                <template v-if="detail.snapshot.templateName">
                  {{ detail.snapshot.templateName }}
                  <span v-if="detail.snapshot.templatePoint != null" class="td-muted">（{{ detail.snapshot.templatePoint }} 分）</span>
                  <span v-if="detail.pointTemplate && detail.snapshot.templateName !== detail.pointTemplate.name" class="stale-hint">（与当前不同）</span>
                </template>
                <span v-else class="td-muted">未关联</span>
              </el-descriptions-item>
              <el-descriptions-item label="当时时段" :span="2">
                <template v-if="detail.snapshot.timeSlotName">
                  {{ detail.snapshot.timeSlotName }}
                  <span v-if="detail.snapshot.timeSlotRange" class="td-muted">（{{ detail.snapshot.timeSlotRange }}）</span>
                </template>
                <span v-else class="td-muted">未标记</span>
              </el-descriptions-item>
              <el-descriptions-item label="余额变动" :span="2">
                {{ detail.snapshot.balanceBefore }} →
                <b :class="detail.point >= 0 ? 'delta plus' : 'delta minus'">
                  {{ detail.point > 0 ? `+${detail.point}` : detail.point }}
                </b>
                → {{ detail.snapshot.balanceAfter }}
              </el-descriptions-item>
              <el-descriptions-item v-if="detail.snapshot.operator" label="操作人" :span="2">
                <el-tag v-if="!detail.snapshot.operator.id && detail.snapshot.operator.name === '系统'" size="small" type="warning" effect="light">系统（定时任务）</el-tag>
                <template v-else>
                  {{ detail.snapshot.operator.name ?? "未知" }}
                  <span v-if="detail.snapshot.operator.id" class="op-id">#{{ detail.snapshot.operator.id.slice(-6) }}</span>
                </template>
              </el-descriptions-item>
            </el-descriptions>
          </template>
          <div v-else class="no-snapshot-hint">
            ⓘ 该流水产生于快照功能上线前，未记录当时状态；上方模板 / 时段为当前数据。
          </div>

          <div class="detail-att-title">附件（{{ detail.attachments?.length ?? 0 }}）</div>
          <div v-if="!detail.attachments?.length" class="td-muted" style="font-size: 13px">无附件</div>
          <div v-else class="att-list">
            <div v-for="a in detail.attachments" :key="a.id" class="att-item">
              <span class="att-icon">{{ isImage(a.mimeType) ? "🖼️" : "📄" }}</span>
              <div class="att-info">
                <span class="att-name">{{ a.fileName }}</span>
                <span class="att-size">{{ fmtSize(a.fileSize) }}</span>
              </div>
              <div class="att-ops">
                <el-button v-if="isImage(a.mimeType)" size="small" text :icon="View" @click="previewAttachment(a.id)">预览</el-button>
                <el-button size="small" text type="primary" :icon="Download" @click="downloadAttachment(a.id)">下载</el-button>
              </div>
            </div>
          </div>
        </template>
      </div>
      <template #footer>
        <el-button @click="detailVisible = false">关闭</el-button>
      </template>
    </el-dialog>

    <!-- 原地修正对话框（激活流水可更正分值/模板/时段/日期/备注，完整留痕） -->
    <el-dialog v-model="correctionVisible" title="修正积分流水" width="560px">
      <div class="detail-body">
        <el-form label-width="110px" label-position="left">
          <el-form-item label="分值">
            <el-input-number
              v-model.number="correctionPoint"
              :min="-999999"
              :max="999999"
              precision="2"
              placeholder="正=加分，负=扣分"
            />
          </el-form-item>
          <el-form-item label="积分模板">
            <el-select v-model="correctionTplId" placeholder="保持当前模板" filterable>
              <el-option label="保持当前" value="" />
              <el-option
                v-for="t in correctionTemplates"
                :key="t.id"
                :value="t.id"
                :label="`${t.name}（${t.point} 分）`"
                :disabled="!t.active"
              />
            </el-select>
          </el-form-item>
          <el-form-item label="时段">
            <el-select v-model="correctionSlotId" placeholder="保持当前时段" filterable>
              <el-option label="保持当前" value="" />
              <el-option v-for="s in timeSlots" :key="s.id" :value="s.id" :label="slotLabel(s)" />
            </el-select>
          </el-form-item>
          <el-form-item label="发生日期">
            <el-date-picker
              v-model="correctionLogDate"
              type="date"
              value-format="yyyy-MM-dd"
              placeholder="保持当前日期"
            />
          </el-form-item>
          <el-form-item label="备注（选填）">
            <el-input v-model="correctionNote" type="textarea" rows="2" maxlength="100" show-word-limit />
          </el-form-item>
          <el-form-item label="修正说明（选填）">
            <el-input v-model="correctionReason" type="textarea" rows="2" maxlength="100" show-word-limit
              placeholder="说明修正理由，将作为变更留痕" />
          </el-form-item>
        </el-form>
      </div>
      <template #footer>
        <el-button @click="correctionVisible = false">取消</el-button>
        <el-button type="primary" :loading="correcting" @click="doCorrection">确认修正</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.member-name {
  font-weight: 500;
}
.type-cell {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.delta {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.delta.plus {
  color: #22a05c;
}
.delta.minus {
  color: #e5484d;
}
.att-badge {
  cursor: default;
  font-size: 12px;
  line-height: 18px;
  padding: 0 6px;
  border-radius: 9px;
  background: var(--el-fill-color);
  color: var(--app-text-muted);
}
.detail-body {
  min-height: 160px;
}
.detail-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.detail-member {
  font-size: 17px;
  font-weight: 600;
}
.detail-att-title {
  margin-top: 16px;
  margin-bottom: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--app-text);
}
.att-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.att-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 10px;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
}
.att-icon {
  font-size: 18px;
}
.att-info {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
}
.att-name {
  font-size: 13px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.att-size {
  font-size: 12px;
  color: var(--app-text-muted);
}
.att-ops {
  flex-shrink: 0;
}
.archive-reason {
  margin-top: 2px;
  font-size: 12px;
  color: #b8860b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 320px;
}
.member-id {
  margin-left: 8px;
  font-size: 12px;
  color: #909399;
  word-break: break-all;
}
.copy-btn {
  height: auto;
  padding: 0 2px;
  color: #909399;
}
.no-snapshot-hint {
  margin-top: 12px;
  font-size: 12px;
  color: #909399;
  background: #f5f7fa;
  border-radius: 4px;
  padding: 8px 10px;
}
.stale-hint {
  margin-left: 4px;
  font-size: 12px;
  color: #909399;
}
.op-id {
  margin-left: 6px;
  font-size: 11px;
  color: var(--el-text-color-placeholder);
  font-family: monospace;
}
.archive-reason-text {
  color: #b8860b;
}
/* 归档流水行淡化 */
:deep(.archived-row) {
  opacity: 0.55;
}
.pager { display: flex; justify-content: center; gap: 12px; padding: 16px 0; }
.load-more-bar { display: flex; align-items: center; gap: 10px; }
.load-more-tip { color: var(--app-text-muted); font-size: 13px; }
.loaded-tip { color: var(--app-text-muted); font-size: 13px; }
.empty-hint { text-align: center; color: var(--app-text-muted); padding: 24px 0; font-size: 14px; }
</style>
