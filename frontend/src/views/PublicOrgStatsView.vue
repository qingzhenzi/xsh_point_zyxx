<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRoute } from "vue-router";
import { ElMessage } from "element-plus";
import { Refresh } from "@element-plus/icons-vue";
import { orgApi, type PublicOrgStatsData, type PublicMemberLogsData } from "@/api";
import DateRangeQuick from "@/components/DateRangeQuick.vue";
import EChart from "@/components/charts/EChart.vue";

type Stats = PublicOrgStatsData;

const route = useRoute();
const orgId = route.params.orgId as string;

const loading = ref(true);
const denied = ref(false);
const data = ref<Stats | null>(null);
const granularity = ref<"day" | "month">("day");

async function load() {
  loading.value = true;
  denied.value = false;
  try {
    data.value = (await orgApi.publicStats(orgId)) as Stats;
  } catch {
    denied.value = true;
    data.value = null;
  } finally {
    loading.value = false;
  }
}

const aggregated = computed(() => {
  if (!data.value) return [];
  if (granularity.value === "day") return data.value.trend;
  const map = new Map<string, { date: string; delta: number; cumulative: number }>();
  for (const t of data.value.trend) {
    const key = t.date.slice(0, 7);
    const cur = map.get(key);
    if (cur) {
      cur.delta += t.delta;
      cur.cumulative = t.cumulative;
    } else {
      map.set(key, { date: key, delta: t.delta, cumulative: t.cumulative });
    }
  }
  return [...map.values()];
});

const trendOption = computed(() => {
  const d = aggregated.value;
  return {
    tooltip: { trigger: "axis" },
    legend: { data: ["净变动", "累计总余额"], top: 0 },
    grid: { left: 8, right: 8, top: 30, bottom: 8, containLabel: true },
    xAxis: {
      type: "category",
      data: d.map((t) => t.date),
      axisLabel: { formatter: (v: string) => (granularity.value === "month" ? v : v.slice(5)) },
    },
    yAxis: { type: "value", splitLine: { lineStyle: { type: "dashed" } } },
    series: [
      {
        name: "净变动",
        type: "bar",
        data: d.map((t) => t.delta),
        itemStyle: { color: (p: { value: number }) => (p.value >= 0 ? "#3fbf7f" : "#e5484d") },
        barMaxWidth: 18,
      },
      {
        name: "累计总余额",
        type: "line",
        data: d.map((t) => t.cumulative),
        smooth: true,
        showSymbol: d.length <= 40,
        lineStyle: { width: 2, color: "#409eff" },
        areaStyle: { opacity: 0.08, color: "#409eff" },
      },
    ],
  };
});

const templateOption = computed(() => {
  const stats = data.value?.templateRank ?? [];
  if (!stats.length) return null;
  return {
    tooltip: {
      trigger: "axis",
      formatter: (ps: any[]) => {
        const t = stats[ps[0].dataIndex];
        return `${t.name}<br/>获得 +${t.earned}　扣除 ${t.spent}<br/>共 ${t.count} 次`;
      },
    },
    grid: { left: 8, right: 20, top: 8, bottom: 8, containLabel: true },
    xAxis: { type: "value", splitLine: { lineStyle: { type: "dashed" } } },
    yAxis: {
      type: "category",
      data: stats.map((t) => t.name),
      inverse: true,
      axisLabel: { width: 100, overflow: "truncate" },
    },
    series: [
      { name: "获得", type: "bar", stack: "s", data: stats.map((t) => t.earned), color: "#3fbf7f", barMaxWidth: 16 },
      { name: "扣除", type: "bar", stack: "s", data: stats.map((t) => t.spent), color: "#e5484d", barMaxWidth: 16 },
    ],
  };
});

