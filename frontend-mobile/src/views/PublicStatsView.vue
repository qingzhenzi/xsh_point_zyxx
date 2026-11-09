<script setup lang="ts">
/** 组织公示页（免登录）：概览统计 + 快捷时间范围（全部/今天/昨天/近7天/上周/上个月/自定义）+ 模板/时段榜 + 成员积分榜（跟随所选时期）+ 成员流水查看 */
import { computed, onMounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { showToast } from "vant";
import { orgApi, type Alert, type PublicOrgStatsData, type PublicMemberRankItem, type PublicCategories, type PublicPointLogItem } from "@/api";
import { fmtDate } from "@app/utils/datetime";
import { ApiError } from "@/api/http";
import AltchaWidget from "@/components/AltchaWidget.vue";
import { usePublicAccess } from "@/composables/publicAccess";
import AlertPopup from "@app/components/AlertPopup.vue";
import SyncBadge from "@app/components/SyncBadge.vue";
import { hydrateList, hydrateObj, saveList, writeCache } from "@app/utils/dataCache";
import { getPubReads, addPubRead } from "@/utils/alertReads";
import RangeChips from "@app/components/RangeChips.vue";
import DayGroups from "@app/components/DayGroups.vue";
import { logDayKey } from "@app/utils/day";

const route = useRoute();
const orgId = route.params.orgId as string;

const data = ref<PublicOrgStatsData | null>(null);
const rank = ref<PublicMemberRankItem[]>([]);
const rankPage = ref(1);
const rankLoading = ref(false);
const rankFinished = ref(false);
const sortBy = ref<"rangeNet" | "balance">("balance");
const rankOrder = ref<"desc" | "asc">("desc");
const loading = ref(true);

/* ---------- 缓存兕底（公示页游客同样享受）：默认视图结果入缓存，进页先渲染再后台覆盖，真实性由顶部角标提示 ---------- */
let hadStats = false;
let hadRank = false;
let hadCats = false;
let hadAlerts = false;
let hadRec = false;
let resumeRank = 0; // 排行懒加载进度重放目标页
let resumeRec = 0; // 记录懒加载进度重放目标页
/** 排行默认视图（无时间范围/搜索/筛选，默认排序）：仅此结果入缓存 */
function isDefaultRank() {
  const f = filter.value;
  return (
    !hasRange.value &&
    sortBy.value === "balance" &&
    rankOrder.value === "desc" &&
    !q.value.trim() &&
    !f.groupId &&
    !f.workId &&
    !f.template &&
    !f.slot
  );
}
function hydratePublic() {
  hadStats = hydrateObj<PublicOrgStatsData>(`pub:stats:${orgId}`, (d) => {
    if (!data.value) data.value = d;
  });
  hadCats = hydrateObj<PublicCategories>(`pub:cats:${orgId}`, (d) => {
    if (!cats.value) cats.value = d;
  });
  hadAlerts = hydrateObj<Alert[]>(`pub:alerts:${orgId}`, (d) => {
    if (!alerts.value.length) alerts.value = d ?? [];
  });
  if (isDefaultRank()) {
    hadRank = hydrateList(`pub:rank:${orgId}`, { list: rank, finished: rankFinished, page: rankPage });
    if (hadRank) resumeRank = rankPage.value; // 缓存真实进度页码（hydrateList 已恢复）
  }
  if (!hasRange.value) {
    hadRec = hydrateList(`pub:rec:${orgId}`, { list: recLogs, finished: recFinished, page: recPage });
    if (hadRec) {
      resumeRec = recPage.value;
      recActive.value = soloDayActive(recLogs.value);
    }
  }
  // 有任一缓存：关骨架屏直接展示，后台拉新覆盖
  if (hadStats || hadRank || hadCats || hadAlerts || hadRec) loading.value = false;
}

/* ---------- 防刷人机验证门：无有效令牌时先完成 altcha，再拉数据；组织开启密码时额外输入访问密码 ---------- */
const { needVerify, verifying, ensure, needCode, accessHint, onAltchaVerified } = usePublicAccess(orgId);
const gateRef = ref<InstanceType<typeof AltchaWidget>>();
const gateFailed = ref(false);
const gateCode = ref("");
const gateChallengeUrl = `/api/altcha/challenge?org=${encodeURIComponent(orgId)}`;
async function onGateVerified(payload: string) {
  gateFailed.value = false;
  const ok = await onAltchaVerified(payload, gateCode.value.trim() || undefined);
  if (ok) {
    loadAll();
  } else {
    gateFailed.value = true;
    gateRef.value?.reset();
  }
}
function loadAll() {
  hydratePublic(); // 缓存先行：有缓存秒显，随后网络覆盖
  load();
  loadRank(true);
  loadCats();
  loadRec(true);
  loadAlerts();
  loadExportMeta();
  // 令牌验证通过后再拉一次未读弹窗公告（组件挂载时可能还未过验证门）
  apRef.value?.reload();
}

/* ---------- 组织公告（公示页公开可见；访客未登录，已读存客户端 localStorage） ---------- */
const alerts = ref<Alert[]>([]);
const pubReads = ref(new Set<string>());
const apRef = ref<InstanceType<typeof AlertPopup>>();
const unreadCount = computed(() => alerts.value.filter((a) => !pubReads.value.has(a.id)).length);
async function loadAlerts() {
  try {
    alerts.value = (await orgApi.publicAlerts(orgId)).list ?? [];
    writeCache(`pub:alerts:${orgId}`, alerts.value);
    hadAlerts = false;
    pubReads.value = getPubReads(orgId);
  } catch {
    /* 公告加载失败不影响公示主体；有缓存时保留展示 */
  }
}
function openAlert(a: Alert) {
  if (!pubReads.value.has(a.id)) {
    addPubRead(orgId, a.id);
    pubReads.value = getPubReads(orgId);
  }
  apRef.value?.show([a]);
}

/* ---------- 数据导出（服务器定期缓存的 XLSX 整表；不支持自选时间范围，减轻服务器压力） ---------- */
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
    navigator.vibrate?.(10);
    showToast("已开始下载");
    loadExportMeta();
  } catch (e) {
    // 401 由全局拦截器广播进入人机验证流程，这里不再提示
    if (!(e instanceof ApiError && e.status === 401)) {
      showToast(e instanceof ApiError ? e.message : "导出失败，请稍后再试");
    }
  } finally {
    exporting.value = false;
  }
}

