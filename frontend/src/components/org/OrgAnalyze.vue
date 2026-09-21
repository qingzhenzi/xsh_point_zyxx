<template>
  <div class="analyze-wrap" v-loading="loading">
    <!-- 筛选行 -->
    <div class="filter-row">
      <DateRangeQuick v-model="range" width="260px" @change="load" />
      <el-select v-model="state.type" style="width: 108px" @change="load">
        <el-option label="计入中流水" value="active" />
        <el-option label="已归档流水" value="archive" />
        <el-option label="全部状态" value="" />
      </el-select>
      <el-select v-model="state.direction" style="width: 100px" @change="load">
        <el-option label="全部变动" value="" />
        <el-option label="仅加分" value="plus" />
        <el-option label="仅扣分" value="minus" />
      </el-select>
      <el-button :icon="Refresh" @click="load">刷新</el-button>
      <span class="filter-tip">默认只统计计入中流水（归档不计入余额）</span>
    </div>

    <!-- 汇总卡 -->
    <div class="stat-cards">
      <div class="stat-card"><span class="k">流水笔数</span><span class="v">{{ data?.summary.count ?? 0 }}</span></div>
      <div class="stat-card"><span class="k">加分合计</span><span class="v plus">+{{ data?.summary.plus ?? 0 }}</span></div>
      <div class="stat-card"><span class="k">扣分合计</span><span class="v minus">{{ data?.summary.minus ?? 0 }}</span></div>
      <div class="stat-card"><span class="k">净变动</span><span class="v" :class="netCls">{{ fmtSigned(data?.summary.net ?? 0) }}</span></div>
      <div class="stat-card" title="筛选范围内有流水的成员数"><span class="k">参与成员</span><span class="v">{{ data?.summary.memberCount ?? 0 }}</span></div>
      <div class="stat-card" title="范围内有流水的模板数"><span class="k">涉及模板</span><span class="v">{{ data?.templates.length ?? 0 }}</span></div>
    </div>

    <template v-if="data && data.summary.count > 0">
      <div class="chart-grid">
        <div class="panel">
          <div class="panel-head">
            <span class="panel-title">成员排行</span>
            <el-radio-group v-model="rankMode" size="small">
              <el-radio-button value="net">净变动</el-radio-button>
              <el-radio-button value="plus">加分</el-radio-button>
              <el-radio-button value="minus">扣分</el-radio-button>
            </el-radio-group>
          </div>
          <p class="panel-tip">点击条形可打开成员详情</p>
          <EChart v-if="rankOption" :option="rankOption" height="320px" @chart-click="onRankClick" />
          <div v-else class="empty-tip">暂无数据</div>
        </div>
        <div class="panel">
          <div class="panel-head"><span class="panel-title">变动趋势</span><span class="panel-tag">{{ data.trendInterval === "month" ? "按月聚合" : "按日聚合" }}</span></div>
          <EChart :option="trendOption" height="320px" />
        </div>
        <div class="panel">
          <div class="panel-head"><span class="panel-title">加分构成（按模板）</span></div>
          <EChart v-if="plusPieOption" :option="plusPieOption" height="300px" />
          <div v-else class="empty-tip">范围内没有加分流水</div>
        </div>
        <div class="panel">
          <div class="panel-head"><span class="panel-title">扣分构成（按模板）</span></div>
          <EChart v-if="minusPieOption" :option="minusPieOption" height="300px" />
          <div v-else class="empty-tip">范围内没有扣分流水</div>
        </div>
        <div class="panel">
          <div class="panel-head"><span class="panel-title">时段分布</span></div>
          <EChart :option="slotOption" height="300px" />
        </div>
      </div>

      <!-- 成员 × 模板 透视表 -->
      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">成员 × 模板透视表</span>
          <span class="panel-tip">单元格显示净分，点击查看对应流水明细</span>
          <el-button size="small" :icon="Download" @click="exportCsv">导出 CSV</el-button>
        </div>
        <el-table
          :data="pivotRows"
          border
          stripe
          size="small"
          show-summary
          :summary-method="pivotSummary"
          max-height="520"
          class="pivot-table"
          @cell-click="openCellDetail"
        >
          <el-table-column prop="name" label="成员" min-width="110" fixed="left" />
          <el-table-column v-for="t in data.templates" :key="t.id" :prop="t.id" :label="t.name" min-width="90" align="right" sortable />
          <el-table-column prop="_net" label="合计" width="90" align="right" sortable />
        </el-table>
      </div>
    </template>
    <el-empty v-else-if="data" description="当前筛选范围内没有流水" />

    <!-- 单元格下钻：流水明细 -->
    <el-dialog v-model="cellVisible" :title="cellTitle" width="640px" append-to-body>
      <el-table :data="cellLogs" v-loading="cellLoading" size="small" stripe max-height="420">
        <el-table-column label="时间" width="150">
          <template #default="{ row }"><span class="td-muted">{{ fmtTime(row.createdAt) }}</span></template>
        </el-table-column>
        <el-table-column label="变动" width="70" align="right">
          <template #default="{ row }">
            <span :class="row.point >= 0 ? 'delta plus' : 'delta minus'">{{ row.point > 0 ? `+${row.point}` : row.point }}</span>
          </template>
        </el-table-column>
        <el-table-column label="时段" width="90">
          <template #default="{ row }">{{ row.timeSlot?.name ?? "-" }}</template>
        </el-table-column>
        <el-table-column label="备注" min-width="150">
          <template #default="{ row }"><span :class="row.note ? '' : 'td-muted'">{{ row.note || "（无）" }}</span></template>
        </el-table-column>
      </el-table>
      <el-pagination
        v-if="cellTotal > cellPageSize"
        layout="prev, pager, next, total"
        :total="cellTotal"
        :page-size="cellPageSize"
        :current-page="cellPage"
        class="pager"
        @current-change="loadCellLogs"
      />
    </el-dialog>

    <!-- 成员详情下钻 -->
    <MemberDetailDrawer :org-id="orgId" :member="drillMember" @close="drillMember = null" />
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import { ElMessage } from "element-plus";
import { Download, Refresh } from "@element-plus/icons-vue";
import { orgApi, type AnalyzeResult, type OrgMember } from "@/api";
import EChart from "../charts/EChart.vue";
import DateRangeQuick from "../DateRangeQuick.vue";
import MemberDetailDrawer from "./MemberDetailDrawer.vue";