const slotOption = computed(() => {
  const stats = data.value?.slotRank ?? [];
  if (!stats.length) return null;
  return {
    tooltip: {
      trigger: "axis",
      formatter: (ps: any[]) => {
        const t = stats[ps[0].dataIndex];
        return `${t.name}<br/>${t.count} 次 · 合计 ${t.points} 分`;
      },
    },
    grid: { left: 8, right: 20, top: 8, bottom: 8, containLabel: true },
    xAxis: { type: "value", splitLine: { lineStyle: { type: "dashed" } } },
    yAxis: {
      type: "category",
      data: stats.map((t) => t.name),
      inverse: true,
      axisLabel: { width: 100, overflow: "truncate" },
    },
    series: [{ name: "积分", type: "bar", data: stats.map((t) => t.points), color: "#409eff", barMaxWidth: 16 }],
  };
});

const cards = computed(() => {
  const s = data.value?.stats;
  if (!s) return [];
  return [
    { label: "成员", value: s.memberTotal, sub: `启用 ${s.memberActive}`, cls: "" },
    { label: "总余额", value: s.totalBalance, sub: "全体积分合计", cls: "" },
    { label: "本月发放", value: `+${s.monthEarned}`, sub: `本月扣除 ${s.monthSpent}`, cls: "plus" },
    { label: "累计发放", value: `+${s.totalEarned}`, sub: `累计扣除 ${s.totalSpent}`, cls: "plus" },
    { label: "流水总数", value: s.logCount, sub: "含归档流水", cls: "" },
  ];
});

const medal = (i: number) => (i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : `${i + 1}`);

/* 成员详细流水对话框 */
const logsVisible = ref(false);
const logsLoading = ref(false);
const currentMemberId = ref("");
const currentMemberName = ref("");
const currentMemberActive = ref(true);
const memberLogs = ref<PublicMemberLogsData | null>(null);

function openMemberLogs(row: Stats["memberRank"][number]) {
  currentMemberId.value = row.id;
  currentMemberName.value = row.name;
  currentMemberActive.value = row.active;
  memberLogs.value = null;
  logsRange.value = null;
  logsVisible.value = true;
  loadMemberLogs(1);
}

const logsRange = ref<[string, string] | null>(null);

async function loadMemberLogs(page = 1) {
  if (!currentMemberId.value) return;
  logsLoading.value = true;
  try {
    const [startDate, endDate] = logsRange.value ?? [];
    memberLogs.value = await orgApi.publicMemberLogs(orgId, currentMemberId.value, {
      page,
      pageSize: 10,
      startDate: startDate || undefined,
      endDate: endDate || undefined,
    });
  } catch {
    ElMessage.error("加载流水失败");
  } finally {
    logsLoading.value = false;
  }
}

function fmtPublicTime(d: string) {
  return new Date(d).toLocaleString("zh-CN", { hour12: false });
}

onMounted(load);
</script>

