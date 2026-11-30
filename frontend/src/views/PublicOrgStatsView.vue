<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { ElMessage } from "element-plus";
import { Refresh, Trophy } from "@element-plus/icons-vue";
import { orgApi, type PublicOrgStatsData, type PublicMemberLogsData, type PublicMemberRankItem, type PublicLogsData } from "@/api";
import { ApiError } from "@/api/http";
import AltchaWidget from "@/components/AltchaWidget.vue";
import SiteFooter from "@/components/SiteFooter.vue";
import { usePublicAccess, isPublicAuthError } from "@/composables/publicAccess";
import DateRangeQuick from "@/components/DateRangeQuick.vue";
import EChart from "@/components/charts/EChart.vue";

type Stats = PublicOrgStatsData;

const route = useRoute();
const orgId = route.params.orgId as string;

const loading = ref(true);
const denied = ref(false);
const data = ref<Stats | null>(null);
const granularity = ref<"day" | "month">("day");

/* ---------- 防刷人机验证门：无有效令牌时先完成 altcha，再拉数据 ---------- */
const { needVerify, verifying, ensure, needCode, accessHint, onAltchaVerified } = usePublicAccess(orgId);
const gateCode = ref("");
const gateRef = ref<InstanceType<typeof AltchaWidget>>();
const gateFailed = ref(false);
const gateChallengeUrl = `/api/altcha/challenge?org=${encodeURIComponent(orgId)}`;
function loadAll() {
  load();
  loadLogs(1);
  loadExportMeta();
}

