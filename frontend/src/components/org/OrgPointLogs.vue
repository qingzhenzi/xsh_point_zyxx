<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { Download, View } from "@element-plus/icons-vue";
import { ElMessage } from "element-plus";
import { orgApi, type PointLog, type TimeSlot } from "@/api";
import MemberSelect from "./MemberSelect.vue";

const props = defineProps<{ orgId: string }>();

const list = ref<PointLog[]>([]);
const total = ref(0);
const loading = ref(false);
const query = reactive({
  orgUserId: "",
  page: 1,
  pageSize: 20,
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
    orgUserId: query.orgUserId || undefined,
    startDate: startDate || undefined,
    endDate: endDate || undefined,
    type: (query.type || undefined) as "active" | "archive" | undefined,
    timeSlotId: query.timeSlotId || undefined,
  };
}

async function load() {
  loading.value = true;
  try {
    const data = await orgApi.listPointLogs(props.orgId, {
      ...buildParams(),
      page: query.page,
      pageSize: query.pageSize,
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
  query.orgUserId = "";
  query.type = "";
  query.timeSlotId = "";
  dateRange.value = null;
  query.page = 1;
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
});
</script>

<template>
  <div>
    <div class="toolbar">
      <MemberSelect
        v-model="query.orgUserId"
        :org-id="props.orgId"
        width="190px"
        placeholder="全部成员"
        @change="applyFilter"
      />
      <el-date-picker
        v-model="dateRange"
        type="daterange"
        range-separator="至"
        start-placeholder="开始日期"
        end-placeholder="结束日期"
        value-format="YYYY-MM-DD"
        style="width: 260px"
        @change="applyFilter"
      />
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
      <el-button type="success" plain :icon="Download" @click="exportCsv">导出 CSV</el-button>
    </div>

    <el-table :data="list" v-loading="loading" stripe>
      <el-table-column label="成员" width="130">
        <template #default="{ row }">
          <span class="member-name">{{ row.orgUser?.name ?? "-" }}</span>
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
      <el-table-column label="操作" width="90" fixed="right">
        <template #default="{ row }">
          <el-button size="small" type="primary" plain :icon="View" @click="openDetail(row)">详情</el-button>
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

    <!-- 流水详情 -->
    <el-dialog v-model="detailVisible" title="流水详情" width="560px">
      <div v-loading="detailLoading" class="detail-body">
        <template v-if="detail">
          <div class="detail-head">
            <span class="detail-member">{{ detail.orgUser?.name ?? "-" }}</span>
            <span :class="detail.point >= 0 ? 'delta plus' : 'delta minus'" style="font-size: 24px">
              {{ detail.point > 0 ? `+${detail.point}` : detail.point }} 分
            </span>
            <el-tag :type="detail.active ? 'primary' : 'info'" size="small" effect="light">
              {{ detail.active ? "流水" : "归档" }}
            </el-tag>
          </div>
          <el-descriptions :column="2" border size="small" style="margin-top: 14px">
            <el-descriptions-item label="积分模板" :span="2">
              <template v-if="detail.pointTemplate">
                {{ detail.pointTemplate.name }}
                <span class="td-muted">（{{ detail.pointTemplate.point }} 分）</span>
              </template>
              <span v-else class="td-muted">未关联</span>
            </el-descriptions-item>
            <el-descriptions-item label="时段" :span="2">
              <template v-if="detail.timeSlot">
                {{ detail.timeSlot.name }}
                <span v-if="detail.timeSlot.startTime && detail.timeSlot.endTime" class="td-muted">
                  （{{ detail.timeSlot.startTime }}~{{ detail.timeSlot.endTime }}）
                </span>
              </template>
              <span v-else class="td-muted">未标记</span>
            </el-descriptions-item>
            <el-descriptions-item label="发生时间" :span="2">{{ fmtTime(detail.createdAt) }}</el-descriptions-item>
            <el-descriptions-item label="备注" :span="2">
              <span :class="detail.note ? '' : 'td-muted'">{{ detail.note || "（无）" }}</span>
            </el-descriptions-item>
          </el-descriptions>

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
</style>
