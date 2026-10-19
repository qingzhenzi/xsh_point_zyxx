<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import { CopyDocument, Download, View } from "@element-plus/icons-vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { orgApi, type OrgMember, type PointLog, type PointLogSnapshot } from "@/api";
import EChart from "../charts/EChart.vue";
import DateRangeQuick from "../DateRangeQuick.vue";

const props = defineProps<{ orgId: string; member: OrgMember | null }>();

/* 下钻时只传 {id}，拿到 stats 后用完整 user 信息回填显示（遮蔽 props.member） */
const resolved = ref<{ name?: string; description?: string | null; active?: boolean; createdAt?: string } | null>(null);
const member = computed(() => ({ ...props.member, ...(resolved.value ?? {}) }) as OrgMember);
const visible = defineModel<boolean>({ default: false });

const loading = ref(false);
const balance = ref(0);
const summary = ref<Record<string, any>>({});
const trend = ref<{ date: string; delta: number; cumulative: number }[]>([]);
const templateStats = ref<{ id: string | null; name: string; earned: number; spent: number; count: number }[]>([]);

/* 趋势粒度：day | month */
const granularity = ref<"day" | "month">("day");

/* 流水筛选（年月日） */
const logRange = ref<[string, string] | null>(null);
const logPage = ref(1);
const logPageSize = 8;
const logTotal = ref(0);
const logs = ref<PointLog[]>([]);
const logsLoading = ref(false);

const summaryCards = computed(() => [
  { label: "当前余额", value: balance.value, cls: "strong" },
  { label: "累计获得", value: `+${summary.value.earned ?? 0}`, cls: "plus" },
  { label: "累计扣除", value: summary.value.spent ?? 0, cls: "minus" },
  {
    label: "已归档流水",
    value: `${summary.value.archiveCount ?? 0} 条 / ${summary.value.archiveTotal ?? 0} 分`,
    tip: "归档流水不计入余额与走势，可恢复",
    cls: "muted",
  },
]);

/** 按粒度聚合趋势数据 */
const aggregated = computed(() => {
  if (granularity.value === "day") return trend.value;
  const map = new Map<string, { date: string; delta: number; cumulative: number }>();
  for (const t of trend.value) {
    const key = t.date.slice(0, 7);
    const cur = map.get(key);
    if (cur) {
      cur.delta += t.delta;
      cur.cumulative = t.cumulative; // 月内最后一天的累计即月末累计
    } else {
      map.set(key, { date: key, delta: t.delta, cumulative: t.cumulative });
    }
  }
  return [...map.values()];
});

const trendOption = computed(() => {
  const data = aggregated.value;
  return {
    tooltip: { trigger: "axis" },
    legend: { data: ["净变动", "累计余额"], top: 0 },
    grid: { left: 8, right: 8, top: 30, bottom: 8, containLabel: true },
    xAxis: {
      type: "category",
      data: data.map((t) => t.date),
      axisLabel: {
        formatter: (v: string) => (granularity.value === "month" ? v : v.slice(5)),
      },
    },
    yAxis: { type: "value", splitLine: { lineStyle: { type: "dashed" } } },
    series: [
      {
        name: "净变动",
        type: "bar",
        data: data.map((t) => t.delta),
        itemStyle: {
          // 正绿负红
          color: (p: { value: number }) => (p.value >= 0 ? "#3fbf7f" : "#e5484d"),
        },
        barMaxWidth: 18,
      },
      {
        name: "累计余额",
        type: "line",
        data: data.map((t) => t.cumulative),
        smooth: true,
        showSymbol: data.length <= 40,
        lineStyle: { width: 2, color: "#409eff" },
        areaStyle: { opacity: 0.08, color: "#409eff" },
      },
    ],
  };
});

const templateOption = computed(() => {
  const stats = templateStats.value;
  if (!stats.length) return null;
  return {
    tooltip: { trigger: "axis", formatter: (ps: any[]) => {
      const t = stats[ps[0].dataIndex];
      return `${t.name}<br/>获得 +${t.earned}　扣除 ${Math.abs(t.spent)}<br/>共 ${t.count} 次`;
    } },
    grid: { left: 8, right: 20, top: 8, bottom: 8, containLabel: true },
    xAxis: { type: "value", splitLine: { lineStyle: { type: "dashed" } } },
    yAxis: {
      type: "category",
      data: stats.map((t) => t.name),
      inverse: true,
      axisLabel: { width: 90, overflow: "truncate" },
    },
    series: [
      { name: "获得", type: "bar", stack: "s", data: stats.map((t) => t.earned), color: "#3fbf7f", barMaxWidth: 16 },
      { name: "扣除", type: "bar", stack: "s", data: stats.map((t) => t.spent), color: "#e5484d", barMaxWidth: 16 },
    ],
  };
});

