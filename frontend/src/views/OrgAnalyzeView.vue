<template>
  <div class="analyze-view" v-loading="loading">
    <!-- 页头：标题 + 筛选 -->
    <div class="page-card head-card">
      <div class="head-row">
        <div class="head-left">
          <el-button :icon="Back" @click="router.push({ name: 'org-detail', params: { id: orgId } })">返回组织</el-button>
          <h2 class="head-title">{{ orgName }} · 流水分析</h2>
        </div>
        <div class="head-filters">
          <DateRangeQuick v-model="range" width="250px" @change="loadAnalysis" />
          <el-select v-model="state.type" style="width: 108px" @change="loadAnalysis">
            <el-option label="计入中流水" value="active" />
            <el-option label="已归档流水" value="archive" />
            <el-option label="全部状态" value="" />
          </el-select>
          <el-select v-model="state.direction" style="width: 100px" @change="loadAnalysis">
            <el-option label="全部变动" value="" />
            <el-option label="仅加分" value="plus" />
            <el-option label="仅扣分" value="minus" />
          </el-select>
          <el-button :icon="Refresh" @click="loadAll">刷新</el-button>
          <el-switch v-model="auto" active-text="30s自动刷新" @change="toggleAuto" />
        </div>
      </div>
      <el-alert v-if="loadError" :title="loadError" type="error" :closable="false" style="margin-top: 10px" />
    </div>

    <div class="layout-row">
      <!-- 左侧成员栏 -->
      <div class="page-card member-card">
        <el-input v-model="memberKw" placeholder="搜索成员" :prefix-icon="Search" size="small" clearable />
        <div class="member-item item-all" :class="{ on: !selectedId }" @click="selectMember(null)">
          <span>全员概览</span>
          <span class="mi-net">{{ fmtSigned(data?.summary.net ?? 0) }}</span>
        </div>
        <div
          v-for="m in filteredMembers"
          :key="m.id"
          class="member-item"
          :class="{ on: selectedId === m.id }"
          @click="selectMember(m.id)"
        >
          <span class="mi-name">{{ m.name }}</span>
          <span class="mi-net" :class="m.net > 0 ? 'plus' : m.net < 0 ? 'minus' : ''">{{ fmtSigned(m.net) }}</span>
        </div>
        <el-empty v-if="data && !filteredMembers.length" description="范围内无成员流水" :image-size="60" />
      </div>

      <!-- 右侧内容 -->
      <div class="content-col">
        <!-- ===== 全员分析 ===== -->
        <template v-if="!selectedId">
          <div class="stat-cards">
            <div class="stat-card"><span class="k">流水笔数</span><span class="v">{{ data?.summary.count ?? 0 }}</span></div>
            <div class="stat-card"><span class="k">加分合计</span><span class="v plus">+{{ data?.summary.plus ?? 0 }}</span></div>
            <div class="stat-card"><span class="k">扣分合计</span><span class="v minus">{{ data?.summary.minus ?? 0 }}</span></div>
            <div class="stat-card"><span class="k">净变动</span><span class="v primary">{{ fmtSigned(data?.summary.net ?? 0) }}</span></div>
            <div class="stat-card" title="筛选范围内有流水的成员数"><span class="k">参与成员</span><span class="v">{{ data?.summary.memberCount ?? 0 }}</span></div>
            <div class="stat-card" title="范围内有流水的模板数"><span class="k">涉及模板</span><span class="v">{{ data?.templates.length ?? 0 }}</span></div>
          </div>

          <el-empty v-if="data && data.summary.count === 0" description="当前筛选范围内没有流水，可切换左上时间范围为「全部」试试" />

          <template v-else>
            <div class="chart-row two">
              <div class="page-card chart-card">
                <div class="card-title">变动趋势<span class="title-tag">{{ data?.trendInterval === "month" ? "按月" : "按日" }}</span></div>
                <EChart v-if="trendOpt" :option="trendOpt" height="280px" />
                <el-empty v-else description="暂无数据" :image-size="60" />
              </div>
              <div class="page-card chart-card">
                <div class="card-title">成员排行<span class="title-tag">点击查看成员概览</span></div>
                <EChart v-if="rankOpt" :option="rankOpt" height="280px" @chart-click="onRankClick" />
                <el-empty v-else description="暂无数据" :image-size="60" />
              </div>
            </div>
            <div class="chart-row three">
              <div class="page-card chart-card">
                <div class="card-title">加分构成（按模板）</div>
                <EChart v-if="plusOpt" :option="plusOpt" height="240px" />
                <el-empty v-else description="范围内没有加分流水" :image-size="60" />
              </div>
              <div class="page-card chart-card">
                <div class="card-title">扣分构成（按模板）</div>
                <EChart v-if="minusOpt" :option="minusOpt" height="240px" />
                <el-empty v-else description="范围内没有扣分流水" :image-size="60" />
              </div>
              <div class="page-card chart-card">
                <div class="card-title">时段分布</div>
                <EChart v-if="slotOpt" :option="slotOpt" height="240px" />
                <el-empty v-else description="暂无数据" :image-size="60" />
              </div>
            </div>

            <!-- 成员 × 模板透视表 -->
            <div class="page-card table-card">
              <div class="card-title">
                成员 × 模板透视表
                <span class="title-tag">单元格显示净分，点击查看对应流水</span>
                <el-button size="small" :icon="Download" style="margin-left: auto" @click="exportCsv">导出 CSV</el-button>
              </div>
              <el-table
                :data="pivotRows"
                border
                stripe
                size="small"
                show-summary
                :summary-method="pivotSummary"
                max-height="460"
                @cell-click="openCellDetail"
              >
                <el-table-column prop="name" label="成员" min-width="110" fixed="left" />
                <el-table-column v-for="t in data?.templates ?? []" :key="t.id" :prop="t.id" :label="t.name" min-width="90" align="right" sortable />
                <el-table-column prop="_net" label="合计" width="90" align="right" sortable />
              </el-table>
            </div>
          </template>
        </template>

        <!-- ===== 成员概览 ===== -->
        <template v-else-if="ms">
          <div class="page-card member-head">
            <div class="mh-left">
              <span class="mh-name">{{ ms.user.name }}</span>
              <el-tag :type="ms.user.active ? 'success' : 'danger'" size="small">{{ ms.user.active ? "启用" : "停用" }}</el-tag>
              <span class="mh-sub">{{ ms.user.boundEmail ?? "未绑定账号" }}</span>
              <span v-if="ms.user.description" class="mh-sub">· {{ ms.user.description }}</span>
            </div>
            <div class="mh-balance">
              <span class="k">当前余额（计入中合计）</span>
              <span class="v primary">{{ ms.balance }}</span>
            </div>
          </div>

          <div class="stat-cards">
            <div class="stat-card"><span class="k">流水总数</span><span class="v">{{ ms.summary.logCount }}</span></div>
            <div class="stat-card"><span class="k">计入中</span><span class="v">{{ ms.summary.activeCount }}</span></div>
            <div class="stat-card"><span class="k">加分合计</span><span class="v plus">+{{ ms.summary.earned }}</span></div>
            <div class="stat-card"><span class="k">扣分合计</span><span class="v minus">{{ ms.summary.spent }}</span></div>
            <div class="stat-card" title="有流水记录的天数"><span class="k">活跃天数</span><span class="v">{{ ms.summary.activeDays }}</span></div>
            <div class="stat-card"><span class="k">归档笔数</span><span class="v">{{ ms.summary.archiveCount }}</span></div>
          </div>

          <div class="chart-row two">
            <div class="page-card chart-card">
              <div class="card-title">余额累计趋势（全期）</div>
              <EChart v-if="cumOpt" :option="cumOpt" height="280px" />
              <el-empty v-else description="暂无流水" :image-size="60" />
            </div>
            <div class="page-card chart-card">
              <div class="card-title">模板构成（全期）</div>
              <EChart v-if="mtplOpt" :option="mtplOpt" height="280px" />
              <el-empty v-else description="暂无模板数据" :image-size="60" />
            </div>
          </div>

          <div class="page-card chart-card">
            <div class="card-title">时段分布（净变动，全期）</div>
            <EChart v-if="mslotOpt" :option="mslotOpt" height="220px" />
            <el-empty v-else description="暂无时段数据（流水未标记时段或无流水）" :image-size="60" />
          </div>

          <div class="page-card table-card">
            <div class="card-title">最近流水<span class="title-tag">计入中 · 最近 20 条</span></div>
            <el-table :data="recentLogs" v-loading="recentLoading" size="small" stripe max-height="420">
              <el-table-column label="时间" width="150">
                <template #default="{ row }"><span class="td-muted">{{ fmtTime(row.createdAt) }}</span></template>
              </el-table-column>
              <el-table-column label="变动" width="70" align="right">
                <template #default="{ row }">
                  <span :class="row.point >= 0 ? 'delta plus' : 'delta minus'">{{ row.point > 0 ? `+${row.point}` : row.point }}</span>
                </template>
              </el-table-column>
              <el-table-column label="模板" min-width="100">
                <template #default="{ row }">{{ row.pointTemplate?.name ?? "-" }}</template>
              </el-table-column>
              <el-table-column label="时段" width="90">
                <template #default="{ row }">{{ row.timeSlot?.name ?? "-" }}</template>
              </el-table-column>
              <el-table-column label="备注" min-width="140">
                <template #default="{ row }"><span :class="row.note ? '' : 'td-muted'">{{ row.note || "（无）" }}</span></template>
              </el-table-column>
              <el-table-column label="附件" width="60" align="center">
                <template #default="{ row }">
                  <span v-if="row.attachments?.length">📎 {{ row.attachments.length }}</span>
                  <span v-else class="td-muted">-</span>
                </template>
              </el-table-column>
            </el-table>
          </div>
        </template>
        <div v-else class="page-card" style="padding: 60px; text-align: center; color: #909399">左侧选择成员查看概览</div>
      </div>
    </div>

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
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessage } from "element-plus";
import { Back, Download, Refresh, Search } from "@element-plus/icons-vue";
import { orgApi, type AnalyzeResult, type OrgMember } from "@/api";
import EChart from "@/components/charts/EChart.vue";
import DateRangeQuick from "@/components/DateRangeQuick.vue";
import MemberDetailDrawer from "@/components/org/MemberDetailDrawer.vue";