const props = defineProps<{ orgId: string }>();

/* ---------- 筛选与数据 ---------- */
const loading = ref(false);
const data = ref<AnalyzeResult | null>(null);
const range = ref<[string, string] | null>(null);
const state = reactive({ type: "active", direction: "" });

function filterParams() {
  const [startDate, endDate] = range.value ?? [];
  return {
    startDate: startDate || undefined,
    endDate: endDate || undefined,
    type: (state.type || undefined) as "active" | "archive" | undefined,
    direction: (state.direction || undefined) as "plus" | "minus" | undefined,
  };
}

async function load() {
  loading.value = true;
  try {
    data.value = await orgApi.analyze(props.orgId, filterParams());
  } finally {
    loading.value = false;
  }
}
/* 供父组件在 tab 切换时刷新 */
function reload() {
  load();
}
defineExpose({ reload });

/* ---------- 工具 ---------- */
function fmtSigned(n: number) {
  return n > 0 ? `+${n}` : `${n}`;
}
function fmtTime(s: string) {
  return new Date(s).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}
const netCls = computed(() =>
  (data.value?.summary.net ?? 0) > 0 ? "plus" : (data.value?.summary.net ?? 0) < 0 ? "minus" : ""
);

/* ---------- 成员排行（点击下钻成员抽屉） ---------- */
const rankMode = ref<"net" | "plus" | "minus">("net");
const drillMember = ref<OrgMember | null>(null);
const rankOption = computed(() => {
  if (!data.value || !data.value.members.length) return null;
  const ms = [...data.value.members];
  if (rankMode.value === "net") ms.sort((a, b) => Math.abs(b.net) - Math.abs(a.net));
  else if (rankMode.value === "plus") ms.sort((a, b) => b.plus - a.plus);
  else ms.sort((a, b) => a.minus - b.minus); // 扣得最多的（绝对值大）在前
  // 同分同名次（并列）：如两人同 10 分都标第 1 名，不同分的继续往下排
  const sortVal = (m: (typeof ms)[number]) => (rankMode.value === "net" ? Math.abs(m.net) : rankMode.value === "plus" ? m.plus : Math.abs(m.minus));
  let rank = 0;
  let prev: number | undefined;
  const ranked = ms.map((m) => {
    const v = sortVal(m);
    if (prev === undefined || v !== prev) {
      rank++;
      prev = v;
    }
    return { m, rank };
  });
  const top = ranked.slice(0, 15);
  const value = (m: (typeof ms)[number]) => (rankMode.value === "net" ? m.net : rankMode.value === "plus" ? m.plus : m.minus);
  return {
    grid: { left: 8, right: 44, top: 6, bottom: 6, containLabel: true },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
    xAxis: { type: "value" },
    yAxis: { type: "category", data: top.map((r) => `第${r.rank}名 ${r.m.name}`).reverse() },
    series: [
      {
        type: "bar",
        barMaxWidth: 18,
        data: top.map((r) => ({ value: value(r.m) })),
        itemStyle: {
          borderRadius: 3,
          color: (p: { value: number }) => (p.value >= 0 ? "#67c23a" : "#f56c6c"),
        },
        label: { show: true, position: "right", formatter: (p: { value: number }) => fmtSigned(p.value) },
      },
    ],
  };
});
async function onRankClick(params: { name?: string }) {
  // y 轴项带「第N名 」前缀，点击时去掉前缀再匹配成员名
  const name = (params.name ?? "").replace(/^第\d+名\s*/, "");
  const m = data.value?.members.find((x) => x.name === name);
  if (!m) return;
  drillMember.value = { id: m.id } as OrgMember; // 抽屉内部会拉取完整成员汇总
}