<template>
  <div class="public-page">
    <div v-if="denied" class="denied">
      <div class="denied-icon">🔒</div>
      <h2>该组织未公开分析页</h2>
      <p>组织管理者可在组织设置中开启「公示完整分析页」后分享链接。</p>
    </div>

    <div v-else class="content" v-loading="loading">
      <!-- 头部 -->
      <header class="head">
        <div>
          <div class="head-title">
            <h1>{{ data?.org.name }}</h1>
            <el-tag type="success" effect="light" size="small">公示</el-tag>
          </div>
          <p class="head-desc">{{ data?.org.description || "积分管理公开分析页" }}</p>
        </div>
        <el-button :icon="Refresh" circle @click="load" title="刷新" />
      </header>

      <!-- 统计卡 -->
      <div class="cards">
        <div v-for="c in cards" :key="c.label" class="card">
          <span class="card-label">{{ c.label }}</span>
          <span class="card-value" :class="c.cls">{{ c.value }}</span>
          <span class="card-sub">{{ c.sub }}</span>
        </div>
      </div>

      <!-- 趋势 -->
      <section class="panel">
        <div class="panel-head">
          <h2>积分走势</h2>
          <el-radio-group v-model="granularity" size="small">
            <el-radio-button value="day">按日</el-radio-button>
            <el-radio-button value="month">按月</el-radio-button>
          </el-radio-group>
        </div>
        <EChart v-if="aggregated.length" :option="trendOption" height="280px" />
        <div v-else class="empty">暂无流水数据</div>
      </section>

      <div class="grid-2">
        <!-- 模板分布 -->
        <section class="panel">
          <div class="panel-head"><h2>模板分布（获得 / 扣除）</h2></div>
          <EChart v-if="templateOption" :option="templateOption" height="240px" />
          <div v-else class="empty">暂无模板数据</div>
        </section>

        <!-- 时段分布 -->
        <section class="panel">
          <div class="panel-head"><h2>时段分布（合计积分）</h2></div>
          <EChart v-if="slotOption" :option="slotOption" height="240px" />
          <div v-else class="empty">暂无时段数据</div>
        </section>
      </div>

      <!-- 成员积分榜 -->
      <section class="panel">
        <div class="panel-head"><h2>成员积分榜（全员，余额前 500）</h2></div>
        <el-table
          v-if="data?.memberRank.length"
          :data="data.memberRank"
          size="small"
          stripe
          :max-height="420"
          @row-click="openMemberLogs"
          class="rank-table"
        >
          <el-table-column label="#" width="60">
            <template #default="{ $index }">
              <span class="rank">{{ medal($index) }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="name" label="成员" min-width="120">
            <template #default="{ row }">
              {{ row.name }}
              <el-tag v-if="!row.active" size="small" type="info" effect="plain">已归档</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="description" label="描述" min-width="140">
            <template #default="{ row }"><span class="muted">{{ row.description || "-" }}</span></template>
          </el-table-column>
          <el-table-column label="余额" width="110" align="right">
            <template #default="{ row }">
              <span class="balance" :class="row.balance >= 0 ? 'plus' : 'minus'">{{ row.balance }}</span>
            </template>
          </el-table-column>
          <el-table-column label="流水" width="80" align="center">
            <template #default>
              <el-button link type="primary" size="small">查看</el-button>
            </template>
          </el-table-column>
        </el-table>
        <div v-else class="empty">暂无成员数据</div>
      </section>

      <footer class="foot">数据定期更新 · 由本组织管理者公示</footer>
    </div>

    <!-- 成员详细流水对话框 -->
    <el-dialog v-model="logsVisible" :title="`${currentMemberName} 的积分流水`" width="720px" top="6vh">
      <div v-loading="logsLoading" class="member-logs">
        <template v-if="memberLogs">
          <div class="logs-head">
            <div>
              <el-tag :type="currentMemberActive ? 'success' : 'info'" size="small" effect="light">
                {{ currentMemberActive ? "启用" : "已归档" }}
              </el-tag>
              <span class="logs-balance">
                当前余额 <b :class="memberLogs.member.balance >= 0 ? 'plus' : 'minus'">{{ memberLogs.member.balance }}</b> 分
              </span>
            </div>
            <div class="logs-filter">
              <DateRangeQuick v-model="logsRange" width="240px" size="small" placeholder="日期" @change="loadMemberLogs(1)" />
              <span class="muted">共 {{ memberLogs.total }} 条（含归档）</span>
            </div>
          </div>
          <el-table :data="memberLogs.list" size="small" stripe>
            <el-table-column label="时间" width="160">
              <template #default="{ row }">
                <span class="muted">{{ fmtPublicTime(row.createdAt) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="变动" width="80" align="right">
              <template #default="{ row }">
                <span class="balance" :class="row.point >= 0 ? 'plus' : 'minus'">
                  {{ row.point > 0 ? `+${row.point}` : row.point }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="模板" min-width="110">
              <template #default="{ row }">
                <span :class="{ muted: !row.templateName }">{{ row.templateName || "-" }}</span>
              </template>
            </el-table-column>
            <el-table-column label="时段" min-width="110">
              <template #default="{ row }">
                <span v-if="row.slotName">{{ row.slotName }} <span class="muted">({{ row.slotTime }})</span></span>
                <span v-else class="muted">-</span>
              </template>
            </el-table-column>
            <el-table-column label="状态" width="80">
              <template #default="{ row }">
                <el-tag :type="row.active ? 'primary' : 'info'" size="small" effect="light">
                  {{ row.active ? "流水" : "归档" }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="note" label="备注" min-width="120" show-overflow-tooltip>
              <template #default="{ row }">
                <span class="muted">{{ row.note || "-" }}</span>
                <div v-if="!row.active && row.archiveReason" class="archive-reason" :title="row.archiveReason">
                  归档原因：{{ row.archiveReason }}
                </div>
              </template>
            </el-table-column>
          </el-table>
          <div class="pager">
            <el-pagination
              layout="total, prev, pager, next"
              :total="memberLogs.total"
              :page-size="memberLogs.pageSize"
              :current-page="memberLogs.page"
              @current-change="loadMemberLogs"
              small
            />
          </div>
        </template>
      </div>
    </el-dialog>
  </div>
</template>

<style scoped>
.public-page {
  min-height: 100vh;
  background: var(--el-bg-color-page);
  padding: 28px 16px;
}
.content,
.denied {
  max-width: 1080px;
  margin: 0 auto;
}
.denied {
  text-align: center;
  padding-top: 14vh;
  color: var(--app-text-muted);
}
.denied-icon {
  font-size: 52px;
}
.denied h2 {
  margin: 14px 0 6px;
  color: var(--app-text);
}
.head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 18px;
}
.head-title {
  display: flex;
  align-items: center;
  gap: 10px;
}
.head-title h1 {
  margin: 0;
  font-size: 24px;
}
.head-desc {
  margin: 6px 0 0;
  font-size: 13px;
  color: var(--app-text-muted);
}
.cards {
  display: grid;
  grid-template-columns: repeat(5, 1fr);
  gap: 10px;
  margin-bottom: 16px;
}
.card {
  display: flex;
  flex-direction: column;
  gap: 3px;
  background: var(--el-bg-color);
  border-radius: 12px;
  padding: 14px 16px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
}
.card-label {
  font-size: 12px;
  color: var(--app-text-muted);
}
.card-value {
  font-size: 22px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.card-value.plus {
  color: #22a05c;
}
.card-sub {
  font-size: 12px;
  color: var(--app-text-muted);
}
.panel {
  background: var(--el-bg-color);
  border-radius: 12px;
  padding: 16px 18px;
  margin-bottom: 16px;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.04);
}
.panel-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.panel-head h2 {
  margin: 0;
  font-size: 15px;
}
.grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}
.grid-2 .panel {
  margin-bottom: 0;
}
.grid-2 + .panel {
  margin-top: 16px;
}
.empty {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 120px;
  font-size: 13px;
  color: var(--app-text-muted);
}
.rank {
  font-variant-numeric: tabular-nums;
}
.rank-table :deep(tbody tr) {
  cursor: pointer;
}
.member-logs {
  min-height: 200px;
}
.logs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
  flex-wrap: wrap;
  gap: 8px;
}
.logs-filter {
  display: flex;
  align-items: center;
  gap: 10px;
}
.logs-balance {
  margin-left: 10px;
  font-size: 13px;
}
.pager {
  display: flex;
  justify-content: flex-end;
  margin-top: 10px;
}
.archive-reason {
  margin-top: 2px;
  font-size: 12px;
  color: #b8860b;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 200px;
}
.balance {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.balance.plus {
  color: #22a05c;
}
.balance.minus {
  color: #e5484d;
}
.muted {
  color: var(--app-text-muted);
}
.foot {
  text-align: center;
  font-size: 12px;
  color: var(--app-text-muted);
  padding: 10px 0 20px;
}
@media (max-width: 720px) {
  .cards {
    grid-template-columns: repeat(2, 1fr);
  }
  .grid-2 {
    grid-template-columns: 1fr;
  }
}
</style>
