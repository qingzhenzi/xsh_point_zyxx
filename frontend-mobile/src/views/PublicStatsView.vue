<script setup lang="ts">
/**
 * 组织公示页（免登录，最小披露版）
 *
 * 目标：访客 30 秒看懂“组织、在册多少人、本期多少分、前 50 名、最近记录”。
 * 边界：
 *  - 只展示在册成员；归档成员不参与排行/汇总/流水（与后端口径一致）
 *  - 不展示备注原文、余额快照、归档原因、事件留痕、模板/时段名、成员下钻、导出、分析榜
 *  - 保留 altcha/访问密码、防刷、下拉刷新
 *  - 时间只保留“本月 / 上月 / 全部”一档口径
 */
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { orgApi, type PublicOrgStatsData, type PublicMemberRankItem, type PublicPointLogItem } from "@/api";
import { ApiError } from "@/api/http";
import AltchaWidget from "@/components/AltchaWidget.vue";
import { usePublicAccess } from "@/composables/publicAccess";
import SyncBadge from "@app/components/SyncBadge.vue";

type Period = "month" | "last" | "all";

const route = useRoute();
const router = useRouter();
const orgId = route.params.orgId as string;

const data = ref<PublicOrgStatsData | null>(null);
const rank = ref<PublicMemberRankItem[]>([]);
const logs = ref<PublicPointLogItem[]>([]);
const loading = ref(true);
const refreshing = ref(false);
const error = ref("");
const period = ref<Period>("month");