/* ---------- 下拉刷新（静默重拉统计/排行/分类，不触发整页 loading） ---------- */
const refreshing = ref(false);
async function onRefresh() {
  if (needVerify.value) {
    refreshing.value = false;
    return;
  }
  try {
    await Promise.all([load(), loadRank(true), loadCats(), loadAlerts()]);
    navigator.vibrate?.(10);
  } finally {
    refreshing.value = false; // 收尾，避免一直显示“刷新中”
  }
}

/* ---------- 快捷时间范围（模板/时段榜与排行跟随；趋势始终全期累计） ---------- */
const startDate = ref("");
const endDate = ref("");
const hasRange = computed(() => !!(startDate.value || endDate.value));
const rangeParams = () => ({
  ...(startDate.value && { startDate: startDate.value }),
  ...(endDate.value && { endDate: endDate.value }),
});
/** 选定范围后：排行默认切到「按时期净分」（排行=所选时期）；清除范围时保持用户手选的排序 */
let rangeTimer: ReturnType<typeof setTimeout> | null = null;
function onRangeChange({ start, end }: { start: string; end: string }) {
  if ((start || end) && sortBy.value === "balance") sortBy.value = "rangeNet";
  // 防抖：快速连点快捷范围时合并为一次加载，避免刷接口与旧响应覆盖新数据
  if (rangeTimer) clearTimeout(rangeTimer);
  rangeTimer = setTimeout(() => {
    rangeTimer = null;
    load();
    loadRank(true);
    loadRec(true); // 积分记录跟随主页时间范围
  }, 300);
}

let loadSeq = 0;
async function load() {
  const mySeq = ++loadSeq; // 竞态守卫：仅采纳最新一次请求的响应
  try {
    const d = await orgApi.publicStats(orgId, rangeParams());
    if (mySeq !== loadSeq) return;
    data.value = d;
    if (!hasRange.value) writeCache(`pub:stats:${orgId}`, d); // 默认视图入缓存
    hadStats = false;
  } catch (e) {
    if (mySeq !== loadSeq) return;
    // 令牌失效（401）由验证门接管；有缓存时静默（角标已示警），不弹误导提示
    if (!hadStats && !(e instanceof ApiError && e.status === 401)) {
      showToast(e instanceof Error ? e.message : "加载失败（组织可能未开启公示）");
    }
  } finally {
    if (mySeq === loadSeq) loading.value = false;
  }
}

const rankErr = ref(false); // 首屏失败（错误空态 + 重试）
const rankListError = ref(false); // 加载更多失败（van-list error 行，点击重试）
let rankSeq = 0;
async function loadRank(reset = false) {
  if (reset) {
    rankPage.value = 1;
    rankFinished.value = false;
    rankErr.value = false;
    rankListError.value = false;
    rankSeq++;
  }
  const mySeq = rankSeq;
  rankLoading.value = true;
  try {
    const d = await orgApi.publicMemberRank(orgId, {
      page: rankPage.value,
      pageSize: 20,
      sort: sortBy.value,
      order: rankOrder.value,
      ...rangeParams(),
      ...(q.value.trim() && { q: q.value.trim() }),
      ...filter.value,
    });
    if (mySeq !== rankSeq) return; // 旧筛选/旧分页的迟到响应丢弃
    rank.value = reset ? d.list : [...rank.value, ...d.list];
    if (rank.value.length >= d.total || d.list.length < 20) rankFinished.value = true;
    else rankPage.value += 1;
    // 默认视图入缓存（含续页累计与真实进度页码）；筛选/搜索/排序结果不入
    if (isDefaultRank()) saveList(`pub:rank:${orgId}`, rank.value, rank.value.length, rankFinished.value, rankPage.value);
    // 进度重放：自动续拉到缓存原进度（全程 loading 态，van-list 不重复触发）
    if (resumeRank > 0) {
      if (!rankFinished.value && rankPage.value <= resumeRank && rankPage.value <= 20) {
        void loadRank();
        return;
      }
      resumeRank = 0;
    }
  } catch {
    if (mySeq !== rankSeq) return;
    // 失败不再伪装成「没有更多」：首屏失败给错误空态；有缓存时静默（角标已示警）
    if (!hadRank) {
      if (reset || !rank.value.length) rankErr.value = true;
      else rankListError.value = true;
    }
  } finally {
    if (mySeq === rankSeq) rankLoading.value = false;
  }
}