/* ---------- 趋势 ---------- */
const trendOption = computed(() => {
  if (!data.value) return {};
  const t = data.value.trend;
  return {
    grid: { left: 8, right: 12, top: 30, bottom: 6, containLabel: true },
    legend: { top: 0 },
    tooltip: { trigger: "axis" },
    xAxis: { type: "category", data: t.map((x) => x.bucket) },
    yAxis: { type: "value" },
    series: [
      { name: "加分", type: "line", smooth: true, data: t.map((x) => x.plus), itemStyle: { color: "#67c23a" } },
      { name: "扣分", type: "line", smooth: true, data: t.map((x) => x.minus), itemStyle: { color: "#f56c6c" } },
      { name: "净变动", type: "line", smooth: true, data: t.map((x) => x.net), itemStyle: { color: "#409eff" }, areaStyle: { opacity: 0.08 } },
    ],
  };
});

/* ---------- 构成 donut ---------- */
function pieOption(mode: "plus" | "minus") {
  if (!data.value) return null;
  const items = data.value.templates
    .filter((t) => (mode === "plus" ? t.plus > 0 : t.minus < 0))
    .map((t) => ({ name: t.name, value: Math.abs(mode === "plus" ? t.plus : t.minus) }))
    .sort((a, b) => b.value - a.value);
  if (!items.length) return null;
  // 模板过多时合并为「其他」
  const MAX = 8;
  const top = items.slice(0, MAX);
  const rest = items.slice(MAX).reduce((s, x) => s + x.value, 0);
  if (rest > 0) top.push({ name: "其他", value: rest });
  return {
    tooltip: { trigger: "item", formatter: "{b}：{c}（{d}%）" },
    legend: { bottom: 0, type: "scroll" },
    series: [
      {
        type: "pie",
        radius: ["40%", "68%"],
        center: ["50%", "44%"],
        itemStyle: { borderRadius: 4, borderColor: "#fff", borderWidth: 2 },
        label: { show: false },
        data: top,
        color: mode === "plus" ? undefined : ["#f56c6c", "#e6877d", "#d8a49e", "#c8b5c0", "#b0b8c4", "#9db5b9", "#8faeab", "#86a49b"],
      },
    ],
  };
}
const plusPieOption = computed(() => pieOption("plus"));
const minusPieOption = computed(() => pieOption("minus"));

/* ---------- 时段分布 ---------- */
const slotOption = computed(() => {
  if (!data.value || !data.value.slots.length) return {};
  const s = data.value.slots;
  return {
    grid: { left: 8, right: 12, top: 30, bottom: 6, containLabel: true },
    legend: { top: 0 },
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" } },
    xAxis: { type: "category", data: s.map((x) => x.name) },
    yAxis: { type: "value" },
    series: [
      { name: "加分", type: "bar", data: s.map((x) => x.plus), itemStyle: { color: "#67c23a" }, barMaxWidth: 26 },
      { name: "扣分", type: "bar", data: s.map((x) => x.minus), itemStyle: { color: "#f56c6c" }, barMaxWidth: 26 },
      { name: "净变动", type: "bar", data: s.map((x) => x.net), itemStyle: { color: "#409eff" }, barMaxWidth: 26 },
    ],
  };
});

