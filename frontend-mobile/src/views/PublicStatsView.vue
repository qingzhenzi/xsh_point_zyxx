<script setup lang="ts">
/**
 * 组织公示页（免登录）：只负责验证门、期间/排序状态、数据加载与组件编排。
 * 展示细节拆到 components/public/*；后端所有口径均为“在册成员”，归档不参与。
 */
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { showToast } from "vant";
import { orgApi, type Alert, type PublicOrgStatsData, type PublicMemberRankItem, type PublicPointLogItem } from "@/api";
import { ApiError } from "@/api/http";
import AltchaWidget from "@/components/AltchaWidget.vue";
import SyncBadge from "@app/components/SyncBadge.vue";
import { usePublicAccess } from "@/composables/publicAccess";
import type { PublicPeriod } from "@app/components/public/types";
import PeriodBar from "@app/components/public/PeriodBar.vue";
import StatsSummary from "@app/components/public/StatsSummary.vue";
import RankBoard from "@app/components/public/RankBoard.vue";
import RecentLogs from "@app/components/public/RecentLogs.vue";
import TrendPanel from "@app/components/public/TrendPanel.vue";
import DistributionPanel from "@app/components/public/DistributionPanel.vue";
import PublicNotices from "@app/components/public/PublicNotices.vue";

type RankSort = "rangeNet" | "balance";

const route = useRoute();
const router = useRouter();
const orgId = route.params.orgId as string;

const stats = ref<PublicOrgStatsData | null>(null);
const rank = ref<PublicMemberRankItem[]>([]);
const logs = ref<PublicPointLogItem[]>([]);
const notices = ref<Alert[]>([]);
const loading = ref(true);
const refreshing = ref(false);
const rankLoading = ref(false);
const error = ref("");
const period = ref<PublicPeriod>("month");
const rankSort = ref<RankSort>("rangeNet");

