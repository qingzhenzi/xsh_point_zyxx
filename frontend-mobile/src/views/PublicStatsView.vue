<script setup lang="ts">
/** 组织公示页（免登录）：概览统计 + 成员积分榜 + 成员流水查看（对齐桌面 PublicOrgView） */
import { onMounted, ref } from "vue";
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

async function load() {
  try {
    data.value = await orgApi.publicStats(orgId);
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
    const d = await orgApi.publicMemberRank(orgId, { page: rankPage.value, pageSize: 20, sort: sortBy.value });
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