/* ---------- 透视表 ---------- */
const pivotRows = computed(() => {
  if (!data.value) return [];
  return data.value.members.map((m) => ({
    id: m.id,
    name: m.name,
    _net: m.net,
    ...m.byTemplate,
  }));
});
function pivotSummary({ columns, data: rows }: { columns: { property?: string; label?: string }[]; data: Record<string, unknown>[] }) {
  return columns.map((col, i) => {
    if (i === 0) return "合计";
    const key = col.property;
    if (!key) return "";
    const sum = rows.reduce((s, r) => s + (Number(r[key]) || 0), 0);
    return sum === 0 ? "-" : fmtSigned(sum);
  });
}
function exportCsv() {
  if (!data.value) return;
  const tpls = data.value.templates;
  const head = ["成员", ...tpls.map((t) => t.name), "合计"];
  const lines = [head.join(",")];
  for (const m of data.value.members) {
    lines.push([m.name, ...tpls.map((t) => m.byTemplate[t.id] ?? 0), m.net].join(","));
  }
  const colSum = (fn: (m: AnalyzeResult["members"][number]) => number) =>
    data.value!.members.reduce((s, m) => s + fn(m), 0);
  lines.push(["合计", ...tpls.map((t) => t.net), colSum((m) => m.net)].join(","));
  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "流水分析-成员透视.csv";
  a.click();
  URL.revokeObjectURL(a.href);
  ElMessage.success("已导出");
}

/* ---------- 单元格下钻：该成员该模板的流水 ---------- */
const cellVisible = ref(false);
const cellLoading = ref(false);
const cellTitle = ref("");
const cellLogs = ref<unknown[]>([]);
const cellTotal = ref(0);
const cellPage = ref(1);
const cellPageSize = 20;
const cellMemberId = ref("");
const cellTemplateId = ref("");

async function openCellDetail(row: Record<string, unknown>, col: { property?: string }) {
  const tplId = col.property;
  if (!tplId || tplId === "name" || tplId === "_net" || tplId === "id") return;
  const member = data.value?.members.find((m) => m.id === row.id);
  if (!member) return;
  cellMemberId.value = member.id;
  cellTemplateId.value = tplId;
  const tplName = data.value?.templates.find((t) => t.id === tplId)?.name ?? tplId;
  cellTitle.value = `${member.name} × ${tplName} 流水明细`;
  cellVisible.value = true;
  cellPage.value = 1;
  loadCellLogs();
}
async function loadCellLogs() {
  cellLoading.value = true;
  try {
    const res = await orgApi.listPointLogs(props.orgId, {
      ...filterParams(),
      orgMemberId: cellMemberId.value,
      templateId: cellTemplateId.value,
      page: cellPage.value,
      pageSize: cellPageSize,
    });
    cellLogs.value = res.list;
    cellTotal.value = res.total;
  } finally {
    cellLoading.value = false;
  }
}
</script>

<style scoped>
.filter-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.filter-tip {
  font-size: 12px;
  color: #909399;
}
.stat-cards {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 10px;
  margin-bottom: 14px;
}
.stat-card {
  background: #f8f9fb;
  border-radius: 8px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.stat-card .k {
  font-size: 12px;
  color: #909399;
}
.stat-card .v {
  font-size: 20px;
  font-weight: 600;
}
.stat-card .v.plus {
  color: #67c23a;
}
.stat-card .v.minus {
  color: #f56c6c;
}
.chart-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 14px;
  margin-bottom: 14px;
}
.panel {
  background: #fff;
  border: 1px solid #ebeef5;
  border-radius: 8px;
  padding: 14px 16px;
}
.chart-grid .panel:nth-child(5) {
  grid-column: 1 / -1;
}
.panel-head {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 8px;
}
.panel-title {
  font-size: 14px;
  font-weight: 600;
}
.panel-tag {
  font-size: 12px;
  color: #909399;
  background: #f0f2f5;
  border-radius: 4px;
  padding: 1px 8px;
}
.panel-tip {
  font-size: 12px;
  color: #909399;
  margin: 0 0 6px;
}
.panel-head .panel-tip {
  flex: 1;
}
.empty-tip {
  color: #909399;
  font-size: 13px;
  text-align: center;
  padding: 60px 0;
}
.pivot-table :deep(.el-table__cell) {
  cursor: pointer;
}
.pivot-table :deep(th .cell),
.pivot-table :deep(td .cell) {
  font-size: 13px;
}
.delta {
  font-weight: 600;
}
.delta.plus {
  color: #67c23a;
}
.delta.minus {
  color: #f56c6c;
}
.td-muted {
  color: #909399;
}
.pager {
  margin-top: 12px;
  justify-content: flex-end;
}
@media (max-width: 1100px) {
  .stat-cards {
    grid-template-columns: repeat(3, 1fr);
  }
  .chart-grid {
    grid-template-columns: 1fr;
  }
}
</style>