async function loadStats() {
  if (!props.member) return;
  loading.value = true;
  try {
    const s = await orgApi.memberStats(props.member.id);
    resolved.value = s.user;
    balance.value = s.balance;
    summary.value = s.summary;
    trend.value = s.trend;
    templateStats.value = s.templateStats;
  } finally {
    loading.value = false;
  }
}

async function loadLogs() {
  if (!props.member) return;
  logsLoading.value = true;
  try {
    const [startDate, endDate] = logRange.value ?? [];
    const data = await orgApi.listPointLogs(props.orgId, {
      orgMemberId: props.member.id,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      type: (logFilter.type || undefined) as "active" | "archive" | undefined,
      direction: (logFilter.direction || undefined) as "plus" | "minus" | undefined,
      page: logPage.value,
      pageSize: logPageSize,
    });
    logs.value = data.list;
    logTotal.value = data.total;
  } finally {
    logsLoading.value = false;
  }
}

/** 流水明细筛选（类型：全部/流水/归档；方向：全部/加分/扣分） */
const logFilter = reactive({ type: "", direction: "" });

/** 流水明细默认折叠，展开后加载并查看全部 */
const logsOpen = ref(false);
const logsLoaded = ref(false);
function toggleLogs() {
  logsOpen.value = !logsOpen.value;
  if (logsOpen.value && !logsLoaded.value) {
    logsLoaded.value = true;
    loadLogs();
  }
}
function applyLogFilter() {
  logPage.value = 1;
  loadLogs();
}

function isImage(mime: string) {
  return mime.startsWith("image/");
}
function fmtSize(bytes: number) {
  if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + " KB";
  return bytes + " B";
}
function downloadAttachment(id: string) {
  const a = document.createElement("a");
  a.href = orgApi.attachmentUrl(id, true);
  a.click();
}
function previewAttachment(id: string) {
  window.open(orgApi.attachmentUrl(id), "_blank");
}

/* 复制成员系统 ID */
async function copyMemberId(id: string) {
  try {
    await navigator.clipboard.writeText(id);
    ElMessage.success("已复制成员 ID");
  } catch {
    await ElMessageBox.alert(id, "成员 ID（请手动复制）", { confirmButtonText: "关闭" }).catch(() => {});
  }
}

/* ---------- 流水行详情（含产生时状态快照） ---------- */
const logDetailVisible = ref(false);
const logDetailLoading = ref(false);
const logDetail = ref<PointLog | null>(null);

async function openLogDetail(row: PointLog) {
  logDetailVisible.value = true;
  logDetailLoading.value = true;
  logDetail.value = null;
  try {
    logDetail.value = await orgApi.getPointLog(row.id);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "获取详情失败");
    logDetailVisible.value = false;
  } finally {
    logDetailLoading.value = false;
  }
}

/** 快照文本化：组及组内工作列表 */
function snapshotGroupsText(snap: PointLogSnapshot) {
  if (!snap.groups.length) return "未分组";
  return snap.groups.map((g) => (g.work ? `${g.name} · ${g.work}` : g.name)).join("、");
}

/* ---------- 流水归档/恢复（归档 = 该笔不进入余额计算，需填写原因） ---------- */
async function toggleLogArchive(row: PointLog) {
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
    await Promise.all([loadStats(), loadLogs()]);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : (toArchive ? "归档失败" : "恢复失败"));
  }
}

function fmtTime(d?: string | null) {
  return d ? new Date(d).toLocaleString("zh-CN", { hour12: false }) : "-";
}
function fmtDay(d?: string | null) {
  return d ? new Date(d).toLocaleDateString("zh-CN") : "-";
}

watch(
  () => [visible.value, props.member?.id],
  ([v]) => {
    if (v && props.member) {
      resolved.value = null;
      granularity.value = "day";
      logRange.value = null;
      logPage.value = 1;
      logsOpen.value = false;
      logsLoaded.value = false;
      loadStats();
    }
  }
);
watch(logRange, () => {
  logPage.value = 1;
  loadLogs();
});
</script>