const route = useRoute();
const router = useRouter();
const orgId = route.params.orgId as string;

/* ---------- 数据加载 ---------- */
const loading = ref(false);
const loadError = ref("");
const orgName = ref("组织");
const data = ref<AnalyzeResult | null>(null);
const range = ref<[string, string] | null>(null); // 默认不筛选 = 全部
const state = ref({ type: "active", direction: "" });
const memberKw = ref("");
const selectedId = ref<string | null>(null);

function filterParams() {
  const [startDate, endDate] = range.value ?? [];
  return {
    startDate: startDate || undefined,
    endDate: endDate || undefined,
    type: (state.value.type || undefined) as "active" | "archive" | undefined,
    direction: (state.value.direction || undefined) as "plus" | "minus" | undefined,
  };
}

async function loadAnalysis() {
  loadError.value = "";
  try {
    data.value = await orgApi.analyze(orgId, filterParams());
    if (selectedId.value && !data.value.members.some((m) => m.id === selectedId.value)) {
      selectedId.value = null;
      ms.value = null;
    }
  } catch (e) {
    loadError.value = e instanceof Error ? `分析数据加载失败：${e.message}` : "分析数据加载失败";
    data.value = null;
  }
}
async function loadAll() {
  loading.value = true;
  try {
    const org = await orgApi.detail(orgId);
    orgName.value = org.name;
    await loadAnalysis();
    if (selectedId.value) await loadMemberStats();
  } catch (e) {
    loadError.value = e instanceof Error ? `页面数据加载失败：${e.message}` : "页面数据加载失败";
  } finally {
    loading.value = false;
  }
}
defineExpose({ reload: loadAll });