function retryRank() {
  rankErr.value = false;
  loadRank(true);
}

function switchSort(v: "rangeNet" | "balance") {
  if (sortBy.value === v) return;
  sortBy.value = v;
  loadRank(true);
}

function switchOrder(v: "desc" | "asc") {
  if (rankOrder.value === v) return;
  rankOrder.value = v;
  loadRank(true);
}

/* ---------- 高级查询：姓名搜索 + 分类筛选（分组/工作/模板/时段） ---------- */
const q = ref("");
let qTimer: ReturnType<typeof setTimeout> | null = null;
watch(q, () => {
  if (qTimer) clearTimeout(qTimer);
  qTimer = setTimeout(() => loadRank(true), 400);
});

const cats = ref<PublicCategories | null>(null);
const filter = ref({ groupId: "", workId: "", template: "", slot: "" });
const showFilter = ref(false);
const activeFilterCount = computed(() => Object.values(filter.value).filter(Boolean).length);
const activeFilterNames = computed(() => {
  const f = filter.value;
  const names: string[] = [];
  if (f.groupId) names.push(`组：${cats.value?.groups.find((g) => g.id === f.groupId)?.name ?? "?"}`);
  if (f.workId) names.push(`工作：${cats.value?.works.find((w) => w.id === f.workId)?.name ?? "?"}`);
  if (f.template) names.push(`模板：${f.template}`);
  if (f.slot) names.push(`时段：${f.slot}`);
  return names;
});
function clearFilterKey(k: keyof typeof filter.value) {
  filter.value = { ...filter.value, [k]: "" };
  loadRank(true);
}
function clearAllFilters() {
  filter.value = { groupId: "", workId: "", template: "", slot: "" };
  loadRank(true);
}
async function loadCats() {
  try {
    cats.value = await orgApi.publicCategories(orgId);
    writeCache(`pub:cats:${orgId}`, cats.value);
    hadCats = false;
  } catch {
    if (!hadCats) cats.value = null; // 未开启公示或无分类，隐藏筛选入口；有缓存时保留
  }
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

/* ---------- 成员流水弹层（高级查询：时间段 + 模板/时段筛选 + 排名） ---------- */
const showLogs = ref(false);
const logsMember = ref<{ id: string; name: string; balance: number } | null>(null);
const logsMeta = ref<{ rank: number; totalActive: number; rangeNet: number } | null>(null);
const logs = ref<{ point: number; active: boolean; createdAt: string; note: string | null; logDate?: string | null; balanceBefore?: number | null; balanceAfter?: number | null; archiveReason: string | null; templateName: string | null; slotName: string | null; slotTime: string | null; events?: { type: string; content: string | null; createdAt: string }[] }[]>([]);
const logsPage = ref(1);
const logsLoading = ref(false);
const logsFinished = ref(false);
const logsStart = ref("");
const logsEnd = ref("");
const logsTemplate = ref("");
const logsSlot = ref("");
const logsActive = ref<string[]>([]);

let logsFilterTimer: ReturnType<typeof setTimeout> | null = null;
/** 筛选/日期切换防抖：连点筛选 chips 或快速改日期时合并为一次加载 */
function debouncedResetLoadLogs() {
  if (logsFilterTimer) clearTimeout(logsFilterTimer);
  logsFilterTimer = setTimeout(() => {
    logsFilterTimer = null;
    loadLogs(true);
  }, 300);
}
function onLogsRange({ start, end }: { start: string; end: string }) {
  logsStart.value = start;
  logsEnd.value = end;
  debouncedResetLoadLogs();
}
function setLogsFilter(k: "template" | "slot", v: string) {
  if (k === "template") logsTemplate.value = v;
  else logsSlot.value = v;
  debouncedResetLoadLogs();
}

async function openLogs(m: PublicMemberRankItem) {
  logsMember.value = { id: m.id, name: m.name, balance: m.balance };
  logsMeta.value = null;
  logsStart.value = "";
  logsEnd.value = "";
  logsTemplate.value = "";
  logsSlot.value = "";
  logsActive.value = [];
  logs.value = [];
  showLogs.value = true;
  loadLogs(true);
}

const logsErr = ref(false); // 首屏失败（弹层内错误空态 + 重试）
const logsListError = ref(false); // 加载更多失败（van-list error 行，点击重试）
let logsSeq = 0;
async function loadLogs(reset = false) {
  if (!logsMember.value) return;
  if (reset) {
    logsPage.value = 1;
    logsFinished.value = false;
    logsErr.value = false;
    logsListError.value = false;
    logsSeq++;
  }
  const mySeq = logsSeq;
  logsLoading.value = true;
  try {
    const d = await orgApi.publicMemberLogs(orgId, logsMember.value.id, {
      page: logsPage.value,
      pageSize: 20,
      ...(logsStart.value && { startDate: logsStart.value }),
      ...(logsEnd.value && { endDate: logsEnd.value }),
      ...(logsTemplate.value && { template: logsTemplate.value }),
      ...(logsSlot.value && { slot: logsSlot.value }),
    });
    if (mySeq !== logsSeq) return; // 旧筛选/旧分页的迟到响应丢弃
    logsMeta.value = { rank: d.member.rank, totalActive: d.member.totalActive, rangeNet: d.member.rangeNet };
    logs.value = reset ? d.list : [...logs.value, ...d.list];
    if (logs.value.length >= d.total || d.list.length < 20) logsFinished.value = true;
    else logsPage.value += 1;
    if (reset) logsActive.value = soloDayActive(logs.value);
  } catch {
    if (mySeq !== logsSeq) return;
    // 失败不再伪装成「没有更多」
    if (reset || !logs.value.length) logsErr.value = true;
    else logsListError.value = true;
  } finally {
    if (mySeq === logsSeq) logsLoading.value = false;
  }
}

function retryLogs() {
  logsErr.value = false;
  loadLogs(true);
}

/* ---------- 单条流水详情弹层（完整备注/原因） ---------- */
const showLogDetail = ref(false);
const logDetail = ref<(typeof logs.value)[number] | null>(null);
function openLogDetail(l: (typeof logs.value)[number]) {
  logDetail.value = l;
  detailName.value = null; // 成员流水场景：详情弹层用 logsMember.name
  showLogDetail.value = true;
}

/* ---------- 积分记录（按天折叠；优先跟随主页所选时间范围） ---------- */
const recLogs = ref<PublicPointLogItem[]>([]);
const recPage = ref(1);
const recLoading = ref(false);
const recFinished = ref(false);
const REC_PAGE = 50;
const recActive = ref<string[]>([]);

/** 重置后：仅一天有记录时默认展开，多天默认收起（点击展开） */
function soloDayActive(list: { createdAt: string; logDate?: string | null }[]) {
  const days = [...new Set(list.map(logDayKey))].sort();
  return days.length ? [days[days.length - 1]] : [];
}

const recErr = ref(false); // 首屏失败（错误空态 + 重试）
const recListError = ref(false); // 加载更多失败（van-list error 行，点击重试）
let recSeq = 0;
async function loadRec(reset = false) {
  if (reset) {
    recPage.value = 1;
    recFinished.value = false;
    recErr.value = false;
    recListError.value = false;
    recSeq++;
  }
  const mySeq = recSeq;
  recLoading.value = true;
  try {
    const d = await orgApi.publicLogs(orgId, { page: recPage.value, pageSize: REC_PAGE, ...rangeParams() });
    if (mySeq !== recSeq) return; // 过期响应丢弃
    recLogs.value = reset ? d.list : [...recLogs.value, ...d.list];
    if (recLogs.value.length >= d.total || d.list.length < REC_PAGE) recFinished.value = true;
    else recPage.value += 1;
    // 无时间范围时入缓存（含续页累计与真实进度页码）
    if (!hasRange.value) saveList(`pub:rec:${orgId}`, recLogs.value, recLogs.value.length, recFinished.value, recPage.value);
    // 进度重放：自动续拉到缓存原进度
    if (resumeRec > 0) {
      if (!recFinished.value && recPage.value <= resumeRec && recPage.value <= 20) {
        void loadRec();
        return;
      }
      resumeRec = 0;
    }
    if (reset) recActive.value = soloDayActive(recLogs.value);
  } catch {
    if (mySeq !== recSeq) return;
    // 失败不再伪装成「没有更多」
    // 首屏失败给错误空态；有缓存时静默（角标已示警）
    if (!hadRec) {
      if (reset || !recLogs.value.length) recErr.value = true;
      else recListError.value = true;
    }
  } finally {
    if (mySeq === recSeq) recLoading.value = false;
  }
}

function retryRec() {
  recErr.value = false;
  loadRec(true);
}

function clearRecRange() {
  startDate.value = "";
  endDate.value = "";
  onRangeChange({ start: "", end: "" });
}

/** 记录行点击 → 复用单条详情弹层（成员名来自记录行） */
const detailName = ref<string | null>(null);
function openRecDetail(l: PublicPointLogItem) {
  logDetail.value = {
    point: l.point,
    active: true,
    createdAt: l.createdAt,
    note: l.note,
    logDate: l.logDate ?? null,
    balanceBefore: l.balanceBefore ?? null,
    balanceAfter: l.balanceAfter ?? null,
    archiveReason: null,
    templateName: l.templateName,
    slotName: l.slotName,
    slotTime: l.slotTime,
    events: l.events ?? [],
  };
  detailName.value = l.memberName;
  showLogDetail.value = true;
}

onMounted(() => {
  if (ensure()) loadAll();
  else loading.value = false; // 无令牌：先展示验证门
});
</script>

<template>
  <SyncBadge placement="top" />
  <van-pull-refresh v-model="refreshing" success-text="已刷新" @refresh="onRefresh">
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

      <!-- 组织公告（公开可见；弹窗公告进入自动弹出，点击列表项看全文；已读存本机） -->
      <div v-if="alerts.length" class="panel">
        <div class="panel-head">
          <span class="panel-title">组织公告</span>
          <span v-if="unreadCount" class="panel-tag alert-unread-tag">{{ unreadCount }} 条未读</span>
        </div>
        <div v-for="a in alerts" :key="a.id" class="alert-row" @click="openAlert(a)">
          <span class="alert-title">
            <i v-if="!pubReads.has(a.id)" class="alert-dot" />
            {{ a.content.length > 50 ? a.content.slice(0, 50) + "…" : a.content }}
          </span>
          <span class="alert-meta">
            <van-icon v-if="a.attachments?.length" name="paperclip" style="margin-right: 4px" />
            {{ new Date(a.createdAt).toLocaleDateString() }}
          </span>
        </div>
        <div class="alert-hint">公告内容仅供参考，数据以公示统计为准</div>
      </div>

      <!-- 数据导出（服务器定期缓存整表，不支持自选时间范围） -->
      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">数据导出</span>
          <span v-if="exportMeta?.generatedAt" class="panel-tag">缓存 {{ fmtCacheTime(exportMeta.generatedAt) }}</span>
        </div>
        <div class="export-row" @click="downloadExport">
          <span class="export-icon">📥</span>
          <span class="export-main">
            <b>导出公示表格（XLSX）</b>
            <i>成员、积分流水、模板、时段等公开数据</i>
          </span>
          <van-loading v-if="exporting" size="16" />
          <van-icon v-else name="arrow" class="export-arrow" />
        </div>
        <div class="alert-hint">服务器定期生成的缓存版本（约每 {{ exportMeta?.ttlHours ?? 24 }} 小时更新一次），不支持自选时间范围</div>
      </div>

      <!-- 快捷时间范围（模板/时段榜与排行跟随；趋势始终全期累计） -->
      <RangeChips v-model:start="startDate" v-model:end="endDate" title="选择统计范围" @change="onRangeChange" />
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

      <!-- 积分记录（按天折叠；跟随上方所选时间范围） -->
      <div class="panel">
        <div class="panel-head">
          <span class="panel-title">积分记录<span v-if="hasRange" class="panel-tag" style="margin-left: 6px">{{ startDate }} ~ {{ endDate }}</span></span>
          <span v-if="hasRange" class="panel-link" @click="clearRecRange">查看全部</span>
        </div>
        <van-list :loading="recLoading" v-model:error="recListError" error-text="加载失败，点击重试" :finished="recFinished" finished-text="没有更多了">
          <DayGroups v-model:active="recActive" :logs="recLogs">
            <template #row="{ log }">
              <div class="rec-row" @click="openRecDetail(log)">
                <span class="rec-point" :class="{ minus: log.point < 0 }">{{ log.point > 0 ? "+" : "" }}{{ log.point }}</span>
                <span class="rec-note">{{ log.memberName }} · {{ log.note || log.templateName || "积分变动" }}<template v-if="log.slotName"> · {{ log.slotName }}</template><span v-if="log.logDate && fmtDate(log.logDate) !== fmtDate(log.createdAt)" class="log-bizdate">发生 {{ fmtDate(log.logDate) }}</span></span>
                <span class="rec-time">{{ new Date(log.createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) }}</span>
              </div>
            </template>
          </DayGroups>
          <div v-if="!recFinished && !recLoading" class="load-more" @click="loadRec()">加载更多</div>
          <div v-if="recErr && !recLogs.length" class="load-fail">
            <van-empty image="error" description="流水加载失败" :image-size="50" />
            <van-button size="small" round plain type="primary" @click="retryRec">重新加载</van-button>
          </div>
          <van-empty v-if="recFinished && !recLogs.length && !recErr" description="当前范围暂无积分记录" :image-size="50" />
        </van-list>
      </div>

      <!-- 搜索 + 分类筛选 -->
      <div class="adv-bar">
        <van-search v-model="q" class="adv-search" placeholder="搜索成员姓名" shape="round" />
        <div v-if="cats && (cats.groups.length || cats.works.length || cats.templates.length || cats.slots.length)" class="adv-chips">
          <span class="chip" :class="{ on: activeFilterCount }" @click="showFilter = true">
            分类筛选{{ activeFilterCount ? ` · ${activeFilterCount}` : "" }}
          </span>
          <span v-for="n in activeFilterNames" :key="n" class="chip on">{{ n }}</span>
          <span v-if="activeFilterCount" class="chip clear" @click="clearAllFilters">清除</span>
        </div>
      </div>

      <!-- 排行 -->
      <div class="rank-head">
        <span class="rank-title">成员排行<span v-if="hasRange" class="rank-period">{{ startDate }}~{{ endDate }} 净分</span></span>
        <div class="sort-chips">
          <span class="chip" :class="{ on: sortBy === 'balance' }" @click="switchSort('balance')">按余额</span>
          <span class="chip" :class="{ on: sortBy === 'rangeNet' }" @click="switchSort('rangeNet')">按净分</span>
          <span class="chip" :class="{ on: rankOrder === 'desc' }" @click="switchOrder('desc')">降序</span>
          <span class="chip" :class="{ on: rankOrder === 'asc' }" @click="switchOrder('asc')">升序</span>
        </div>
      </div>
      <van-list v-model:loading="rankLoading" v-model:error="rankListError" error-text="加载失败，点击重试" :finished="rankFinished" finished-text="没有更多了" @update:loading="(v: boolean) => v && loadRank()">
        <div v-for="(m, i) in rank" :key="m.id" class="m-card rank-row" @click="openLogs(m)">
          <span class="rank-no" :class="{ top: (m.rank ?? i + 1) <= 3 }">{{ m.rank ?? i + 1 }}</span>
          <div class="rank-info">
            <div class="rank-name">{{ m.name }}</div>
            <div v-if="m.description" class="rank-desc">{{ m.description }}</div>
          </div>
          <div class="rank-points">
            <template v-if="sortBy === 'rangeNet'">
              <span class="balance">{{ m.rangeNet > 0 ? "+" : "" }}{{ m.rangeNet }}</span>
              <span class="net">余额 {{ m.balance }}</span>
            </template>
            <template v-else>
              <span class="balance">{{ m.balance }}</span>
            </template>
          </div>
        </div>
        <div v-if="rankErr && !rank.length" class="load-fail">
          <van-empty image="error" description="排行加载失败" :image-size="50" />
          <van-button size="small" round plain type="primary" @click="retryRank">重新加载</van-button>
        </div>
        <van-empty v-if="rankFinished && !rank.length && !rankErr" description="暂无成员数据" :image-size="70" />
      </van-list>
    </template>

    <van-empty v-else description="组织不存在或未开启公示" />
  </div>
  </van-pull-refresh>

    <!-- 公告弹窗（公开模式：同款弹窗，已读存客户端） -->
    <AlertPopup ref="apRef" :public-org-id="orgId" />

    <!-- 成员流水（高级查询：时间段 + 模板/时段） -->
    <van-popup :show="showLogs" position="bottom" round :style="{ height: '78vh' }" @update:show="(v: boolean) => !v && (showLogs = false)">
      <div class="popup-title">{{ logsMember?.name }} 的积分流水（余额 {{ logsMember?.balance }}）</div>
      <div v-if="logsMeta" class="popup-meta">
        排名 {{ logsMeta.rank }}/{{ logsMeta.totalActive }} · 全部净 {{ logsMeta.rangeNet > 0 ? "+" : "" }}{{ logsMeta.rangeNet }}
      </div>
      <RangeChips v-model:start="logsStart" v-model:end="logsEnd" title="流水时间" @change="onLogsRange" />
      <div v-if="cats" class="popup-filters">
        <template v-if="cats.templates.length">
          <div class="pf-label">模板</div>
          <div class="pf-chips">
            <span class="chip" :class="{ on: !logsTemplate }" @click="setLogsFilter('template', '')">全部</span>
            <span v-for="t in cats.templates.slice(0, 12)" :key="t.id" class="chip" :class="{ on: logsTemplate === t.name }" @click="setLogsFilter('template', t.name)">{{ t.name }}</span>
          </div>
        </template>
        <template v-if="cats.slots.length">
          <div class="pf-label">时段</div>
          <div class="pf-chips">
            <span class="chip" :class="{ on: !logsSlot }" @click="setLogsFilter('slot', '')">全部</span>
            <span v-for="s in cats.slots.slice(0, 12)" :key="s.id" class="chip" :class="{ on: logsSlot === s.name }" @click="setLogsFilter('slot', s.name)">{{ s.name }}</span>
          </div>
        </template>
      </div>
      <van-list v-model:loading="logsLoading" v-model:error="logsListError" error-text="加载失败，点击重试" :finished="logsFinished" finished-text="没有更多了" @update:loading="(v: boolean) => v && loadLogs()">
        <DayGroups v-model:active="logsActive" :logs="logs">
          <template #row="{ log }">
            <div class="log-row" @click="openLogDetail(log)">
              <span class="log-point" :class="{ minus: log.point < 0 }">{{ log.point > 0 ? "+" : "" }}{{ log.point }}</span>
              <span class="log-note">{{ log.note || log.templateName || "积分变动" }}<template v-if="log.slotName"> · {{ log.slotName }}</template><span v-if="log.logDate && fmtDate(log.logDate) !== fmtDate(log.createdAt)" class="log-bizdate">发生 {{ fmtDate(log.logDate) }}</span></span>
              <span class="log-time">{{ new Date(log.createdAt).toLocaleDateString() }}</span>
            </div>
          </template>
        </DayGroups>
        <div v-if="logsErr && !logs.length" class="load-fail">
          <van-empty image="error" description="流水加载失败" :image-size="50" />
          <van-button size="small" round plain type="primary" @click="retryLogs">重新加载</van-button>
        </div>
        <van-empty v-if="logsFinished && !logs.length && !logsErr" description="暂无流水" :image-size="50" />
      </van-list>
      <div class="log-tip">点击流水可查看完整备注</div>
    </van-popup>

    <!-- 单条流水详情弹层 -->
    <van-popup :show="showLogDetail" position="bottom" round style="max-height: 80vh" @update:show="(v: boolean) => !v && (showLogDetail = false)">
      <div v-if="logDetail" class="log-detail">
        <div class="ld-point" :class="{ minus: logDetail.point < 0 }">
          {{ logDetail.point > 0 ? "+" : "" }}{{ logDetail.point }}<span class="ld-unit">分</span>
        </div>
        <div class="ld-grid">
          <span class="k">成员</span><span>{{ detailName ?? logsMember?.name ?? "-" }}</span>
          <span v-if="logDetail.logDate" class="k">发生日期</span><span v-if="logDetail.logDate">{{ fmtDate(logDetail.logDate) }}</span>
          <span class="k">入账时间</span><span>{{ new Date(logDetail.createdAt).toLocaleString() }}</span>
          <span class="k">模板</span><span>{{ logDetail.templateName || "未用模板" }}</span>
          <span class="k">时段</span><span>{{ logDetail.slotName ? `${logDetail.slotName}（${logDetail.slotTime ?? ""}）` : "未标记时段" }}</span>
          <span class="k">状态</span><span>{{ logDetail.active ? "计入余额" : "已归档（不计入余额）" }}</span>
          <template v-if="logDetail.balanceBefore != null && logDetail.balanceAfter != null">
            <span class="k">变动前余额</span><span>{{ logDetail.balanceBefore }}</span>
            <span class="k">变动后余额</span><span>{{ logDetail.balanceAfter }}</span>
          </template>
          <template v-if="logDetail.note">
            <span class="k">原因备注</span><span class="ld-note">{{ logDetail.note }}</span>
          </template>
          <template v-if="!logDetail.active && logDetail.archiveReason">
            <span class="k">归档原因</span><span class="ld-note">{{ logDetail.archiveReason }}</span>
          </template>
        </div>
        <div v-if="logDetail.events?.length" class="ld-events">
          <div class="ld-events-title">变动记录（公开留痕）</div>
          <div v-for="(ev, i) in logDetail.events" :key="`${ev.createdAt}-${i}`" class="ld-event-row">
            <span class="ev-tag" :class="ev.type">{{ ev.type === "correct" ? "修正" : ev.type === "restore" ? "恢复" : "归档" }}</span>
            <span class="ld-event-content">{{ ev.content || "—" }}</span>
            <span class="ld-event-time">{{ new Date(ev.createdAt).toLocaleString() }}</span>
          </div>
        </div>
      </div>
    </van-popup>

    <!-- 分类筛选弹层 -->
    <van-popup :show="showFilter" position="bottom" round :style="{ height: '70vh' }" @update:show="(v: boolean) => !v && (showFilter = false)">
      <div class="popup-title">分类筛选</div>
      <div v-if="cats" class="filter-sheet">
        <template v-if="cats.groups.length">
          <div class="pf-label">分组</div>
          <div class="pf-chips">
            <span class="chip" :class="{ on: !filter.groupId }" @click="filter.groupId = ''">全部</span>
            <span v-for="g in cats.groups" :key="g.id" class="chip" :class="{ on: filter.groupId === g.id }" @click="filter.groupId = filter.groupId === g.id ? '' : g.id">{{ g.name }}</span>
          </div>
        </template>
        <template v-if="cats.works.length">
          <div class="pf-label">工作</div>
          <div class="pf-chips">
            <span class="chip" :class="{ on: !filter.workId }" @click="filter.workId = ''">全部</span>
            <span v-for="w in cats.works" :key="w.id" class="chip" :class="{ on: filter.workId === w.id }" @click="filter.workId = filter.workId === w.id ? '' : w.id">{{ w.name }}</span>
          </div>
        </template>
        <template v-if="cats.templates.length">
          <div class="pf-label">积分模板</div>
          <div class="pf-chips">
            <span class="chip" :class="{ on: !filter.template }" @click="filter.template = ''">全部</span>
            <span v-for="t in cats.templates" :key="t.id" class="chip" :class="{ on: filter.template === t.name }" @click="filter.template = filter.template === t.name ? '' : t.name">{{ t.name }}</span>
          </div>
        </template>
        <template v-if="cats.slots.length">
          <div class="pf-label">时段</div>
          <div class="pf-chips">
            <span class="chip" :class="{ on: !filter.slot }" @click="filter.slot = ''">全部</span>
            <span v-for="s in cats.slots" :key="s.id" class="chip" :class="{ on: filter.slot === s.name }" @click="filter.slot = filter.slot === s.name ? '' : s.name">{{ s.name }}</span>
          </div>
        </template>
      </div>
      <div class="filter-actions">
        <van-button round block plain type="default" @click="clearAllFilters(); showFilter = false">清除全部</van-button>
        <van-button round block type="primary" @click="loadRank(true); showFilter = false">确定</van-button>
      </div>
    </van-popup>
</template>

<style scoped>
.public-page {
  min-height: 100vh;
  min-height: 100dvh;
  background: #f7f8fa;
  padding-bottom: 30px;
}
.pub-head { background: linear-gradient(135deg, #1989fa, #4a9bff); color: #fff; padding: 26px 20px 22px; }
.pub-org { font-size: 22px; font-weight: 700; }
.pub-desc { font-size: 13px; opacity: 0.85; margin-top: 6px; }
.pub-tag { font-size: 11px; opacity: 0.75; margin-top: 10px; }
.stat-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; padding: 12px; margin-top: -14px; }
.stat-cell { background: #fff; border-radius: 10px; padding: 12px 4px; text-align: center; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.04); }
.stat-cell b { display: block; font-size: 16px; color: #323233; }
.stat-cell span { font-size: 11px; color: #969799; }
.month-row { text-align: center; font-size: 12px; color: #969799; padding-bottom: 6px; }
.range-sum { font-size: 11px; color: #1989fa; background: #e8f3ff; margin: 0 12px 6px; padding: 6px 10px; border-radius: 8px; }
.rank-period { font-size: 11px; color: #969799; font-weight: 400; margin-left: 8px; }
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
.alert-unread-tag { color: #ee0a24; background: #fff1f1; }
.alert-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border-bottom: 1px solid #f5f6f7;
  cursor: pointer;
}
.alert-row:active { background: #f7f8fa; }
.alert-row:last-of-type { border-bottom: none; }
.alert-title {
  flex: 1;
  font-size: 13px;
  color: #323233;
  line-height: 1.5;
  display: flex;
  align-items: center;
  gap: 6px;
}
.alert-dot {
  flex-shrink: 0;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: #ee0a24;
}
.alert-meta { flex-shrink: 0; font-size: 11px; color: #969799; display: inline-flex; align-items: center; }
.alert-hint { font-size: 11px; color: #c8c9cc; padding: 8px 14px 12px; }
.export-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 14px;
  cursor: pointer;
}
.export-row:active { background: #f7f8fa; }
.export-icon { font-size: 20px; }
.export-main { flex: 1; display: flex; flex-direction: column; gap: 2px; }
.export-main b { font-size: 13px; color: #323233; }
.export-main i { font-style: normal; font-size: 11px; color: #969799; }
.export-arrow { color: #c8c9cc; }
.load-fail { display: flex; flex-direction: column; align-items: center; gap: 4px; padding: 10px 0 16px; }
.load-fail .van-empty { padding: 16px 0 4px; }
.load-fail .van-empty__description { margin-top: 8px; }
.adv-bar { padding: 0 12px; }
.adv-search { padding: 6px 0; background: transparent; }
.adv-chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 2px 0 10px; }
.chip.clear { color: #ee0a24; border-color: #ee0a24; background: #fff; }
.popup-meta { text-align: center; font-size: 12px; color: #969799; padding-bottom: 8px; }
.popup-filters { padding: 0 16px 8px; }
.pf-label { font-size: 12px; color: #969799; margin: 6px 0 4px; }
.pf-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.filter-sheet { padding: 4px 16px 8px; overflow-y: auto; max-height: calc(70vh - 120px); }
.filter-actions { display: flex; gap: 12px; padding: 10px 16px calc(12px + env(safe-area-inset-bottom)); }
.log-row { display: flex; align-items: center; gap: 10px; padding: 12px 16px; border-bottom: 1px solid #f7f8fa; background: #fff; cursor: pointer; }
.log-row:active { background: #f7f8fa; }
.log-tip { text-align: center; font-size: 11px; color: #c8c9cc; padding: 10px 0 14px; }
.panel-link { font-size: 12px; color: #1989fa; }
/* 积分记录按天折叠 */
.rec-row { display: flex; align-items: center; gap: 10px; padding: 9px 0; border-bottom: 1px solid #f7f8fa; cursor: pointer; }
.rec-row:last-child { border-bottom: none; }
.rec-point { font-weight: 700; font-size: 14px; color: #07c160; min-width: 40px; }
.rec-point.minus { color: #ee0a24; }
.log-bizdate {
  display: inline-block;
  margin-left: 6px;
  padding: 0 5px;
  border-radius: 4px;
  background: #eef4ff;
  color: #4a7bd4;
  font-size: 11px;
}
.rec-note { flex: 1; font-size: 12px; color: #323233; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rec-time { font-size: 11px; color: #969799; white-space: nowrap; }
/* 单条流水详情 */
.log-detail { padding: 22px 18px calc(18px + env(safe-area-inset-bottom)); }
.ld-point { font-size: 32px; font-weight: 700; color: #07c160; text-align: center; margin-bottom: 16px; }
.ld-point.minus { color: #ee0a24; }
.ld-unit { font-size: 13px; font-weight: 400; color: #969799; margin-left: 4px; }
.ld-grid { display: grid; grid-template-columns: 72px 1fr; gap: 10px 12px; font-size: 14px; line-height: 1.5; }
.ld-grid .k { color: #969799; }
.ld-note { word-break: break-all; white-space: pre-wrap; }
.ld-events { margin-top: 16px; border-top: 1px solid #ebedf0; padding-top: 12px; }
.ld-events-title { font-size: 12px; color: #969799; margin-bottom: 6px; }
.ld-event-row { display: flex; align-items: flex-start; gap: 6px; font-size: 13px; line-height: 1.6; padding: 3px 0; }
.ev-tag { flex: none; padding: 0 6px; border-radius: 4px; font-size: 11px; background: #f0f9eb; color: #07c160; }
.ev-tag.correct { background: #fdf6ec; color: #e6a23c; }
.ev-tag.archive { background: #fef0f0; color: #ee0a24; }
.ld-event-content { flex: 1; word-break: break-all; white-space: pre-wrap; }
.ld-event-time { flex: none; font-size: 11px; color: #969799; }
.log-point { font-weight: 700; font-size: 15px; color: #07c160; min-width: 44px; }
.log-point.minus { color: #ee0a24; }
.log-note { flex: 1; font-size: 13px; color: #323233; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.log-time { font-size: 11px; color: #c8c9cc; }
/* 防刷人机验证门 */
.gate { min-height: 60vh; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 32px 24px; text-align: center; }
.gate-code { width: 100%; max-width: 320px; margin-bottom: 14px; border: 1px solid #ebedf0; border-radius: 8px; overflow: hidden; }
.gate-code-tip { font-size: 12px; color: #969799; padding: 6px 12px; background: #f7f8fa; }
.gate-icon { font-size: 44px; margin-bottom: 10px; }
.gate-title { font-size: 18px; font-weight: 700; color: #323233; margin-bottom: 8px; }
.gate-desc { font-size: 13px; color: #969799; line-height: 1.6; max-width: 300px; margin-bottom: 20px; }
.gate-tip { margin-top: 12px; font-size: 13px; color: #969799; }
.gate-tip.gate-err { color: #ee0a24; }
.list-fill { min-height: calc(100vh - 320px); }
.load-more { text-align: center; padding: 14px 0 18px; font-size: 13px; color: #1989fa; }
</style>