<template>
  <el-drawer v-model="visible" size="680px" :title="member ? `成员详情 - ${member.name}` : '成员详情'">
    <div v-loading="loading" class="drawer-body">
      <template v-if="member">
        <!-- 基本信息 -->
        <div class="info-row">
          <span class="info-name">{{ member.name }}</span>
          <el-tag :type="member.active ? 'success' : 'danger'" size="small" effect="light">
            {{ member.active ? "启用" : "停用" }}
          </el-tag>
          <span class="info-email">{{ summary?.user?.boundEmail ? " · " + summary.user.boundEmail : " · 未绑定账号" }}</span>
        </div>
        <div class="info-row member-id-row">
          <span class="member-id">ID：{{ member.id }}</span>
          <el-button text size="small" :icon="CopyDocument" class="copy-btn" @click="copyMemberId(member.id)">复制</el-button>
        </div>
        <p v-if="member.description" class="info-desc">{{ member.description }}</p>
        <p class="info-meta">加入时间：{{ fmtTime(member.createdAt) }}</p>

        <!-- 统计卡片 -->
        <div class="stat-cards">
          <div v-for="c in summaryCards" :key="c.label" class="stat-card" :title="c.tip || undefined">
            <span class="stat-label">{{ c.label }}</span>
            <span class="stat-value" :class="c.cls">{{ c.value }}</span>
          </div>
        </div>
        <p class="info-meta">
          共 {{ summary.logCount ?? 0 }} 条流水，覆盖 {{ summary.activeDays ?? 0 }} 天
          <template v-if="summary.firstLogAt">；首次 {{ fmtDay(summary.firstLogAt) }}，最近 {{ fmtDay(summary.lastLogAt) }}</template>
        </p>

        <!-- 趋势图 -->
        <div class="section-head">
          <span class="section-title">积分走势</span>
          <el-radio-group v-model="granularity" size="small">
            <el-radio-button value="day">按日</el-radio-button>
            <el-radio-button value="month">按月</el-radio-button>
          </el-radio-group>
        </div>
        <EChart v-if="aggregated.length" :option="trendOption" height="240px" />
        <div v-else class="empty-chart td-muted">暂无流水数据</div>

        <!-- 模板分布 -->
        <div class="section-head">
          <span class="section-title">模板分布（获得 / 扣除）</span>
        </div>
        <EChart v-if="templateOption" :option="templateOption" height="200px" />
        <div v-else class="empty-chart td-muted">暂无模板数据</div>

        <!-- 流水明细（日期/类型/方向筛选；默认折叠，展开查看全部） -->
        <div class="section-head logs-collapse" @click="toggleLogs">
          <span class="section-title">
            流水明细
            <span v-if="summary?.logCount" class="logs-total">{{ summary.logCount }} 笔</span>
          </span>
          <span class="logs-arrow" :class="{ open: logsOpen }">▾</span>
        </div>
        <template v-if="logsOpen">
          <div class="log-filters">
            <el-select v-model="logFilter.type" size="small" style="width: 96px" @change="applyLogFilter">
              <el-option label="全部状态" value="" />
              <el-option label="计入中" value="active" />
              <el-option label="已归档" value="archive" />
            </el-select>
            <el-select v-model="logFilter.direction" size="small" style="width: 96px" @change="applyLogFilter">
              <el-option label="全部变动" value="" />
              <el-option label="仅加分" value="plus" />
              <el-option label="仅扣分" value="minus" />
            </el-select>
            <DateRangeQuick v-model="logRange" width="240px" size="small" placeholder="日期" @change="applyLogFilter" />
          </div>
        <el-table :data="logs" v-loading="logsLoading" size="small" stripe :row-class-name="({ row }) => (row.active ? '' : 'archived-row')" class="logs-table" @row-click="openLogDetail">
          <el-table-column label="时间" width="150">
            <template #default="{ row }">
              <span class="td-muted">{{ fmtTime(row.createdAt) }}</span>
            </template>
          </el-table-column>
          <el-table-column label="变动" width="70" align="right">
            <template #default="{ row }">
              <span :class="row.point >= 0 ? 'delta plus' : 'delta minus'">
                {{ row.point > 0 ? `+${row.point}` : row.point }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="类型" min-width="110">
            <template #default="{ row }">
              <el-tag :type="row.active ? 'primary' : 'info'" size="small" effect="light">
                {{ row.active ? "流水" : "归档" }}
              </el-tag>
              <el-tag v-if="row.pointTemplate" size="small" effect="plain" class="log-tpl">
                {{ row.pointTemplate.name }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="note" label="备注" min-width="110" show-overflow-tooltip>
            <template #default="{ row }">
              <span class="td-muted">{{ row.note || "-" }}</span>
              <div v-if="!row.active && row.archiveReason" class="archive-reason" :title="row.archiveReason">
                归档原因：{{ row.archiveReason }}
              </div>
            </template>
          </el-table-column>
          <el-table-column label="附件" width="56" align="center">
            <template #default="{ row }">
              <el-tooltip
                v-if="row.attachments?.length"
                :content="row.attachments.map((a) => a.fileName).join('、')"
                placement="top"
              >
                <span class="att-badge">📎 {{ row.attachments.length }}</span>
              </el-tooltip>
              <span v-else class="td-muted">-</span>
            </template>
          </el-table-column>
          <el-table-column label="操作" width="76" fixed="right">
            <template #default="{ row }">
              <el-button
                v-if="row.active"
                link
                type="warning"
                size="small"
                @click="toggleLogArchive(row)"
              >归档</el-button>
              <el-button v-else link type="success" size="small" @click="toggleLogArchive(row)">恢复</el-button>
            </template>
          </el-table-column>
        </el-table>
        <div class="pager">
          <el-pagination
            layout="total, prev, pager, next"
            :total="logTotal"
            :page-size="logPageSize"
            v-model:current-page="logPage"
            @current-change="loadLogs"
            small
          />
        </div>
        </template>
      </template>
    </div>

    <!-- 流水行详情（含产生时状态快照） -->
    <el-dialog v-model="logDetailVisible" title="流水详情" width="520px" append-to-body>
      <div v-loading="logDetailLoading" style="min-height: 120px">
        <template v-if="logDetail">
          <div style="display: flex; align-items: center; gap: 10px; margin-bottom: 12px">
            <span style="font-size: 15px; font-weight: 600">{{ logDetail.orgMember?.name ?? logDetail.snapshot?.memberName ?? "-" }}</span>
            <span :class="logDetail.point >= 0 ? 'delta plus' : 'delta minus'" style="font-size: 22px">
              {{ logDetail.point > 0 ? `+${logDetail.point}` : logDetail.point }} 分
            </span>
            <el-tag :type="logDetail.active ? 'primary' : 'info'" size="small" effect="light">
              {{ logDetail.active ? "流水" : "归档" }}
            </el-tag>
          </div>
          <el-descriptions :column="1" border size="small">
            <el-descriptions-item label="成员">
              {{ logDetail.orgMember?.name ?? "-" }}
              <span v-if="logDetail.orgMember?.id" class="member-id">
                ID：{{ logDetail.orgMember.id }}
                <el-button text size="small" :icon="CopyDocument" class="copy-btn" @click="copyMemberId(logDetail.orgMember!.id)" />
              </span>
            </el-descriptions-item>
            <el-descriptions-item label="发生时间">{{ fmtTime(logDetail.createdAt) }}</el-descriptions-item>
            <el-descriptions-item label="积分模板（当前）">
              <template v-if="logDetail.pointTemplate">
                {{ logDetail.pointTemplate.name }}
                <span class="td-muted">（{{ logDetail.pointTemplate.point }} 分）</span>
              </template>
              <span v-else class="td-muted">未关联</span>
            </el-descriptions-item>
            <el-descriptions-item label="时段（当前）">
              <template v-if="logDetail.timeSlot">
                {{ logDetail.timeSlot.name }}
                <span v-if="logDetail.timeSlot.startTime && logDetail.timeSlot.endTime" class="td-muted">
                  （{{ logDetail.timeSlot.startTime }}~{{ logDetail.timeSlot.endTime }}）
                </span>
              </template>
              <span v-else class="td-muted">未标记</span>
            </el-descriptions-item>
            <el-descriptions-item label="备注">
              <span :class="logDetail.note ? '' : 'td-muted'">{{ logDetail.note || "（无）" }}</span>
            </el-descriptions-item>
            <el-descriptions-item v-if="!logDetail.active" label="归档原因">
              <span :class="logDetail.archiveReason ? 'archive-reason-text' : 'td-muted'">{{ logDetail.archiveReason || "（未填写）" }}</span>
            </el-descriptions-item>
          </el-descriptions>

          <!-- 变动记录（归档/恢复留痕） -->
          <template v-if="logDetail.events?.length">
            <div class="detail-att-title">变动记录</div>
            <el-timeline style="padding-left: 2px">
              <el-timeline-item
                v-for="ev in logDetail.events"
                :key="ev.id"
                :type="ev.type === 'restore' ? 'success' : 'danger'"
                :timestamp="`${fmtTime(ev.createdAt)} · ${ev.operatorName ?? '系统'}`"
              >
                <el-tag :type="ev.type === 'restore' ? 'success' : 'danger'" size="small" effect="light">
                  {{ ev.type === "restore" ? "恢复" : "归档" }}
                </el-tag>
                <span :class="ev.content ? '' : 'td-muted'" style="margin-left: 6px">{{ ev.content || "（未填写原因）" }}</span>
              </el-timeline-item>
            </el-timeline>
          </template>

          <template v-if="logDetail.snapshot">
            <div class="detail-att-title">产生时状态</div>
            <el-descriptions :column="1" border size="small">
              <el-descriptions-item label="当时成员">{{ logDetail.snapshot.memberName }}</el-descriptions-item>
              <el-descriptions-item label="当时所在组">{{ snapshotGroupsText(logDetail.snapshot) }}</el-descriptions-item>
              <el-descriptions-item label="当时模板">
                <template v-if="logDetail.snapshot.templateName">
                  {{ logDetail.snapshot.templateName }}
                  <span v-if="logDetail.snapshot.templatePoint != null" class="td-muted">（{{ logDetail.snapshot.templatePoint }} 分）</span>
                </template>
                <span v-else class="td-muted">未关联</span>
              </el-descriptions-item>
              <el-descriptions-item label="当时时段">
                <template v-if="logDetail.snapshot.timeSlotName">
                  {{ logDetail.snapshot.timeSlotName }}
                  <span v-if="logDetail.snapshot.timeSlotRange" class="td-muted">（{{ logDetail.snapshot.timeSlotRange }}）</span>
                </template>
                <span v-else class="td-muted">未标记</span>
              </el-descriptions-item>
              <el-descriptions-item label="余额变动">
                {{ logDetail.snapshot.balanceBefore }} →
                <b :class="logDetail.point >= 0 ? 'delta plus' : 'delta minus'">{{ logDetail.point > 0 ? `+${logDetail.point}` : logDetail.point }}</b>
                → {{ logDetail.snapshot.balanceAfter }}
              </el-descriptions-item>
            </el-descriptions>
          </template>
          <div v-else class="no-snapshot-hint">
            ⓘ 该流水产生于快照功能上线前，未记录当时状态。
          </div>

          <div class="detail-att-title">附件（{{ logDetail.attachments?.length ?? 0 }}）</div>
          <div v-if="!logDetail.attachments?.length" class="td-muted" style="font-size: 12px">无附件</div>
          <div v-else class="att-list">
            <div v-for="a in logDetail.attachments" :key="a.id" class="att-item">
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
    </el-dialog>
  </el-drawer>
</template>

<style scoped>
/* 归档流水行淡化 */
:deep(.archived-row) {
  opacity: 0.55;
}
.archive-reason {
  margin-top: 2px;
  font-size: 12px;
  color: #b8860b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 220px;
}
.drawer-body {
  min-height: 300px;
}
.info-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.info-name {
  font-size: 18px;
  font-weight: 600;
}
.info-email {
  font-size: 13px;
  color: var(--app-text-muted);
}
.info-desc {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--app-text);
}
.info-meta {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--app-text-muted);
}
.stat-cards {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
  margin-top: 14px;
}
.stat-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  background: var(--el-fill-color-lighter);
  border-radius: 10px;
}
.stat-label {
  font-size: 12px;
  color: var(--app-text-muted);
}
.stat-value {
  font-size: 17px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.stat-value.strong {
  color: var(--app-text);
}
.stat-value.plus {
  color: #22a05c;
}
.stat-value.minus {
  color: #e5484d;
}
.stat-value.muted {
  font-size: 14px;
  color: var(--app-text-muted);
}
.section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 18px 0 6px;
}
.section-title {
  font-size: 14px;
  font-weight: 600;
}
.empty-chart {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 120px;
  font-size: 13px;
}
.log-tpl {
  margin-left: 4px;
}
.pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 10px;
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
.logs-table :deep(tbody tr) {
  cursor: pointer;
}
.member-id {
  margin-left: 6px;
  font-size: 12px;
  color: #909399;
  word-break: break-all;
}
.copy-btn {
  height: auto;
  padding: 0 2px;
  color: #909399;
}
.detail-att-title {
  margin: 14px 0 8px;
  font-size: 14px;
  font-weight: 600;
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
  font-size: 12px;
  color: #909399;
}
.log-filters {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.logs-collapse {
  cursor: pointer;
  user-select: none;
}
.logs-total {
  font-size: 12px;
  font-weight: 400;
  color: #909399;
  margin-left: 6px;
}
.logs-arrow {
  color: #909399;
  font-size: 12px;
  display: inline-block;
  transition: transform 0.2s;
}
.logs-arrow.open {
  transform: rotate(180deg);
}
.att-badge {
  font-size: 12px;
  cursor: default;
}
.att-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.att-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  background: #f8f9fb;
  border-radius: 6px;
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
  color: #909399;
}
.att-ops {
  flex-shrink: 0;
}
</style>