/* ---------- 自动刷新 ---------- */
const auto = ref(false);
let timer: ReturnType<typeof setInterval> | null = null;
function toggleAuto() {
  if (auto.value) {
    timer = setInterval(() => {
      loadAnalysis();
      if (selectedId.value) loadMemberStats();
    }, 30000);
  } else if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
onBeforeUnmount(() => {
  if (timer) clearInterval(timer);
});

/* ---------- 成员侧栏 ---------- */
const filteredMembers = computed(() => {
  if (!data.value) return [];
  const kw = memberKw.value.trim();
  return kw ? data.value.members.filter((m) => m.name.includes(kw)) : data.value.members;
});
const drillMember = ref<OrgMember | null>(null);
function selectMember(id: string | null) {
  selectedId.value = id;
  if (id) loadMemberStats();
  else ms.value = null;
}
function onRankClick(params: { name?: string }) {
  const m = data.value?.members.find((x) => x.name === params.name);
  if (!m) return;
  drillMember.value = { id: m.id } as OrgMember; // 抽屉内部用 stats 接口回填完整信息
}

/* ---------- 成员概览 ---------- */
interface MemberStatsResult {
  user: { id: string; name: string; description: string | null; active: boolean; createdAt: string; boundEmail: string | null };
  balance: number;
  summary: { logCount: number; activeCount: number; earned: number; spent: number; archiveCount: number; archiveTotal: number; activeDays: number };
  trend: { date: string; delta: number; cumulative: number }[];
  templateStats: { id: string | null; name: string; earned: number; spent: number; count: number }[];
  slotStats: { id: string | null; name: string; earned: number; spent: number; count: number }[];
}
const ms = ref<MemberStatsResult | null>(null);
const recentLogs = ref<unknown[]>([]);
const recentLoading = ref(false);
async function loadMemberStats() {
  if (!selectedId.value) return;
  ms.value = await orgApi.memberStats(selectedId.value) as MemberStatsResult;
  recentLoading.value = true;
  try {
    const res = await orgApi.listPointLogs(orgId, { orgMemberId: selectedId.value, type: "active", page: 1, pageSize: 20 });
    recentLogs.value = res.list;
  } finally {
    recentLoading.value = false;
  }
}

/* ---------- 工具 ---------- */
function fmtSigned(n: number) {
  return n > 0 ? `+${n}` : `${n}`;
}
function fmtTime(s: string) {
  return new Date(s).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/* ---------- 图表（浅色，与系统一致） ---------- */
const AX = {
  axisLabel: { color: "#909399" },
  axisLine: { lineStyle: { color: "#dcdfe6" } },
  splitLine: { lineStyle: { color: "#f0f2f5" } },
};
const TIP = {};

const trendOpt = computed(() => {
  const t = data.value?.trend;
  if (!t?.length) return null;
  return {
    tooltip: { trigger: "axis", ...TIP },
    legend: { top: 0 },
    grid: { left: 8, right: 12, top: 32, bottom: 6, containLabel: true },
    xAxis: { type: "category", data: t.map((x) => x.bucket), ...AX },
    yAxis: { type: "value", ...AX },
    series: [
      { name: "加分", type: "line", smooth: true, data: t.map((x) => x.plus), itemStyle: { color: "#67c23a" } },
      { name: "扣分", type: "line", smooth: true, data: t.map((x) => x.minus), itemStyle: { color: "#f56c6c" } },
      { name: "净变动", type: "line", smooth: true, data: t.map((x) => x.net), itemStyle: { color: "#409eff" }, areaStyle: { opacity: 0.1 } },
    ],
  };
});
const rankOpt = computed(() => {
  const ms0 = data.value?.members;
  if (!ms0?.length) return null;
  const top = [...ms0].sort((a, b) => Math.abs(b.net) - Math.abs(a.net)).slice(0, 12);
  return {
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, ...TIP },
    grid: { left: 8, right: 44, top: 6, bottom: 6, containLabel: true },
    xAxis: { type: "value", ...AX },
    yAxis: { type: "category", data: top.map((m) => m.name).reverse(), ...AX },
    series: [
      {
        type: "bar",
        barMaxWidth: 16,
        data: top.map((m) => ({ value: m.net })),
        itemStyle: { borderRadius: 3, color: (p: { value: number }) => (p.value >= 0 ? "#67c23a" : "#f56c6c") },
        label: { show: true, position: "right", color: "#606266", formatter: (p: { value: number }) => fmtSigned(p.value) },
      },
    ],
  };
});
function pieOpt(mode: "plus" | "minus") {
  const items = (data.value?.templates ?? [])
    .filter((t) => (mode === "plus" ? t.plus > 0 : t.minus < 0))
    .map((t) => ({ name: t.name, value: Math.abs(mode === "plus" ? t.plus : t.minus) }))
    .sort((a, b) => b.value - a.value);
  if (!items.length) return null;
  const top = items.slice(0, 8);
  const rest = items.slice(8).reduce((s, x) => s + x.value, 0);
  if (rest > 0) top.push({ name: "其他", value: rest });
  return {
    tooltip: { trigger: "item", formatter: "{b}：{c}（{d}%）", ...TIP },
    legend: { bottom: 0, type: "scroll" },
    series: [
      {
        type: "pie",
        radius: ["38%", "66%"],
        center: ["50%", "42%"],
        itemStyle: { borderRadius: 4, borderColor: "#fff", borderWidth: 2 },
        label: { show: false },
        data: top,
      },
    ],
  };
}
const plusOpt = computed(() => pieOpt("plus"));
const minusOpt = computed(() => pieOpt("minus"));
const slotOpt = computed(() => {
  const s = data.value?.slots;
  if (!s?.length) return null;
  return {
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, ...TIP },
    legend: { top: 0 },
    grid: { left: 8, right: 12, top: 32, bottom: 6, containLabel: true },
    xAxis: { type: "category", data: s.map((x) => x.name), ...AX },
    yAxis: { type: "value", ...AX },
    series: [
      { name: "加分", type: "bar", barMaxWidth: 22, data: s.map((x) => x.plus), itemStyle: { color: "#67c23a" } },
      { name: "扣分", type: "bar", barMaxWidth: 22, data: s.map((x) => x.minus), itemStyle: { color: "#f56c6c" } },
      { name: "净变动", type: "bar", barMaxWidth: 22, data: s.map((x) => x.net), itemStyle: { color: "#409eff" } },
    ],
  };
});