function ymd(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function periodRange(p: Period): { start: string; end: string; label: string } {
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

/** 防刷人机验证门（+ 可选访问密码） */
const { needVerify, verifying, ensure, needCode, accessHint, onAltchaVerified } = usePublicAccess(orgId);
const gateRef = ref<InstanceType<typeof AltchaWidget>>();
const gateFailed = ref(false);
const gateCode = ref("");
const gateChallengeUrl = `/api/altcha/challenge?org=${encodeURIComponent(orgId)}`;

function loadAll(silent = false) {
  if (!silent) loading.value = true;
  error.value = "";
  const my = ++loadSeq;
  const r = periodInfo.value;
  const range = r.start ? { startDate: r.start, endDate: r.end } : {};
  Promise.all([
    orgApi.publicStats(orgId, range),
    // 公示只展示在册成员前 50：后端 members 已按 active=true 过滤
    orgApi.publicMemberRank(orgId, { page: 1, pageSize: 50, sort: "rangeNet", order: "desc", ...range }),
    // 只取最近 20 条；后端 logs 同样已按在册成员过滤
    orgApi.publicLogs(orgId, { page: 1, pageSize: 20, ...range }),
  ])
    .then(([s, rk, lg]) => {
      if (my !== loadSeq) return;
      data.value = s;
      rank.value = rk.list ?? [];
      logs.value = lg.list ?? [];
    })
    .catch((e: unknown) => {
      if (my !== loadSeq) return;
      // 401 由 http 拦截器广播进入验证门；这里不显示误导性错误
      if (!(e instanceof ApiError && e.status === 401)) {
        error.value = e instanceof ApiError ? e.message : "公示数据加载失败，请稍后重试";
      }
    })
    .finally(() => {
      if (my === loadSeq) {
        loading.value = false;
        refreshing.value = false;
      }
    });
}
let loadSeq = 0;

async function onGateVerified(payload: string) {
  gateFailed.value = false;
  const ok = await onAltchaVerified(payload, gateCode.value.trim() || undefined);
  if (ok) loadAll();
  else {
    gateFailed.value = true;
    gateRef.value?.reset();
  }
}

function setPeriod(p: Period) {
  if (period.value === p) return;
  period.value = p;
  router.replace({ query: { period: p } }).catch(() => {});
  if (ensure()) loadAll();
}

function onRefresh() {
  if (needVerify.value) {
    refreshing.value = false;
    return;
  }
  loadAll(true);
}

function applyQuery() {
  const q = route.query.period;
  if (q === "month" || q === "last" || q === "all") period.value = q;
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
      <div v-for="n in 4" :key="n" class="sk-row">
        <div class="sk-block round" style="width: 40px; height: 40px; flex-shrink: 0" />
        <div style="flex: 1">
          <div class="sk-block" style="height: 14px; width: 55%; margin-bottom: 8px" />
          <div class="sk-block" style="height: 12px; width: 85%" />
        </div>
      </div>
    </div>

    <!-- 防刷人机验证门（+ 可选访问密码） -->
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

    <van-pull-refresh v-else-if="data" v-model="refreshing" success-text="已刷新" @refresh="onRefresh">
      <div class="content">
        <header class="pub-head">
          <div class="pub-org">{{ data.org.name }}</div>
          <div v-if="data.org.description" class="pub-desc">{{ data.org.description }}</div>
          <div class="pub-tag">公开统计 · 在册 {{ data.stats.memberActive }} 人 · 仅计有效流水</div>
        </header>

        <!-- 只保留三种口径：本月 / 上月 / 全部 -->
        <div class="period-bar">
          <div class="period-chips">
            <button :class="{ on: period === 'month' }" @click="setPeriod('month')">本月</button>
            <button :class="{ on: period === 'last' }" @click="setPeriod('last')">上月</button>
            <button :class="{ on: period === 'all' }" @click="setPeriod('all')">全部</button>
          </div>
          <div class="period-note">{{ periodInfo.label }} · {{ rangeText }}</div>
        </div>

        <div class="summary">
          <div class="sum-cell">
            <b>{{ data.stats.memberActive }}</b>
            <span>在册成员</span>
          </div>
          <div class="sum-cell">
            <b>{{ data.stats.totalBalance }}</b>
            <span>余额合计</span>
          </div>
          <div class="sum-cell">
            <b :class="{ minus: data.range.net < 0 }">{{ data.range.net > 0 ? "+" : "" }}{{ data.range.net }}</b>
            <span>{{ periodInfo.label }}净分</span>
          </div>
          <div class="sum-cell">
            <b>{{ data.range.logCount }}</b>
            <span>{{ periodInfo.label }}记录</span>
          </div>
        </div>
        <div class="sum-sub">
          {{ periodInfo.label }}：+{{ data.range.earned }} / {{ data.range.spent }} · {{ data.range.memberCount }} 人参与
        </div>
        <div class="sum-note">余额为累计口径；排行分值为{{ periodInfo.label }}净分</div>

        <section class="panel">
          <div class="panel-head">
            <span class="panel-title">{{ period === "all" ? "累计积分排行" : "本期积分排行" }}</span>
            <span class="panel-tag">前 50 名 · 在册成员</span>
          </div>
          <div v-if="rank.length" class="rank-list">
            <div v-for="(m, i) in rank" :key="m.id" class="rank-row">
              <span class="rank-no" :class="{ top: i < 3 }">{{ m.rank ?? i + 1 }}</span>
              <span class="rank-name">
                <b>{{ m.name }}</b>
                <small>余额 {{ m.balance }}</small>
              </span>
              <span class="rank-point" :class="{ minus: m.rangeNet < 0 }">{{ m.rangeNet > 0 ? "+" : "" }}{{ m.rangeNet }}</span>
            </div>
          </div>
          <van-empty v-else description="当前范围暂无排行数据" :image-size="60" />
        </section>

        <section class="panel">
          <div class="panel-head">
            <span class="panel-title">最近积分记录</span>
            <span class="panel-tag">最近 20 条 · 按入账时间</span>
          </div>
          <div v-if="logs.length" class="log-list">
            <div v-for="(l, i) in logs" :key="`${l.createdAt}-${i}`" class="log-row">
              <span class="log-point" :class="{ minus: l.point < 0 }">{{ l.point > 0 ? "+" : "" }}{{ l.point }}</span>
              <span class="log-name">{{ l.memberName }}</span>
              <span class="log-time">{{ new Date(l.createdAt).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) }}</span>
            </div>
          </div>
          <van-empty v-else description="当前范围暂无积分记录" :image-size="60" />
        </section>

        <footer class="pub-foot">
          <p>仅统计在册成员；归档成员不参与公示排行、汇总与流水。</p>
          <p>数据由组织管理者公开，如有疑问请联系组织管理员。</p>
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
.pub-head { background: linear-gradient(135deg, #1989fa, #4a9bff); color: #fff; padding: 22px 18px 18px; }
.pub-org { font-size: 21px; font-weight: 700; line-height: 1.3; }
.pub-desc { font-size: 13px; opacity: 0.86; margin-top: 6px; line-height: 1.5; }
.pub-tag { font-size: 11px; opacity: 0.75; margin-top: 10px; }
.period-bar { background: #fff; padding: 8px 14px 6px; border-bottom: 1px solid #f2f3f5; }
.period-chips { display: flex; gap: 8px; }
.period-chips button { border: 1px solid #ebedf0; background: #fff; color: #323233; border-radius: 16px; padding: 5px 16px; font-size: 13px; }
.period-chips button.on { color: #1989fa; border-color: #1989fa; background: #e8f3ff; font-weight: 600; }
.period-note { margin-top: 6px; font-size: 11px; color: #969799; }
.summary { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; padding: 12px 10px 4px; }
.sum-cell { background: #fff; border-radius: 10px; padding: 10px 2px; text-align: center; min-width: 0; }
.sum-cell b { display: block; font-size: 16px; color: #323233; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sum-cell b.minus { color: #ee0a24; }
.sum-cell span { display: block; margin-top: 2px; font-size: 10px; color: #969799; white-space: nowrap; }
.sum-sub { text-align: center; font-size: 11px; color: #969799; padding: 2px 10px 6px; }
.panel { background: #fff; border-radius: 12px; margin: 8px 10px 0; overflow: hidden; }
.panel-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 13px 14px 7px; }
.panel-title { font-size: 15px; font-weight: 600; color: #323233; }
.panel-tag { font-size: 10px; color: #969799; white-space: nowrap; }
.rank-list, .log-list { padding: 0 10px 6px; }
.rank-row { display: flex; align-items: center; gap: 10px; padding: 9px 4px; border-bottom: 1px solid #f5f6f7; }
.rank-row:last-child, .log-row:last-child { border-bottom: 0; }
.rank-no { width: 24px; flex: none; text-align: center; font-size: 13px; font-weight: 700; color: #969799; }
.rank-no.top { color: #ee9c01; }
.rank-name { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.rank-name b { font-size: 14px; font-weight: 500; color: #323233; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rank-name small { font-size: 10px; font-weight: 400; color: #969799; }
.sum-note { text-align: center; font-size: 10px; color: #c8c9cc; padding: 0 10px 4px; }
.rank-point { flex: none; font-size: 16px; font-weight: 700; color: #1989fa; }
.rank-point.minus { color: #ee0a24; }
.log-row { display: flex; align-items: center; gap: 10px; padding: 9px 4px; border-bottom: 1px solid #f5f6f7; }
.log-point { width: 38px; flex: none; font-size: 14px; font-weight: 600; color: #07c160; }
.log-point.minus { color: #ee0a24; }
.log-name { flex: 1; min-width: 0; font-size: 13px; color: #323233; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.log-time { flex: none; font-size: 11px; color: #969799; }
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