function ymd(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function periodRange(p: PublicPeriod): { start: string; end: string; label: string } {
  const now = new Date();
  if (p === "all") return { start: "", end: "", label: "全部" };
  if (p === "last") {
    const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const end = new Date(now.getFullYear(), now.getMonth(), 0);
    return { start: ymd(start), end: ymd(end), label: "上月" };
  }
  return { start: ymd(new Date(now.getFullYear(), now.getMonth(), 1)), end: ymd(now), label: "本月" };
}
const periodInfo = computed(() => periodRange(period.value));
const rangeText = computed(() => {
  const r = periodInfo.value;
  if (!r.start) return "全部时间";
  return r.start === r.end ? r.start : `${r.start} ~ ${r.end}`;
});
function rangeParams() {
  const r = periodInfo.value;
  return r.start ? { startDate: r.start, endDate: r.end } : {};
}

/* ---------- 防刷人机验证门 ---------- */
const { needVerify, verifying, ensure, needCode, accessHint, onAltchaVerified } = usePublicAccess(orgId);
const gateRef = ref<InstanceType<typeof AltchaWidget>>();
const gateFailed = ref(false);
const gateCode = ref("");
const gateChallengeUrl = `/api/altcha/challenge?org=${encodeURIComponent(orgId)}`;

let loadSeq = 0;
let rankSeq = 0;

function loadNotices() {
  orgApi
    .publicAlerts(orgId)
    .then((d) => {
      notices.value = d.list ?? [];
    })
    .catch(() => {
      /* 公告失败不影响公示主体 */
    });
}

function loadAll(silent = false) {
  if (!silent) loading.value = true;
  error.value = "";
  const my = ++loadSeq;
  const range = rangeParams();
  Promise.all([
    orgApi.publicStats(orgId, range),
    orgApi.publicMemberRank(orgId, { page: 1, pageSize: 50, sort: rankSort.value, order: "desc", ...range }),
    orgApi.publicLogs(orgId, { page: 1, pageSize: 30, ...range }),
  ])
    .then(([s, r, l]) => {
      if (my !== loadSeq) return;
      stats.value = s;
      rank.value = r.list ?? [];
      logs.value = l.list ?? [];
      loadNotices();
    })
    .catch((e: unknown) => {
      if (my !== loadSeq) return;
      if (e instanceof ApiError && e.status === 401) return; // 交给验证门
      const msg = e instanceof ApiError ? e.message : "公示数据加载失败，请稍后重试";
      if (stats.value) showToast(msg);
      else error.value = msg;
    })
    .finally(() => {
      if (my === loadSeq) {
        loading.value = false;
        refreshing.value = false;
      }
    });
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

function syncQuery() {
  const query: Record<string, string> = { period: period.value };
  if (rankSort.value === "balance") query.sort = "balance";
  router.replace({ query }).catch(() => {});
}

function setPeriod(p: PublicPeriod) {
  if (period.value === p) return;
  period.value = p;
  syncQuery();
  if (ensure()) loadAll();
}

function loadRank() {
  const my = ++rankSeq;
  rankLoading.value = true;
  orgApi
    .publicMemberRank(orgId, { page: 1, pageSize: 50, sort: rankSort.value, order: "desc", ...rangeParams() })
    .then((d) => {
      if (my !== rankSeq) return;
      rank.value = d.list ?? [];
    })
    .catch((e: unknown) => {
      if (my !== rankSeq) return;
      if (!(e instanceof ApiError && e.status === 401)) showToast("排行加载失败，请稍后重试");
    })
    .finally(() => {
      if (my === rankSeq) rankLoading.value = false;
    });
}

function setSort(s: RankSort) {
  if (rankSort.value === s) return;
  rankSort.value = s;
  syncQuery();
  loadRank();
}

function onRefresh() {
  if (needVerify.value) {
    refreshing.value = false;
    return;
  }
  loadAll(true);
}

function applyQuery() {
  const q = route.query;
  if (q.period === "month" || q.period === "last" || q.period === "all") period.value = q.period;
  if (q.sort === "balance") rankSort.value = "balance";
}

onMounted(() => {
  applyQuery();
  if (ensure()) loadAll();
  else loading.value = false;
});
</script>

<template>
  <SyncBadge placement="top" />
  <div class="public-page">
    <div v-if="loading" class="sk-skeleton" aria-hidden="true">
      <div v-for="n in 5" :key="n" class="sk-row">
        <div class="sk-block round" style="width: 40px; height: 40px; flex-shrink: 0" />
        <div style="flex: 1">
          <div class="sk-block" style="height: 14px; width: 55%; margin-bottom: 8px" />
          <div class="sk-block" style="height: 12px; width: 85%" />
        </div>
      </div>
    </div>

    <div v-else-if="needVerify" class="gate">
      <div class="gate-icon">🛡️</div>
      <div class="gate-title">访问验证</div>
      <div class="gate-desc">{{ accessHint || "本公示页已开启防刷验证，完成下方校验后即可查看内容" }}</div>
      <div v-if="needCode" class="gate-code">
        <van-field v-model="gateCode" type="password" label="访问密码" placeholder="请输入访问密码" clearable />
        <div class="gate-code-tip">输入密码后，完成下方校验即可进入</div>
      </div>
      <AltchaWidget ref="gateRef" :challenge-url="gateChallengeUrl" @verified="onGateVerified" />
      <div v-if="verifying" class="gate-tip">校验中…</div>
      <div v-else-if="gateFailed" class="gate-tip gate-err">{{ needCode && gateCode ? "密码或验证未通过，请重试" : "验证未通过，请重试" }}</div>
    </div>

    <van-pull-refresh v-else-if="stats" v-model="refreshing" success-text="已刷新" @refresh="onRefresh">
      <div class="content">
        <header class="pub-head">
          <div class="pub-org">{{ stats.org.name }}</div>
          <div v-if="stats.org.description" class="pub-desc">{{ stats.org.description }}</div>
          <div class="pub-tag">
            公开统计 · 在册 {{ stats.stats.memberActive }} 人 · 仅计有效流水
          </div>
        </header>

        <PeriodBar
          :period="period"
          :label="periodInfo.label"
          :range-text="rangeText"
          @update:period="setPeriod"
        />
        <StatsSummary :stats="stats.stats" :range="stats.range" :period-label="periodInfo.label" />
        <RankBoard
          :rank="rank"
          :sort="rankSort"
          :period-label="periodInfo.label"
          :loading="rankLoading"
          @update:sort="setSort"
        />
        <RecentLogs :logs="logs" :period-label="periodInfo.label" />
        <TrendPanel :trend="stats.trend" :total-balance="stats.stats.totalBalance" />
        <DistributionPanel
          :templates="stats.templateRank"
          :slots="stats.slotRank"
          :period-label="periodInfo.label"
        />
        <PublicNotices :alerts="notices" />

        <footer class="pub-foot">
          <p>仅统计在册成员；归档成员不参与公示排行、汇总与流水。</p>
          <p>余额为累计口径；排行/净分/发放/扣除为{{ periodInfo.label }}口径。</p>
          <p>备注、余额快照、归档原因、事件留痕不公开；数据由组织管理者公示。</p>
        </footer>
      </div>
    </van-pull-refresh>

    <div v-else class="empty-page">
      <van-empty image="error" :description="error || '组织不存在或未开启公示'" :image-size="70" />
      <van-button v-if="error" size="small" round plain type="primary" @click="loadAll()">重新加载</van-button>
    </div>
  </div>
</template>

<style scoped>
.public-page { min-height: 100vh; min-height: 100dvh; background: #f7f8fa; padding-bottom: calc(24px + env(safe-area-inset-bottom)); }
.content { padding-bottom: 8px; }
.pub-head { background: linear-gradient(135deg, #1989fa, #4a9bff); color: #fff; padding: 22px 18px 18px; }
.pub-org { font-size: 21px; font-weight: 700; line-height: 1.3; }
.pub-desc { font-size: 13px; opacity: 0.86; margin-top: 6px; line-height: 1.5; }
.pub-tag { font-size: 11px; opacity: 0.75; margin-top: 10px; }
.pub-foot { padding: 14px 18px 6px; color: #969799; font-size: 11px; line-height: 1.7; }
.pub-foot p { margin: 0 0 4px; }
.empty-page { min-height: 60vh; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; }
/* 验证门 */
.gate { min-height: 60vh; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 32px 24px; text-align: center; }
.gate-code { width: 100%; max-width: 320px; margin-bottom: 14px; border: 1px solid #ebedf0; border-radius: 8px; overflow: hidden; }
.gate-code-tip { font-size: 12px; color: #969799; padding: 6px 12px; background: #f7f8fa; }
.gate-icon { font-size: 44px; margin-bottom: 10px; }
.gate-title { font-size: 18px; font-weight: 700; color: #323233; margin-bottom: 8px; }
.gate-desc { font-size: 13px; color: #969799; line-height: 1.6; max-width: 300px; margin-bottom: 20px; }
.gate-tip { margin-top: 12px; font-size: 13px; color: #969799; }
.gate-tip.gate-err { color: #ee0a24; }
/* 骨架 */
.sk-skeleton { padding: 18px 14px; background: #fff; min-height: 70vh; }
.sk-row { display: flex; gap: 12px; align-items: center; margin-bottom: 20px; }
.sk-block { background: #f2f3f5; border-radius: 4px; animation: sk 1.2s ease-in-out infinite; }
.sk-block.round { border-radius: 50%; }
@keyframes sk { 0%, 100% { opacity: 1; } 50% { opacity: 0.5; } }
</style>