/* ---------- 公示表格导出（服务器定期缓存整表，不支持自选时间范围，减轻服务器压力） ---------- */
const exportMeta = ref<{ generatedAt: string | null; sizeBytes: number | null; ttlHours: number } | null>(null);
const exporting = ref(false);
async function loadExportMeta() {
  try {
    exportMeta.value = await orgApi.publicExportMeta(orgId);
  } catch {
    /* 元信息失败不影响主功能 */
  }
}
function fmtCacheTime(iso: string) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
async function downloadExport() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const blob = await orgApi.publicExportDownload(orgId);
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `公示表格_${data.value?.org?.name ?? ""}.xlsx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
    ElMessage.success("已开始下载");
    loadExportMeta();
  } catch (e) {
    // 401 由验证门接管，这里不重复提示
    if (!(e instanceof ApiError && e.status === 401)) {
      ElMessage.error(e instanceof ApiError ? e.message : "导出失败，请稍后再试");
    }
  } finally {
    exporting.value = false;
  }
}
async function onGateVerified(payload: string) {
  gateFailed.value = false;
  const ok = await onAltchaVerified(payload, gateCode.value.trim() || undefined);
  if (ok) loadAll();
  else {
    gateFailed.value = true;
    gateRef.value?.reset();
  }
}

/* ---------- 时间范围：默认昨天 ---------- */
const quickMode = ref<"yesterday" | "today" | "all">("yesterday");
const customRange = ref<[string, string] | null>(null);

function dateStr(offset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const rangeParams = computed(() => {
  if (customRange.value) return { startDate: customRange.value[0], endDate: customRange.value[1] };
  if (quickMode.value === "yesterday") return { startDate: dateStr(-1), endDate: dateStr(-1) };
  if (quickMode.value === "today") return { startDate: dateStr(0), endDate: dateStr(0) };
  return {};
});
const rangeLabel = computed(() => {
  if (customRange.value) {
    const [s, e] = customRange.value;
    return s === e ? s.slice(5) : `${s.slice(5)}~${e.slice(5)}`;
  }
  if (quickMode.value === "yesterday") return "昨日";
  if (quickMode.value === "today") return "今日";
  return "全部";
});

watch([quickMode, customRange], () => {
  load();
  loadLogs(1);
});

async function load() {
  loading.value = true;
  denied.value = false;
  try {
    data.value = (await orgApi.publicStats(orgId, rangeParams.value)) as Stats;
  } catch (e) {
    // 令牌失效（401）由验证门接管，不当作「未公开」
    denied.value = !isPublicAuthError(e);
    data.value = null;
  } finally {
    loading.value = false;
  }
}

const fmtSigned = (n: number) => (n > 0 ? `+${n}` : `${n}`);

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
        return `${t.name}<br/>获得 +${t.earned}　扣除 ${Math.abs(t.spent)}<br/>共 ${t.count} 次`;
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
  const r = data.value?.range;
  if (!s || !r) return [];
  const lb = rangeLabel.value;
  return [
    { label: "成员", value: s.memberTotal, sub: `启用 ${s.memberActive}`, cls: "" },
    { label: "累计余额", value: s.totalBalance, sub: "全体积分合计", cls: "" },
    { label: `${lb}发放`, value: `+${r.earned}`, sub: `${lb}扣除 ${Math.abs(r.spent)}`, cls: "plus" },
    { label: `${lb}净变动`, value: fmtSigned(r.net), sub: `${lb}参与成员 ${r.memberCount}`, cls: r.net > 0 ? "plus" : r.net < 0 ? "minus" : "" },
    { label: `${lb}流水`, value: r.logCount, sub: r.hasFilter ? `${r.startDate?.slice(5)} ~ ${r.endDate?.slice(5)}` : "全部时间", cls: "" },
    { label: "累计发放", value: `+${s.totalEarned}`, sub: `累计扣除 ${s.totalSpent}`, cls: "plus" },
  ];
});

const medal = (i: number) => (i === 0 ? "🥇" : i === 1 ? "🥈" : i === 2 ? "🥉" : `${i + 1}`);

/* 成员积分榜对话框（分页，日期筛选默认全部） */
const rankVisible = ref(false);
const rankLoading = ref(false);
const rankSort = ref<"rangeNet" | "balance">("rangeNet");
const rankOrder = ref<"desc" | "asc">("desc");
const rankRange = ref<[string, string] | null>(null);
const rankPage = ref(1);
const rankPageSize = 20;
const rankTotal = ref(0);
const rankList = ref<PublicMemberRankItem[]>([]);

const rankRangeLabel = computed(() => {
  if (!rankRange.value) return "全部";
  const [s, e] = rankRange.value;
  return s === e ? s.slice(5) : `${s.slice(5)}~${e.slice(5)}`;
});

function openRank() {
  rankVisible.value = true;
  rankPage.value = 1;
  loadRank();
}

async function loadRank() {
  rankLoading.value = true;
  try {
    let startDate: string | undefined;
    let endDate: string | undefined;
    if (rankRange.value) [startDate, endDate] = rankRange.value;
    const res = await orgApi.publicMemberRank(orgId, {
      page: rankPage.value,
      pageSize: rankPageSize,
      sort: rankSort.value,
      order: rankOrder.value,
      startDate,
      endDate,
    });
    rankList.value = res.list;
    rankTotal.value = res.total;
  } catch {
    ElMessage.error("加载积分榜失败");
  } finally {
    rankLoading.value = false;
  }
}

function onRankPage(p: number) {
  rankPage.value = p;
  loadRank();
}

function onRankFilterChange() {
  rankPage.value = 1;
  loadRank();
}

const rankNumber = (index: number) => (rankPage.value - 1) * rankPageSize + index + 1;

watch([rankSort, rankOrder], () => {
  rankPage.value = 1;
  if (rankVisible.value) loadRank();
});

/* 成员详细流水对话框 */
const logsVisible = ref(false);
const logsLoading = ref(false);
const currentMemberId = ref("");
const currentMemberName = ref("");
const currentMemberActive = ref(true);
const memberLogs = ref<PublicMemberLogsData | null>(null);

/** 单条流水详情（点行查看完整备注/原因；公示记录行带成员名，成员流水行不带） */
interface LogDetailRow {
  point: number;
  createdAt: string;
  note: string | null;
  /** 业务发生日期 */
  logDate?: string | null;
  /** 变动前后余额（历史快照） */
  balanceBefore?: number | null;
  balanceAfter?: number | null;
  active?: boolean;
  archiveReason?: string | null;
  memberName?: string;
  templateName: string | null;
  slotName: string | null;
  slotTime: string | null;
  /** 公示事件留痕（归档/恢复/修正） */
  events?: { type: string; content: string | null; createdAt: string }[];
}
const logDetail = ref<LogDetailRow | null>(null);
const logDetailVisible = ref(false);
function openLogDetail(row: LogDetailRow) {
  logDetail.value = row;
  logDetailVisible.value = true;
}

/* ---------- 公示积分记录流（主页直览，含完整原因备注） ---------- */
const mainLogs = ref<PublicLogsData | null>(null);
const mainLogsPage = ref(1);
const mainLogsLoading = ref(false);

async function loadLogs(page = 1) {
  mainLogsLoading.value = true;
  try {
    mainLogs.value = await orgApi.publicLogs(orgId, { page, pageSize: 8, ...rangeParams.value });
    mainLogsPage.value = page;
  } catch {
    /* 公示页静默失败 */
  } finally {
    mainLogsLoading.value = false;
  }
}

/** 空状态快捷入口：切到「全部」并重查记录 */
function showAllLogs() {
  customRange.value = null;
  quickMode.value = "all";
}

function openMemberLogs(row: PublicMemberRankItem) {
  currentMemberId.value = row.id;
  currentMemberName.value = row.name;
  currentMemberActive.value = row.active;
  memberLogs.value = null;
  logsRange.value = null; // 默认全部，可手动选日期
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

/** 本地日期 YYYY-MM-DD（业务发生日期；避免 UTC 偏移一天） */
function fmtPubDay(d: string) {
  const x = new Date(d);
  if (isNaN(x.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}

onMounted(() => {
  if (ensure()) loadAll();
  else loading.value = false; // 无令牌：先展示验证门
});
</script>

<template>
  <div class="public-page">
    <!-- 防刷人机验证门 -->
    <div v-if="needVerify" class="denied">
      <div class="denied-icon">🛡️</div>
      <h2>访问验证</h2>
      <p>{{ accessHint || "本公示页已开启防刷验证，完成下方校验后即可查看内容。" }}</p>
      <div v-if="needCode" class="gate-code">
        <input v-model="gateCode" type="password" class="gate-code-input" placeholder="请输入访问密码" autocomplete="off" />
        <div class="gate-code-tip">输入密码后，完成下方校验即可进入</div>
      </div>
      <div class="gate-widget">
        <AltchaWidget ref="gateRef" :challenge-url="gateChallengeUrl" @verified="onGateVerified" />
      </div>
      <p v-if="verifying" class="gate-tip">校验中…</p>
      <p v-else-if="gateFailed" class="gate-tip gate-err">{{ needCode && gateCode ? "密码或验证未通过，请重试" : "验证未通过，请重试" }}</p>
    </div>

    <div v-else-if="denied" class="denied">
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
        <div class="head-actions">
          <el-button type="primary" :icon="Trophy" @click="openRank">成员积分榜</el-button>
          <el-button :icon="Refresh" circle @click="load" title="刷新" />
        </div>
      </header>

      <!-- 时间范围筛选：默认昨天 -->
      <div class="range-bar">
        <el-radio-group v-model="quickMode" size="small">
          <el-radio-button value="yesterday">昨天</el-radio-button>
          <el-radio-button value="today">今天</el-radio-button>
          <el-radio-button value="all">全部</el-radio-button>
        </el-radio-group>
        <DateRangeQuick v-model="customRange" width="250px" size="small" placeholder="自定义范围" />
        <span class="range-hint">当前展示：{{ rangeLabel }}</span>
      </div>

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
          <h2>积分走势<span class="hint">全期累计，不随上方时间范围变化</span></h2>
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
          <div class="panel-head"><h2>模板分布（{{ rangeLabel }}）</h2></div>
          <EChart v-if="templateOption" :option="templateOption" height="240px" />
          <div v-else class="empty">暂无模板数据</div>
        </section>

        <!-- 时段分布 -->
        <section class="panel">
          <div class="panel-head"><h2>时段分布（{{ rangeLabel }}）</h2></div>
          <EChart v-if="slotOption" :option="slotOption" height="240px" />
          <div v-else class="empty">暂无时段数据</div>
        </section>
      </div>

      <!-- 积分记录（主页直览，点行看完整备注） -->
      <section class="panel">
        <div class="panel-head">
          <h2>积分记录（{{ rangeLabel }}）<span class="hint">点击任意一行查看完整备注</span></h2>
          <div class="export-side">
            <span v-if="exportMeta?.generatedAt" class="muted" style="font-size: 12px">
              表格缓存：{{ fmtCacheTime(exportMeta.generatedAt) }}（约每 {{ exportMeta.ttlHours }} 小时更新）
            </span>
            <el-button size="small" :loading="exporting" @click="downloadExport">导出 XLSX</el-button>
          </div>
        </div>
        <div v-loading="mainLogsLoading">
          <el-table
            v-if="mainLogs?.list.length"
            :data="mainLogs.list"
            size="small"
            stripe
            class="logs-table"
            @row-click="openLogDetail"
          >
            <el-table-column label="时间" width="160">
              <template #default="{ row }">
                <span class="muted">{{ fmtPublicTime(row.createdAt) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="发生日期" width="110">
              <template #default="{ row }">
                <span :class="{ muted: !row.logDate }">{{ row.logDate ? fmtPubDay(row.logDate) : "-" }}</span>
              </template>
            </el-table-column>
            <el-table-column prop="memberName" label="成员" min-width="100" />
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
            <el-table-column label="时段" min-width="100">
              <template #default="{ row }">
                <span v-if="row.slotName">{{ row.slotName }} <span class="muted">({{ row.slotTime }})</span></span>
                <span v-else class="muted">-</span>
              </template>
            </el-table-column>
            <el-table-column label="原因备注" min-width="200">
              <template #default="{ row }">
                <span class="note-text">{{ row.note || "-" }}</span>
              </template>
            </el-table-column>
          </el-table>
          <div v-else-if="!mainLogsLoading" class="logs-empty">
            当前范围（{{ rangeLabel }}）内暂无积分记录
            <el-button v-if="quickMode !== 'all' || customRange" link type="primary" size="small" @click="showAllLogs">
              查看全部记录
            </el-button>
          </div>
          <div v-if="mainLogs && mainLogs.total > mainLogs.pageSize" class="pager">
            <el-pagination
              layout="total, prev, pager, next"
              :total="mainLogs.total"
              :page-size="mainLogs.pageSize"
              :current-page="mainLogsPage"
              @current-change="loadLogs"
              small
            />
          </div>
        </div>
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
          <el-table :data="memberLogs.list" size="small" stripe class="logs-table" @row-click="openLogDetail">
            <el-table-column label="时间" width="160">
              <template #default="{ row }">
                <span class="muted">{{ fmtPublicTime(row.createdAt) }}</span>
              </template>
            </el-table-column>
            <el-table-column label="发生日期" width="110">
              <template #default="{ row }">
                <span :class="{ muted: !row.logDate }">{{ row.logDate ? fmtPubDay(row.logDate) : "-" }}</span>
              </template>
            </el-table-column>
            <el-table-column label="变动" width="80" align="right">
              <template #default="{ row }">
                <span class="balance" :class="row.point >= 0 ? 'plus' : 'minus'">
                  {{ row.point > 0 ? `+${row.point}` : row.point }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="模板" min-width="100">
              <template #default="{ row }">
                <span :class="{ muted: !row.templateName }">{{ row.templateName || "-" }}</span>
              </template>
            </el-table-column>
            <el-table-column label="时段" min-width="100">
              <template #default="{ row }">
                <span v-if="row.slotName">{{ row.slotName }} <span class="muted">({{ row.slotTime }})</span></span>
                <span v-else class="muted">-</span>
              </template>
            </el-table-column>
            <el-table-column label="状态" width="76">
              <template #default="{ row }">
                <el-tag :type="row.active ? 'primary' : 'info'" size="small" effect="light">
                  {{ row.active ? "流水" : "归档" }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="备注" min-width="150">
              <template #default="{ row }">
                <span class="note-text">{{ row.note || "-" }}</span>
                <div v-if="!row.active && row.archiveReason" class="archive-reason">归档原因：{{ row.archiveReason }}</div>
              </template>
            </el-table-column>
          </el-table>
          <div class="muted log-tip">点击任意一行可查看该条流水的完整详情</div>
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

    <!-- 单条流水详情对话框（公示页可完整查看备注/原因） -->
    <el-dialog v-model="logDetailVisible" :title="logDetail?.memberName ? `${logDetail.memberName} 的流水详情` : '流水详情'" width="480px" append-to-body>
      <template v-if="logDetail">
        <div class="log-detail">
          <div class="log-detail-point">
            <span class="balance" :class="logDetail.point >= 0 ? 'plus' : 'minus'">
              {{ logDetail.point > 0 ? `+${logDetail.point}` : logDetail.point }}
            </span>
            <span class="muted">分</span>
          </div>
          <div class="log-detail-grid">
            <template v-if="logDetail.memberName">
              <span class="k">成员</span><span>{{ logDetail.memberName }}</span>
            </template>
            <span class="k">时间</span><span>{{ fmtPublicTime(logDetail.createdAt) }}</span>
            <template v-if="logDetail.logDate">
              <span class="k">发生日期</span><span>{{ fmtPubDay(logDetail.logDate) }}</span>
            </template>
            <span class="k">模板</span><span>{{ logDetail.templateName || "未用模板" }}</span>
            <span class="k">时段</span>
            <span>{{ logDetail.slotName ? `${logDetail.slotName}（${logDetail.slotTime ?? ""}）` : "未标记时段" }}</span>
            <template v-if="logDetail.active !== undefined">
              <span class="k">状态</span>
              <span>{{ logDetail.active ? "计入余额" : "已归档（不计入余额）" }}</span>
            </template>
            <template v-if="logDetail.balanceBefore != null && logDetail.balanceAfter != null">
              <span class="k">变动前余额</span><span>{{ logDetail.balanceBefore }}</span>
              <span class="k">变动后余额</span><span>{{ logDetail.balanceAfter }}</span>
            </template>
            <template v-if="logDetail.note">
              <span class="k">原因备注</span><span class="log-detail-note">{{ logDetail.note }}</span>
            </template>
            <template v-if="!logDetail.active && logDetail.archiveReason">
              <span class="k">归档原因</span><span class="log-detail-note">{{ logDetail.archiveReason }}</span>
            </template>
          </div>
          <div v-if="logDetail.events?.length" class="log-events">
            <div class="log-events-title">变动记录（公开留痕）</div>
            <div v-for="(ev, i) in logDetail.events" :key="`${ev.createdAt}-${i}`" class="log-event-row">
              <el-tag size="small" :type="ev.type === 'correct' ? 'warning' : ev.type === 'restore' ? 'success' : 'info'" effect="light">
                {{ ev.type === "correct" ? "修正" : ev.type === "restore" ? "恢复" : "归档" }}
              </el-tag>
              <span class="log-event-content">{{ ev.content || "—" }}</span>
              <span class="muted log-event-time">{{ fmtPublicTime(ev.createdAt) }}</span>
            </div>
          </div>
        </div>
      </template>
    </el-dialog>

    <!-- 成员积分榜对话框 -->
    <el-dialog v-model="rankVisible" title="成员积分榜" width="720px" top="6vh">
      <div v-loading="rankLoading" class="rank-dialog">
        <div class="muted rank-tip">点击成员行可查看该成员的积分流水明细</div>
        <div class="rank-toolbar">
          <el-radio-group v-model="rankSort" size="small">
            <el-radio-button value="rangeNet">净分排序</el-radio-button>
            <el-radio-button value="balance">累计余额</el-radio-button>
          </el-radio-group>
          <el-radio-group v-model="rankOrder" size="small">
            <el-radio-button value="desc">降序</el-radio-button>
            <el-radio-button value="asc">升序</el-radio-button>
          </el-radio-group>
          <div class="rank-filter">
            <DateRangeQuick v-model="rankRange" width="230px" size="small" placeholder="日期" @change="onRankFilterChange" />
            <span class="muted">净分范围：{{ rankRangeLabel }} · 共 {{ rankTotal }} 人</span>
          </div>
        </div>
        <el-table :data="rankList" size="small" stripe @row-click="openMemberLogs" class="rank-table">
          <el-table-column label="#" width="60">
            <template #default="{ $index }">
              <span class="rank">{{ medal(rankNumber($index) - 1) }}</span>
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
          <el-table-column :label="`净分（${rankRangeLabel}）`" width="130" align="right">
            <template #default="{ row }">
              <span class="balance" :class="row.rangeNet > 0 ? 'plus' : row.rangeNet < 0 ? 'minus' : 'muted'">
                {{ row.rangeNet > 0 ? `+${row.rangeNet}` : row.rangeNet }}
              </span>
            </template>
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
        <div class="pager">
          <el-pagination
            layout="total, prev, pager, next"
            :total="rankTotal"
            :page-size="rankPageSize"
            :current-page="rankPage"
            @current-change="onRankPage"
            small
          />
        </div>
      </div>
    </el-dialog>
    <SiteFooter />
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
/* 验证门扩展 */
.gate-code { margin: 10px 0 6px; }
.gate-code-input { width: 280px; padding: 9px 12px; border: 1px solid #dcdfe6; border-radius: 6px; font-size: 14px; outline: none; }
.gate-code-input:focus { border-color: #409eff; }
.gate-code-tip { font-size: 12px; color: #909399; margin-top: 6px; }
.gate-widget { margin-top: 14px; }
.gate-tip { margin-top: 12px; font-size: 13px; color: var(--app-text-muted, #969799); }
.gate-tip.gate-err { color: #e5484d; }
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
.head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.rank-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
  flex-wrap: wrap;
  gap: 8px;
}
.range-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.range-hint {
  color: #909399;
  font-size: 13px;
}
.cards {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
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
.export-side {
  display: flex;
  align-items: center;
  gap: 10px;
}
.panel-head h2 {
  margin: 0;
  font-size: 15px;
}
.panel-head .hint {
  margin-left: 8px;
  font-size: 12px;
  font-weight: 400;
  color: #909399;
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
  word-break: break-all;
  white-space: normal;
  max-width: 200px;
}
/* 流水表格：行可点击，备注完整换行展示 */
.logs-table :deep(tbody tr) {
  cursor: pointer;
}
.logs-table .note-text {
  color: #606266;
  word-break: break-all;
  white-space: pre-wrap;
}
.log-tip {
  margin-top: 8px;
  text-align: right;
  font-size: 12px;
}
.logs-empty {
  padding: 24px 0;
  text-align: center;
  color: #909399;
  font-size: 13px;
}
.rank-tip {
  margin-bottom: 8px;
  font-size: 12px;
}
/* 单条流水详情 */
.log-detail {
  padding: 4px 6px;
}
.log-detail-point {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-bottom: 14px;
}
.log-detail-point .balance {
  font-size: 28px;
  font-weight: 600;
}
.log-detail-grid {
  display: grid;
  grid-template-columns: 72px 1fr;
  gap: 10px 12px;
  font-size: 14px;
  line-height: 1.5;
}
.log-detail-grid .k {
  color: #909399;
}
.log-detail-note {
  word-break: break-all;
  white-space: pre-wrap;
}
.log-events {
  margin-top: 16px;
  border-top: 1px solid #ebeef5;
  padding-top: 12px;
}
.log-events-title {
  font-size: 13px;
  color: #909399;
  margin-bottom: 8px;
}
.log-event-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 13px;
  line-height: 1.6;
  padding: 4px 0;
}
.log-event-content {
  flex: 1;
  word-break: break-all;
  white-space: pre-wrap;
}
.log-event-time {
  flex: none;
  font-size: 12px;
}
.rank-filter {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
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
