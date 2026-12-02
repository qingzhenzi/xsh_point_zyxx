<script setup lang="ts">
/** 组织公示页（免登录）：概览统计 + 快捷时间范围（全部/今天/昨天/近7天/上周/上个月/自定义）+ 模板/时段榜 + 成员积分榜（跟随所选时期）+ 成员流水查看 */
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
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
import { dayKey } from "@app/utils/day";

const route = useRoute();
const router = useRouter();
const orgId = route.params.orgId as string;
type PublicTab = "rank" | "logs" | "overview";
/** 默认先看排行：公示页的核心任务是“谁多少分”，不是内部管理分析 */
const tab = ref<PublicTab>("rank");

const data = ref<PublicOrgStatsData | null>(null);
const rank = ref<PublicMemberRankItem[]>([]);
const rankPage = ref(1);
const rankLoading = ref(false);
const rankFinished = ref(false);
const sortBy = ref<"rangeNet" | "balance">("rangeNet");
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
      recActive.value = allEntryDays(recLogs.value);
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
function ymd(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const now = new Date();
/** 默认本月（公示最常见口径）；需要看全部时切「全部」 */
const startDate = ref(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`);
const endDate = ref(ymd(now));
const hasRange = computed(() => !!(startDate.value || endDate.value));
const rangeLabel = computed(() => {
  if (!startDate.value && !endDate.value) return "全部时间";
  if (startDate.value && endDate.value) return startDate.value === endDate.value ? startDate.value : `${startDate.value} ~ ${endDate.value}`;
  return startDate.value ? `${startDate.value} 起` : `截至 ${endDate.value}`;
});
/** 少而够用的快捷项：自定义必须完整可见，不再横向截断 */
const PUBLIC_RANGE_KEYS = ["today", "7d", "thisMonth", "lastMonth", "all", "custom"] as const;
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
  qTimer = setTimeout(() => {
    // 搜索同时作用于排行与流水（后端同一套公开筛选）；只影响当前页数据，不影响累计概览
    loadRank(true);
    loadRec(true);
  }, 400);
});

const cats = ref<PublicCategories | null>(null);
const filter = ref({ groupId: "", workId: "", template: "", slot: "" });
const filterDraft = ref({ ...filter.value });
const showFilter = ref(false);
/** 筛选弹层先改草稿，点「确定」才生效；点遮罩/关闭丢弃，避免“看起来没生效” */
function openFilterSheet() {
  filterDraft.value = { ...filter.value };
  showFilter.value = true;
}
function applyFilterSheet() {
  filter.value = { ...filterDraft.value };
  showFilter.value = false;
  loadRank(true);
  loadRec(true);
}
function clearFilterDraft() {
  filterDraft.value = { groupId: "", workId: "", template: "", slot: "" };
}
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
function clearAllFilters() {
  filter.value = { groupId: "", workId: "", template: "", slot: "" };
  filterDraft.value = { ...filter.value };
  loadRank(true);
  loadRec(true);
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
  // 弹层默认继承页面当前公示范围/模板/时段：不能点开“本月排行”却看到全部时间
  logsStart.value = startDate.value;
  logsEnd.value = endDate.value;
  logsTemplate.value = filter.value.template;
  logsSlot.value = filter.value.slot;
  logsActive.value = [];
  logs.value = [];
  showLogs.value = true;
  loadLogs(true);
}
/** 弹层内“全部时间”：只改弹层，不回写页面筛选 */
function showAllTimeLogs() {
  logsStart.value = "";
  logsEnd.value = "";
  debouncedResetLoadLogs();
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
    const logDays = [...new Set(logs.value.map((l) => dayKey(l.createdAt)))].sort().reverse();
    logsActive.value = reset ? logDays : [...new Set([...logsActive.value, ...logDays])];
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

/** 公开页记录按入账日分组：默认展开已加载的全部天，避免用户逐天点开 */
function allEntryDays(list: { createdAt: string }[]) {
  return [...new Set(list.map((l) => dayKey(l.createdAt)))].sort().reverse();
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
    const d = await orgApi.publicLogs(orgId, {
      page: recPage.value,
      pageSize: REC_PAGE,
      ...rangeParams(),
      ...(q.value.trim() && { q: q.value.trim() }),
      ...filter.value,
    });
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
    const recDays = allEntryDays(recLogs.value);
    recActive.value = reset ? recDays : [...new Set([...recActive.value, ...recDays])];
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

/** 显式切到全部时间：只由用户点“查看全部”触发，不再藏在记录区的局部链接里 */
function viewAllTime() {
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

/** 从 URL 恢复筛选：公示链接发给别人/刷新/后退，看到的必须是同一口径 */
function applyQuery() {
  const rq = route.query;
  if (rq.tab === "rank" || rq.tab === "logs" || rq.tab === "overview") tab.value = rq.tab;
  if (rq.range === "all") {
    startDate.value = "";
    endDate.value = "";
  } else {
    if (typeof rq.start === "string") startDate.value = rq.start;
    if (typeof rq.end === "string") endDate.value = rq.end;
  }
  if (typeof rq.q === "string") q.value = rq.q;
  if (typeof rq.g === "string") filter.value.groupId = rq.g;
  if (typeof rq.w === "string") filter.value.workId = rq.w;
  if (typeof rq.tpl === "string") filter.value.template = rq.tpl;
  if (typeof rq.slot === "string") filter.value.slot = rq.slot;
  if (rq.sort === "balance" || rq.sort === "rangeNet") sortBy.value = rq.sort;
  if (rq.order === "asc" || rq.order === "desc") rankOrder.value = rq.order;
  filterDraft.value = { ...filter.value };
}

const queryReady = ref(false);
let queryTimer: ReturnType<typeof setTimeout> | null = null;
watch(
  [tab, startDate, endDate, q, sortBy, rankOrder, () => `${filter.value.groupId}|${filter.value.workId}|${filter.value.template}|${filter.value.slot}`],
  () => {
    if (!queryReady.value) return;
    if (queryTimer) clearTimeout(queryTimer);
    queryTimer = setTimeout(() => {
      const query: Record<string, string> = {};
      if (tab.value !== "rank") query.tab = tab.value;
      if (!startDate.value && !endDate.value) query.range = "all";
      else {
        if (startDate.value) query.start = startDate.value;
        if (endDate.value) query.end = endDate.value;
      }
      if (q.value.trim()) query.q = q.value.trim();
      if (filter.value.groupId) query.g = filter.value.groupId;
      if (filter.value.workId) query.w = filter.value.workId;
      if (filter.value.template) query.tpl = filter.value.template;
      if (filter.value.slot) query.slot = filter.value.slot;
      if (sortBy.value !== "rangeNet") query.sort = sortBy.value;
      if (rankOrder.value !== "desc") query.order = rankOrder.value;
      router.replace({ query }).catch(() => {});
    }, 200);
  }
);

onMounted(() => {
  applyQuery();
  queryReady.value = true;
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
        <div class="pub-head">
          <div class="pub-org">{{ data.org.name }}</div>
          <div v-if="data.org.description" class="pub-desc">{{ data.org.description }}</div>
          <div class="pub-tag">公开统计 · {{ data.stats.memberActive }}/{{ data.stats.memberTotal }} 名成员 · 仅计有效流水</div>
        </div>

        <!-- 一个页面只保留一个时间口径：排行、流水、统计同时切换 -->
        <div class="period-bar">
          <RangeChips
            v-model:start="startDate"
            v-model:end="endDate"
            :keys="PUBLIC_RANGE_KEYS"
            title="公示时间范围"
            @change="onRangeChange"
          />
          <div class="period-note">
            当前：{{ rangeLabel }}
            <button v-if="startDate || endDate" class="period-all" @click="viewAllTime">看全部</button>
          </div>
        </div>

        <div class="pub-tabs" role="tablist" aria-label="公示内容">
          <button :class="{ on: tab === 'rank' }" role="tab" :aria-selected="tab === 'rank'" @click="tab = 'rank'">
            成员排行
          </button>
          <button :class="{ on: tab === 'logs' }" role="tab" :aria-selected="tab === 'logs'" @click="tab = 'logs'">
            积分记录
          </button>
          <button :class="{ on: tab === 'overview' }" role="tab" :aria-selected="tab === 'overview'" @click="tab = 'overview'">
            统计分析
          </button>
        </div>

        <!-- 排行：公示页的核心内容，默认第一屏 -->
        <div v-if="tab === 'rank'" class="tab-pane">
          <div class="range-summary">
            <div class="rs-cell">
              <b :class="{ minus: data.range.net < 0 }">{{ data.range.net > 0 ? "+" : "" }}{{ data.range.net }}</b>
              <span>{{ hasRange ? "本期净分" : "累计净分" }}</span>
            </div>
            <div class="rs-cell"><b>{{ data.range.memberCount }}</b><span>参与成员</span></div>
            <div class="rs-cell"><b>{{ data.range.logCount }}</b><span>有效流水</span></div>
          </div>
          <div v-if="data.range.hasFilter && data.range.logCount === 0" class="range-empty">
            <span>当前范围暂无积分流水</span>
            <button @click="viewAllTime">看全部时间</button>
          </div>

          <div class="list-toolbar">
            <van-search v-model="q" class="adv-search" placeholder="搜索成员姓名" shape="round" />
            <button
              v-if="cats && (cats.groups.length || cats.works.length || cats.templates.length || cats.slots.length)"
              class="filter-btn"
              :class="{ on: activeFilterCount }"
              @click="openFilterSheet"
            >
              筛选<template v-if="activeFilterCount"> · {{ activeFilterCount }}</template>
            </button>
          </div>
          <div v-if="activeFilterNames.length" class="active-filters">
            <span v-for="n in activeFilterNames" :key="n" class="chip on">{{ n }}</span>
            <span class="chip clear" @click="clearAllFilters">清除</span>
          </div>

          <div class="rank-sort">
            <div class="seg">
              <button :class="{ on: sortBy === 'rangeNet' }" @click="switchSort('rangeNet')">本期净分</button>
              <button :class="{ on: sortBy === 'balance' }" @click="switchSort('balance')">累计余额</button>
            </div>
            <button class="order-btn" @click="switchOrder(rankOrder === 'desc' ? 'asc' : 'desc')">
              {{ rankOrder === "desc" ? "从高到低" : "从低到高" }}
            </button>
          </div>

          <div class="panel rank-panel">
            <van-list
              v-model:loading="rankLoading"
              v-model:error="rankListError"
              :finished="rankFinished"
              :immediate-check="false"
              error-text="加载失败，点击重试"
              finished-text="没有更多了"
              @load="loadRank()"
            >
              <div v-for="(m, i) in rank" :key="m.id" class="m-card rank-row" @click="openLogs(m)">
                <span class="rank-no" :class="{ top: rankOrder === 'desc' && (m.rank ?? i + 1) <= 3 }">
                  {{ m.rank ?? i + 1 }}
                </span>
                <div class="rank-info">
                  <div class="rank-name">{{ m.name }}</div>
                  <div class="rank-sub">
                    {{ sortBy === "rangeNet" ? `余额 ${m.balance}` : `本期净分 ${m.rangeNet > 0 ? "+" : ""}${m.rangeNet}` }}
                  </div>
                </div>
                <div class="rank-points">
                  <span class="balance" :class="{ minus: (sortBy === 'rangeNet' ? m.rangeNet : m.balance) < 0 }">
                    {{ sortBy === "rangeNet" ? (m.rangeNet > 0 ? "+" : "") + m.rangeNet : m.balance }}
                  </span>
                </div>
              </div>
              <div v-if="rankErr && !rank.length" class="load-fail">
                <van-empty image="error" description="排行加载失败" :image-size="50" />
                <van-button size="small" round plain type="primary" @click="retryRank">重新加载</van-button>
              </div>
              <div v-else-if="rankFinished && !rank.length" class="load-fail">
                <van-empty description="当前范围暂无成员数据" :image-size="60" />
                <van-button v-if="startDate || endDate" size="small" round plain type="primary" @click="viewAllTime">看全部时间</van-button>
              </div>
            </van-list>
          </div>
          <div class="pub-hint">点击成员查看该成员在「{{ rangeLabel }}」的流水</div>
        </div>

        <!-- 流水：与排行共享同一套时间/搜索/分类，按入账日展开 -->
        <div v-else-if="tab === 'logs'" class="tab-pane">
          <div class="list-toolbar">
            <van-search v-model="q" class="adv-search" placeholder="搜索成员姓名" shape="round" />
            <button
              v-if="cats && (cats.groups.length || cats.works.length || cats.templates.length || cats.slots.length)"
              class="filter-btn"
              :class="{ on: activeFilterCount }"
              @click="openFilterSheet"
            >
              筛选<template v-if="activeFilterCount"> · {{ activeFilterCount }}</template>
            </button>
          </div>
          <div v-if="activeFilterNames.length" class="active-filters">
            <span v-for="n in activeFilterNames" :key="n" class="chip on">{{ n }}</span>
            <span class="chip clear" @click="clearAllFilters">清除</span>
          </div>

          <div class="panel records-panel">
            <div class="panel-head">
              <span class="panel-title">积分记录</span>
              <span class="panel-tag">{{ rangeLabel }} · 按入账日</span>
            </div>
            <van-list
              v-model:loading="recLoading"
              v-model:error="recListError"
              :finished="recFinished"
              :immediate-check="false"
              error-text="加载失败，点击重试"
              finished-text="没有更多了"
              @load="loadRec()"
            >
              <DayGroups v-model:active="recActive" :logs="recLogs" by="entry" order="desc">
                <template #row="{ log }">
                  <div class="rec-row" @click="openRecDetail(log)">
                    <span class="rec-point" :class="{ minus: log.point < 0 }">{{ log.point > 0 ? "+" : "" }}{{ log.point }}</span>
                    <span class="rec-note">
                      <b>{{ log.memberName }}</b>
                      <span class="rec-desc">{{ log.note || log.templateName || "积分变动" }}<template v-if="log.slotName"> · {{ log.slotName }}</template></span>
                      <span v-if="log.logDate && fmtDate(log.logDate) !== fmtDate(log.createdAt)" class="log-bizdate">发生 {{ fmtDate(log.logDate) }}</span>
                    </span>
                    <span class="rec-time">{{ new Date(log.createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" }) }}</span>
                  </div>
                </template>
              </DayGroups>
              <div v-if="recErr && !recLogs.length" class="load-fail">
                <van-empty image="error" description="流水加载失败" :image-size="50" />
                <van-button size="small" round plain type="primary" @click="retryRec">重新加载</van-button>
              </div>
              <div v-else-if="recFinished && !recLogs.length" class="load-fail">
                <van-empty description="当前范围暂无积分记录" :image-size="60" />
                <van-button v-if="startDate || endDate" size="small" round plain type="primary" @click="viewAllTime">看全部时间</van-button>
              </div>
            </van-list>
          </div>
        </div>

        <!-- 统计分析：内部管理分析降级到这里，不再挡住排行 -->
        <div v-else class="tab-pane">
          <div class="stat-grid">
            <div class="stat-cell"><b>{{ data.stats.totalBalance }}</b><span>累计余额</span></div>
            <div class="stat-cell"><b>{{ data.stats.totalEarned }}</b><span>累计发放</span></div>
            <div class="stat-cell"><b>{{ data.stats.totalSpent }}</b><span>累计扣除</span></div>
            <div class="stat-cell"><b>{{ data.stats.logCount }}</b><span>有效记录</span></div>
          </div>
          <div class="month-row">本月：+{{ data.stats.monthEarned }} / -{{ data.stats.monthSpent }}</div>
          <div v-if="data.range.hasFilter" class="range-sum">
            范围内：+{{ data.range.earned }} / -{{ data.range.spent }}（净 {{ data.range.net > 0 ? "+" : "" }}{{ data.range.net }}，{{ data.range.logCount }} 条，{{ data.range.memberCount }} 人）
          </div>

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
            <div class="alert-hint">趋势为全期累计，不随上方时间范围变化</div>
          </div>

          <div v-if="tplRank.length" class="panel">
            <div class="panel-head"><span class="panel-title">模板分布</span><span class="panel-tag">{{ rangeLabel }}</span></div>
            <div v-for="t in tplRank" :key="t.name" class="bar-row">
              <span class="bar-name" :title="t.name">{{ t.name }}</span>
              <div class="bar-track">
                <div class="bar-fill plus" :style="{ width: `${(t.earned / TPL_MAX) * 100}%` }" />
                <div class="bar-fill minus" :style="{ width: `${(t.spent / TPL_MAX) * 100}%` }" />
              </div>
              <span class="bar-val">+{{ t.earned }}/-{{ t.spent }}</span>
            </div>
          </div>

          <div v-if="slotRank.length" class="panel">
            <div class="panel-head"><span class="panel-title">时段分布</span><span class="panel-tag">{{ rangeLabel }}</span></div>
            <div v-for="s in slotRank" :key="s.name" class="bar-row">
              <span class="bar-name" :title="s.name">{{ s.name }}</span>
              <div class="bar-track">
                <div class="bar-fill" :class="{ minus: s.points < 0 }" :style="{ width: `${(Math.abs(s.points) / SLOT_MAX) * 100}%` }" />
              </div>
              <span class="bar-val" :class="{ minus: s.points < 0 }">{{ s.points }} · {{ s.count }} 次</span>
            </div>
          </div>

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
            <div class="alert-hint">全量缓存表格，不随上方时间范围/筛选变化；约每 {{ exportMeta?.ttlHours ?? 24 }} 小时更新</div>
          </div>

          <div class="panel pub-note">
            <div class="panel-head"><span class="panel-title">公示口径</span></div>
            <p>仅统计计入余额的有效流水；归档流水不参与排行/汇总。流水按入账日期筛选，补记记录会标注「发生」日期。</p>
            <p>数据由组织管理者公开，如有疑问请联系组织管理员。</p>
          </div>
        </div>
      </template>

      <van-empty v-else description="组织不存在或未开启公示" />
    </div>
  </van-pull-refresh>

  <!-- 公告弹窗（公开模式：同款弹窗，已读存客户端） -->
  <AlertPopup ref="apRef" :public-org-id="orgId" />

  <!-- 成员流水：默认继承页面范围；可只在本弹层切全部时间 -->
  <van-popup :show="showLogs" position="bottom" round closeable :style="{ height: '78vh' }" @update:show="(v: boolean) => !v && (showLogs = false)">
    <div class="popup-title">{{ logsMember?.name }} 的积分流水（余额 {{ logsMember?.balance }}）</div>
    <div v-if="logsMeta" class="popup-meta">
      累计排名 {{ logsMeta.rank }}/{{ logsMeta.totalActive }} · 当前范围净 {{ logsMeta.rangeNet > 0 ? "+" : "" }}{{ logsMeta.rangeNet }}
    </div>
    <div class="popup-range">
      <RangeChips v-model:start="logsStart" v-model:end="logsEnd" :keys="PUBLIC_RANGE_KEYS" title="流水时间" @change="onLogsRange" />
      <button v-if="logsStart || logsEnd" class="period-all" @click="showAllTimeLogs">全部时间</button>
    </div>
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
    <van-list
      v-model:loading="logsLoading"
      v-model:error="logsListError"
      :finished="logsFinished"
      :immediate-check="false"
      error-text="加载失败，点击重试"
      finished-text="没有更多了"
      @load="loadLogs()"
    >
      <DayGroups v-model:active="logsActive" :logs="logs" by="entry">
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
      <van-empty v-if="logsFinished && !logs.length && !logsErr" description="当前范围暂无流水" :image-size="50" />
    </van-list>
    <div class="log-tip">点击流水可查看完整备注</div>
  </van-popup>

  <!-- 单条流水详情弹层 -->
  <van-popup :show="showLogDetail" position="bottom" round closeable style="max-height: 80vh" @update:show="(v: boolean) => !v && (showLogDetail = false)">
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

  <!-- 分类筛选：草稿态，确定才生效 -->
  <van-popup :show="showFilter" position="bottom" round closeable :style="{ height: '70vh' }" @update:show="(v: boolean) => !v && (showFilter = false)">
    <div class="popup-title">分类筛选</div>
    <div v-if="cats" class="filter-sheet">
      <template v-if="cats.groups.length">
        <div class="pf-label">分组</div>
        <div class="pf-chips">
          <span class="chip" :class="{ on: !filterDraft.groupId }" @click="filterDraft.groupId = ''">全部</span>
          <span v-for="g in cats.groups" :key="g.id" class="chip" :class="{ on: filterDraft.groupId === g.id }" @click="filterDraft.groupId = filterDraft.groupId === g.id ? '' : g.id">{{ g.name }}</span>
        </div>
      </template>
      <template v-if="cats.works.length">
        <div class="pf-label">工作</div>
        <div class="pf-chips">
          <span class="chip" :class="{ on: !filterDraft.workId }" @click="filterDraft.workId = ''">全部</span>
          <span v-for="w in cats.works" :key="w.id" class="chip" :class="{ on: filterDraft.workId === w.id }" @click="filterDraft.workId = filterDraft.workId === w.id ? '' : w.id">{{ w.name }}</span>
        </div>
      </template>
      <template v-if="cats.templates.length">
        <div class="pf-label">积分模板</div>
        <div class="pf-chips">
          <span class="chip" :class="{ on: !filterDraft.template }" @click="filterDraft.template = ''">全部</span>
          <span v-for="t in cats.templates" :key="t.id" class="chip" :class="{ on: filterDraft.template === t.name }" @click="filterDraft.template = filterDraft.template === t.name ? '' : t.name">{{ t.name }}</span>
        </div>
      </template>
      <template v-if="cats.slots.length">
        <div class="pf-label">时段</div>
        <div class="pf-chips">
          <span class="chip" :class="{ on: !filterDraft.slot }" @click="filterDraft.slot = ''">全部</span>
          <span v-for="s in cats.slots" :key="s.id" class="chip" :class="{ on: filterDraft.slot === s.name }" @click="filterDraft.slot = filterDraft.slot === s.name ? '' : s.name">{{ s.name }}</span>
        </div>
      </template>
    </div>
    <div class="filter-actions">
      <van-button round block plain type="default" @click="clearFilterDraft">清除</van-button>
      <van-button round block type="primary" @click="applyFilterSheet">确定</van-button>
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
.pub-head { background: linear-gradient(135deg, #1989fa, #4a9bff); color: #fff; padding: 20px 16px 16px; }
.pub-org { font-size: 20px; font-weight: 700; }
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

/* ---------- 2026 公示页重排：单一时间口径 + Tabs ---------- */
.period-bar { background: #fff; border-bottom: 1px solid #f2f3f5; padding: 2px 0 6px; }
.period-note { display: flex; align-items: center; gap: 8px; padding: 0 14px; font-size: 11px; color: #969799; }
.period-all { border: 0; background: transparent; color: #1989fa; font-size: 12px; padding: 2px 4px; }
.pub-tabs { position: sticky; top: 0; z-index: 20; display: flex; background: #fff; border-bottom: 1px solid #ebedf0; }
.pub-tabs button { flex: 1; border: 0; background: transparent; padding: 13px 0 11px; font-size: 14px; color: #646566; position: relative; }
.pub-tabs button.on { color: #1989fa; font-weight: 600; }
.pub-tabs button.on::after { content: ""; position: absolute; left: 50%; bottom: 0; transform: translateX(-50%); width: 24px; height: 3px; border-radius: 2px; background: #1989fa; }
.tab-pane { padding-top: 2px; }
.range-summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; padding: 12px; }
.rs-cell { background: #fff; border-radius: 10px; padding: 10px 6px; text-align: center; }
.rs-cell b { display: block; font-size: 18px; color: #323233; }
.rs-cell b.minus { color: #ee0a24; }
.rs-cell span { font-size: 11px; color: #969799; }
.list-toolbar { display: flex; align-items: center; gap: 8px; padding-right: 12px; }
.list-toolbar .adv-search { flex: 1; padding-left: 0; }
.filter-btn { flex: none; border: 1px solid #ebedf0; border-radius: 16px; background: #fff; color: #323233; font-size: 12px; padding: 7px 12px; }
.filter-btn.on { border-color: #1989fa; color: #1989fa; background: #e8f3ff; }
.active-filters { display: flex; gap: 6px; overflow-x: auto; padding: 0 12px 6px; scrollbar-width: none; }
.active-filters::-webkit-scrollbar { display: none; }
.rank-sort { display: flex; align-items: center; justify-content: space-between; padding: 4px 12px 8px; }
.seg { display: flex; background: #f2f3f5; border-radius: 8px; padding: 2px; }
.seg button { border: 0; background: transparent; color: #646566; font-size: 12px; padding: 5px 11px; border-radius: 6px; }
.seg button.on { background: #fff; color: #1989fa; font-weight: 600; box-shadow: 0 1px 3px rgba(0,0,0,.06); }
.order-btn { border: 0; background: transparent; color: #646566; font-size: 12px; padding: 5px 2px; }
.rank-sub { font-size: 11px; color: #969799; margin-top: 2px; }
.rank-panel { padding: 6px 10px 10px; }
.rank-panel .rank-row { padding: 9px 10px; margin-bottom: 6px; border-radius: 10px; }
.rank-panel .rank-row:last-child { margin-bottom: 0; }
.rank-panel .rank-name { font-size: 14px; }
.rank-panel .balance { font-size: 16px; }
.rank-panel .rank-no { width: 22px; font-size: 13px; }
.range-empty { margin: 0 12px 8px; padding: 9px 12px; border-radius: 8px; background: #fff7e6; color: #ad6800; font-size: 12px; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.range-empty button { border: 0; background: transparent; color: #1989fa; font-size: 12px; flex: none; }
.records-panel { padding-top: 2px; }
.records-panel .panel-head { padding: 10px 14px 4px; }
.rec-note { flex: 1; min-width: 0; font-size: 12px; color: #323233; display: flex; flex-direction: column; gap: 1px; }
.rec-desc { font-size: 11px; color: #969799; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pub-note p { margin: 0 14px 8px; font-size: 12px; color: #969799; line-height: 1.7; }
.popup-range { display: flex; align-items: center; padding-right: 12px; }
.popup-range .range-chips { flex: 1; }
.log-detail { max-height: 80vh; overflow-y: auto; -webkit-overflow-scrolling: touch; }
</style>