/* ---------- 成员概览图表 ---------- */
const cumOpt = computed(() => {
  const t = ms.value?.trend;
  if (!t?.length) return null;
  return {
    tooltip: { trigger: "axis", ...TIP },
    grid: { left: 8, right: 12, top: 20, bottom: 6, containLabel: true },
    xAxis: { type: "category", data: t.map((x) => x.date), ...AX },
    yAxis: { type: "value", ...AX },
    series: [
      {
        name: "余额",
        type: "line",
        smooth: true,
        data: t.map((x) => x.cumulative),
        itemStyle: { color: "#409eff" },
        areaStyle: { opacity: 0.15 },
      },
    ],
  };
});
const mtplOpt = computed(() => {
  const ts = ms.value?.templateStats;
  if (!ts?.length) return null;
  return {
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, ...TIP },
    legend: { top: 0 },
    grid: { left: 8, right: 12, top: 32, bottom: 6, containLabel: true },
    xAxis: { type: "category", data: ts.map((t) => t.name), ...AX },
    yAxis: { type: "value", ...AX },
    series: [
      { name: "加分", type: "bar", stack: "t", barMaxWidth: 26, data: ts.map((t) => t.earned), itemStyle: { color: "#67c23a" } },
      { name: "扣分", type: "bar", stack: "t", barMaxWidth: 26, data: ts.map((t) => t.spent), itemStyle: { color: "#f56c6c" } },
    ],
  };
});
const mslotOpt = computed(() => {
  const ss = ms.value?.slotStats;
  if (!ss?.length) return null;
  return {
    tooltip: { trigger: "axis", axisPointer: { type: "shadow" }, ...TIP },
    grid: { left: 8, right: 12, top: 12, bottom: 6, containLabel: true },
    xAxis: { type: "value", ...AX },
    yAxis: { type: "category", data: ss.map((s) => s.name).reverse(), ...AX },
    series: [
      {
        name: "净变动",
        type: "bar",
        barMaxWidth: 16,
        data: ss.map((s) => s.earned + s.spent).reverse(),
        itemStyle: { borderRadius: 3, color: (p: { value: number }) => (p.value >= 0 ? "#67c23a" : "#f56c6c") },
        label: { show: true, position: "right", color: "#606266", formatter: (p: { value: number }) => fmtSigned(p.value) },
      },
    ],
  };
});

