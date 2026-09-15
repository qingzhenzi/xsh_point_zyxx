<script setup lang="ts">
/** 组织公示页（免登录）：概览统计 + 日期范围（趋势始终为全期累计）+ 模板/时段榜 + 成员积分榜 + 成员流水查看（对齐桌面 PublicOrgView） */
import { computed, onMounted, ref } from "vue";
import { useRoute } from "vue-router";
import { showToast } from "vant";
import { orgApi, type PublicOrgStatsData, type PublicMemberRankItem } from "@/api";

const route = useRoute();
const orgId = route.params.orgId as string;

const data = ref<PublicOrgStatsData | null>(null);
const rank = ref<PublicMemberRankItem[]>([]);
const rankPage = ref(1);
const rankLoading = ref(false);
const rankFinished = ref(false);
const sortBy = ref<"rangeNet" | "balance">("balance");
const loading = ref(true);

/* ---------- 日期范围（模板/时段榜与净分排行跟随；趋势始终全期累计） ---------- */
const startDate = ref("");
const endDate = ref("");
const showCal = ref(false);
const calMin = new Date(new Date().getFullYear() - 2, 0, 1);
const calMax = new Date(new Date().getFullYear() + 1, 11, 31);
function fmt(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function onCalConfirm(dates: [Date, Date]) {
  startDate.value = fmt(dates[0]);
  endDate.value = fmt(dates[1]);
  showCal.value = false;
  load();
  loadRank(true);
}
function clearRange() {
  startDate.value = "";
  endDate.value = "";
  load();
  loadRank(true);
}
const rangeParams = () => ({
  ...(startDate.value && { startDate: startDate.value }),
  ...(endDate.value && { endDate: endDate.value }),
});

async function load() {
  try {
    data.value = await orgApi.publicStats(orgId, rangeParams());
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败（组织可能未开启公示）");
  } finally {
    loading.value = false;
  }
}

async function loadRank(reset = false) {
  if (reset) {
    rankPage.value = 1;
    rankFinished.value = false;
  }
  rankLoading.value = true;
  try {
    const d = await orgApi.publicMemberRank(orgId, { page: rankPage.value, pageSize: 20, sort: sortBy.value, ...rangeParams() });
    rank.value = reset ? d.list : [...rank.value, ...d.list];
    if (rank.value.length >= d.total || d.list.length < 20) rankFinished.value = true;
    else rankPage.value += 1;
  } catch {
    rankFinished.value = true;
  } finally {
    rankLoading.value = false;
  }
}

function switchSort(v: "rangeNet" | "balance") {
  sortBy.value = v;
  loadRank(true);
}

/* ---------- 趋势 / 榜单（趋势为全期累计；榜单跟随日期筛选） ---------- */
const trend = computed(() => data.value?.trend ?? []);
const trendMax = computed(() => Math.max(1, ...trend.value.map((t) => Math.abs(t.delta))));
function barH(v: number) {
  return (Math.abs(v) / trendMax.value) * 38;
}
const tplRank = computed(() => (data.value?.templateRank ?? []).filter((t) => t.earned > 0 || t.spent > 0).slice(0, 8));
const slotRank = computed(() => (data.value?.slotRank ?? []).slice(0, 8));
const TPL_MAX = computed(() => Math.max(1, ...tplRank.value.map((t) => Math.max(t.earned, t.spent))));
const SLOT_MAX = computed(() => Math.max(1, ...slotRank.value.map((s) => Math.abs(s.points))));

/* ---------- 成员流水弹层 ---------- */
const showLogs = ref(false);
const logsMember = ref<{ id: string; name: string; balance: number } | null>(null);
const logs = ref<{ point: number; createdAt: string; note: string | null; templateName: string | null; slotName: string | null }[]>([]);
const logsPage = ref(1);
const logsLoading = ref(false);
const logsFinished = ref(false);

async function openLogs(m: PublicMemberRankItem) {
  logsMember.value = { id: m.id, name: m.name, balance: m.balance };
  logs.value = [];
  showLogs.value = true;
  loadLogs(true);
}

async function loadLogs(reset = false) {
  if (!logsMember.value) return;
  if (reset) {
    logsPage.value = 1;
    logsFinished.value = false;
  }
  logsLoading.value = true;
  try {
    const d = await orgApi.publicMemberLogs(orgId, logsMember.value.id, { page: logsPage.value, pageSize: 20 });
    logs.value = reset ? d.list : [...logs.value, ...d.list];
    if (logs.value.length >= d.total || d.list.length < 20) logsFinished.value = true;
    else logsPage.value += 1;
  } catch {
    logsFinished.value = true;
  } finally {
    logsLoading.value = false;
  }
}

onMounted(() => {
  load();
  loadRank(true);
});
</script>

<template>
  <div class="public-page">
    <van-loading v-if="loading" class="pg-pad" vertical>加载中…</van-loading>

    <template v-else-if="data">
      <!-- 组织头 -->
      <div class="pub-head">
        <div class="pub-org">{{ data.org.name }}</div>
        <div v-if="data.org.description" class="pub-desc">{{ data.org.description }}</div>
        <div class="pub-tag">公开统计数据 · {{ data.stats.memberActive }}/{{ data.stats.memberTotal }} 名成员</div>
      </div>

      <!-- 概览 -->
      <div class="stat-grid">
        <div class="stat-cell"><b>{{ data.stats.totalBalance }}</b><span>累计余额</span></div>
        <div class="stat-cell"><b>{{ data.stats.totalEarned }}</b><span>累计发放</span></div>
        <div class="stat-cell"><b>{{ data.stats.totalSpent }}</b><span>累计扣除</span></div>
        <div class="stat-cell"><b>{{ data.stats.logCount }}</b><span>记录数</span></div>
      </div>
      <div class="month-row">
        本月：+{{ data.stats.monthEarned }} / -{{ data.stats.monthSpent }}
      </div>

      <!-- 日期范围（模板/时段榜与净分排行跟随；趋势始终全期累计） -->
      <div class="range-bar">
        <span class="range-label">统计范围：{{ startDate || "全部" }}{{ endDate ? ` ~ ${endDate}` : "" }}</span>
        <span class="range-actions">
          <span class="chip" @click="showCal = true">选择日期</span>
          <span v-if="startDate || endDate" class="chip" @click="clearRange">清除</span>
        </span>
      </div>
      <div v-if="data.range.hasFilter" class="range-sum">
        范围内：+{{ data.range.earned }} / -{{ data.range.spent }}（净 {{ data.range.net > 0 ? "+" : "" }}{{ data.range.net }}，{{ data.range.logCount }} 条，{{ data.range.memberCount }} 人）
      </div>

      <!-- 趋势（全期累计净变动） -->
      <div v-if="trend.length" class="panel">
        <div class="panel-head"><span class="panel-title">全期趋势</span><span class="panel-tag">累计 {{ data.stats.totalBalance }}</span></div>
        <div class="trend-wrap">
          <svg :viewBox="`0 0 ${Math.max(trend.length * 16, 100)} 84`" preserveAspectRatio="none" class="trend-svg">
            <line x1="0" y1="42" :x2="Math.max(trend.length * 16, 100)" y2="42" stroke="#ebedf0" stroke-width="1" />
            <template v-for="(t, i) in trend" :key="t.date">
              <rect v-if="t.delta > 0" :x="i * 16 + 3" :y="42 - barH(t.delta)" width="10" :height="barH(t.delta)" rx="2" fill="#07c160" />
              <rect v-else-if="t.delta < 0" :x="i * 16 + 3" y="42" width="10" :height="barH(t.delta)" rx="2" fill="#ee0a24" />
            </template>
          </svg>
          <div class="trend-labels">
            <span v-for="t in trend.slice(-6)" :key="t.date">{{ t.date.slice(5) }}</span>
          </div>
        </div>
      </div>

      <!-- 模板榜 -->
      <div v-if="tplRank.length" class="panel">
        <div class="panel-head"><span class="panel-title">模板榜</span><span class="panel-tag">跟随筛选</span></div>
        <div v-for="t in tplRank" :key="t.name" class="bar-row">
          <span class="bar-name">{{ t.name }}</span>
          <div class="bar-track">
            <div class="bar-fill plus" :style="{ width: `${(t.earned / TPL_MAX) * 100}%` }" />
            <div class="bar-fill minus" :style="{ width: `${(t.spent / TPL_MAX) * 100}%` }" />
          </div>
          <span class="bar-val">+{{ t.earned }}/-{{ t.spent }}</span>
        </div>
      </div>

      <!-- 时段榜 -->
      <div v-if="slotRank.length" class="panel">
        <div class="panel-head"><span class="panel-title">时段榜</span><span class="panel-tag">跟随筛选</span></div>
        <div v-for="s in slotRank" :key="s.name" class="bar-row">
          <span class="bar-name">{{ s.name }}</span>
          <div class="bar-track">
            <div class="bar-fill" :class="{ minus: s.points < 0 }" :style="{ width: `${(Math.abs(s.points) / SLOT_MAX) * 100}%` }" />
          </div>
          <span class="bar-val" :class="{ minus: s.points < 0 }">{{ s.points }} · {{ s.count }} 次</span>
        </div>
      </div>

      <!-- 排行 -->
      <div class="rank-head">
        <span class="rank-title">成员排行</span>
        <div class="sort-chips">
          <span class="chip" :class="{ on: sortBy === 'balance' }" @click="switchSort('balance')">按余额</span>
          <span class="chip" :class="{ on: sortBy === 'rangeNet' }" @click="switchSort('rangeNet')">按净分</span>
        </div>
      </div>
      <van-list v-model:loading="rankLoading" :finished="rankFinished" finished-text="没有更多了" @update:loading="(v: boolean) => v && loadRank()">
        <div v-for="(m, i) in rank" :key="m.id" class="m-card rank-row" @click="openLogs(m)">
          <span class="rank-no" :class="{ top: i < 3 }">{{ i + 1 }}</span>
          <div class="rank-info">
            <div class="rank-name">{{ m.name }}</div>
            <div v-if="m.description" class="rank-desc">{{ m.description }}</div>
          </div>
          <div class="rank-points">
            <span class="balance">{{ m.balance }}</span>
            <span v-if="sortBy === 'rangeNet'" class="net">净 {{ m.rangeNet > 0 ? "+" : "" }}{{ m.rangeNet }}</span>
          </div>
        </div>
        <van-empty v-if="rankFinished && !rank.length" description="暂无成员数据" :image-size="70" />
      </van-list>
    </template>

    <van-empty v-else description="组织不存在或未开启公示" />

    <!-- 日期范围日历 -->
    <van-calendar :show="showCal" type="range" :min-date="calMin" :max-date="calMax" allow-same-day title="选择统计范围" color="#1989fa" @confirm="onCalConfirm" @update:show="(v: boolean) => (showCal = v)" />

    <!-- 成员流水 -->
    <van-popup :show="showLogs" position="bottom" round :style="{ height: '70vh' }" @update:show="(v: boolean) => !v && (showLogs = false)">
      <div class="popup-title">{{ logsMember?.name }} 的积分流水（余额 {{ logsMember?.balance }}）</div>
      <van-list v-model:loading="logsLoading" :finished="logsFinished" finished-text="没有更多了" @update:loading="(v: boolean) => v && loadLogs()">
        <div v-for="(l, i) in logs" :key="i" class="log-row">
          <span class="log-point" :class="{ minus: l.point < 0 }">{{ l.point > 0 ? "+" : "" }}{{ l.point }}</span>
          <span class="log-note">{{ l.note || l.templateName || "积分变动" }}<template v-if="l.slotName"> · {{ l.slotName }}</template></span>
          <span class="log-time">{{ new Date(l.createdAt).toLocaleDateString() }}</span>
        </div>
        <van-empty v-if="logsFinished && !logs.length" description="暂无流水" :image-size="50" />
      </van-list>
    </van-popup>
  </div>
</template>

<style scoped>
.public-page { min-height: 100vh; background: #f7f8fa; padding-bottom: 30px; }
.pub-head { background: linear-gradient(135deg, #1989fa, #4a9bff); color: #fff; padding: 26px 20px 22px; }
.pub-org { font-size: 22px; font-weight: 700; }
.pub-desc { font-size: 13px; opacity: 0.85; margin-top: 6px; }
.pub-tag { font-size: 11px; opacity: 0.75; margin-top: 10px; }
.stat-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; padding: 12px; margin-top: -14px; }
.stat-cell { background: #fff; border-radius: 10px; padding: 12px 4px; text-align: center; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.04); }
.stat-cell b { display: block; font-size: 16px; color: #323233; }
.stat-cell span { font-size: 11px; color: #969799; }
.month-row { text-align: center; font-size: 12px; color: #969799; padding-bottom: 6px; }
.range-bar { display: flex; align-items: center; justify-content: space-between; padding: 6px 14px; }
.range-label { font-size: 12px; color: #646566; }
.range-actions { display: flex; gap: 6px; }
.range-sum { font-size: 11px; color: #1989fa; background: #e8f3ff; margin: 0 12px 6px; padding: 6px 10px; border-radius: 8px; }
.panel { background: #fff; border-radius: 12px; margin: 10px 12px; padding: 12px; }
.panel-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
.panel-title { font-size: 14px; font-weight: 600; color: #323233; }
.panel-tag { font-size: 11px; color: #969799; background: #f7f8fa; padding: 2px 8px; border-radius: 10px; }
.trend-wrap { overflow-x: auto; }
.trend-svg { width: 100%; height: 84px; display: block; }
.trend-labels { display: flex; justify-content: space-between; font-size: 10px; color: #c8c9cc; padding: 4px 2px 0; }
.bar-row { display: flex; align-items: center; gap: 8px; padding: 6px 0; }
.bar-name { width: 72px; font-size: 12px; color: #323233; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bar-track { flex: 1; display: flex; flex-direction: column; gap: 3px; }
.bar-fill { height: 8px; background: linear-gradient(90deg, #1989fa, #4a9bff); border-radius: 4px; min-width: 2px; }
.bar-fill.minus { background: linear-gradient(90deg, #ee0a24, #ff6b6b); }
.bar-val { width: 88px; text-align: right; font-size: 11px; color: #1989fa; }
.bar-val.minus { color: #ee0a24; }
.rank-head { display: flex; align-items: center; justify-content: space-between; padding: 8px 16px; }
.rank-title { font-size: 14px; font-weight: 600; color: #323233; }
.sort-chips { display: flex; gap: 6px; }
.chip { padding: 4px 10px; border-radius: 12px; background: #fff; border: 1px solid #ebedf0; font-size: 12px; color: #323233; }
.chip.on { border-color: #1989fa; color: #1989fa; background: #e8f3ff; }
.rank-row { display: flex; align-items: center; gap: 12px; }
.rank-row:active { background: #f2f3f5; }
.rank-no { width: 26px; text-align: center; font-size: 14px; font-weight: 700; color: #969799; }
.rank-no.top { color: #ee9c01; }
.rank-info { flex: 1; min-width: 0; }
.rank-name { font-size: 15px; color: #323233; font-weight: 500; }
.rank-desc { font-size: 12px; color: #969799; }
.rank-points { text-align: right; }
.balance { font-size: 17px; font-weight: 700; color: #1989fa; }
.net { display: block; font-size: 11px; color: #969799; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; font-size: 14px; }
.log-row { display: flex; align-items: center; gap: 10px; padding: 12px 16px; border-bottom: 1px solid #f7f8fa; background: #fff; }
.log-point { font-weight: 700; font-size: 15px; color: #07c160; min-width: 44px; }
.log-point.minus { color: #ee0a24; }
.log-note { flex: 1; font-size: 13px; color: #323233; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.log-time { font-size: 11px; color: #c8c9cc; }
</style>