/* ---------- 透视表 + 导出 + 单元格下钻 ---------- */
const pivotRows = computed(() => {
  if (!data.value) return [];
  return data.value.members.map((m) => ({ id: m.id, name: m.name, _net: m.net, ...m.byTemplate }));
});
function pivotSummary({ columns, data: rows }: { columns: { property?: string }[]; data: Record<string, unknown>[] }) {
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
  const lines = [["成员", ...tpls.map((t) => t.name), "合计"].join(",")];
  for (const m of data.value.members) {
    lines.push([m.name, ...tpls.map((t) => m.byTemplate[t.id] ?? 0), m.net].join(","));
  }
  lines.push(["合计", ...tpls.map((t) => t.net), data.value.members.reduce((s, m) => s + m.net, 0)].join(","));
  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "流水分析-成员透视.csv";
  a.click();
  URL.revokeObjectURL(a.href);
  ElMessage.success("已导出");
}

const cellVisible = ref(false);
const cellLoading = ref(false);
const cellTitle = ref("");
const cellLogs = ref<unknown[]>([]);
const cellTotal = ref(0);
const cellPage = ref(1);
const cellPageSize = 20;
const cellMemberId = ref("");
const cellTemplateId = ref("");

function openCellDetail(row: Record<string, unknown>, col: { property?: string }) {
  const tplId = col.property;
  if (!tplId || ["name", "_net", "id"].includes(tplId)) return;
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
    const res = await orgApi.listPointLogs(orgId, {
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

onMounted(loadAll);
</script>

<style scoped>
.head-card {
  margin-bottom: 14px;
}
.head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.head-left {
  display: flex;
  align-items: center;
  gap: 12px;
}
.head-title {
  margin: 0;
  font-size: 18px;
}
.head-filters {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.layout-row {
  display: flex;
  gap: 14px;
  align-items: flex-start;
}
/* 左侧成员栏 */
.member-card {
  width: 240px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: calc(100vh - 220px);
  overflow-y: auto;
  position: sticky;
  top: 76px;
}
.member-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 9px 12px;
  border: 1px solid #ebeef5;
  border-radius: 6px;
  cursor: pointer;
  font-size: 13px;
  transition: all 0.15s;
}
.member-item:hover {
  border-color: #409eff;
  background: #f5f9ff;
}
.member-item.on {
  border-color: #409eff;
  background: #ecf5ff;
  color: #409eff;
  font-weight: 600;
}
.member-item.item-all {
  font-weight: 600;
}
.mi-net {
  font-weight: 600;
}
.mi-net.plus {
  color: #67c23a;
}
.mi-net.minus {
  color: #f56c6c;
}
/* 右侧 */
.content-col {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.stat-cards {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 12px;
}
.stat-card {
  background: #f8f9fb;
  border: 1px solid #ebeef5;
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
  font-size: 22px;
  font-weight: 700;
}
.stat-card .v.plus {
  color: #67c23a;
}
.stat-card .v.minus {
  color: #f56c6c;
}
.stat-card .v.primary {
  color: #409eff;
}
.chart-row {
  display: grid;
  gap: 14px;
}
.chart-row.two {
  grid-template-columns: 3fr 2fr;
}
.chart-row.three {
  grid-template-columns: repeat(3, 1fr);
}
.chart-card {
  min-width: 0;
}
.card-title {
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 8px;
  display: flex;
  align-items: center;
  gap: 8px;
}
.title-tag {
  font-size: 12px;
  font-weight: 400;
  color: #909399;
  background: #f0f2f5;
  border-radius: 4px;
  padding: 1px 8px;
}
/* 成员概览头 */
.member-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
}
.mh-left {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.mh-name {
  font-size: 20px;
  font-weight: 700;
}
.mh-sub {
  color: #909399;
  font-size: 13px;
}
.mh-balance {
  text-align: right;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.mh-balance .k {
  font-size: 12px;
  color: #909399;
}
.mh-balance .v {
  font-size: 28px;
  font-weight: 700;
}
/* 透视表 */
.table-card :deep(.el-table__cell) {
  cursor: pointer;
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
  .chart-row.two,
  .chart-row.three {
    grid-template-columns: 1fr;
  }
  .layout-row {
    flex-direction: column;
  }
  .member-card {
    width: 100%;
    max-height: none;
    position: static;
  }
}
</style>
