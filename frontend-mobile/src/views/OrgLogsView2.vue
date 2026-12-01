<script setup lang="ts">
/**
 * 组织积分流水（全组织）
 *
 * 能力：成员/方向/状态/时段/模板/业务日筛选 + 按天折叠 + 详情快照 + 附件 + 归档/恢复/修正 + 批量操作 + CSV 导出 + 重算余额。
 * 权限：读取 org.point.log / org.point.exec；写入 org.point.log；导出 org.point.log.export；分析 org.stats.view。
 *
 * 交互约定（本次重构）：
 * - 顶栏只保留「成员 + 筛选」两个入口，其余筛选收进抽屉，避免 5 个下拉把首屏挤掉；
 * - 筛选在抽屉里先改草稿，点「查看结果」才请求，避免每点一下就清空列表；
 * - 所有已生效筛选以可删除的 chip 展示，URL 同步，返回/刷新/分享都能还原；
 * - 明确区分「按业务发生日」和「按入账日」：分组、日期筛选口径、天汇总三者一致；
 * - 归档流水不计入天汇总净分，列表整行弱化，避免误以为仍在余额内；
 * - 详情/修正改成「固定头 + 可滚动正文 + 固定底栏」，底栏按钮不会再被内容顶出屏幕；
 * - 操作完成后原地更新行/原地重拉已加载页，不拆列表、不回第一页、不丢滚动位置。
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { closeToast, showConfirmDialog, showLoadingToast, showToast } from "vant";
import { orgApi, type PointLog, type PointTemplate, type TimeSlot, type OrgMember, type PointLogQuery } from "@/api";
import { useOrgCtx } from "@app/stores/orgctx";
import PointAttaches from "@app/components/PointAttaches.vue";
import PointField from "@app/components/PointField.vue";
import DayGroups from "@app/components/DayGroups.vue";
import ArchiveReasonDialog from "@app/components/ArchiveReasonDialog.vue";
import BatchAdjustSheet from "@app/components/BatchAdjustSheet.vue";
import HighlightText from "@app/components/HighlightText.vue";
import { dayKey, logDayKey } from "@app/utils/day";
import { fmtDate } from "@app/utils/datetime";
import { createResume, hydrateList, invalidatePointCaches, saveList, trackSync } from "@app/utils/dataCache";
import { useSafeBack, usePopupBack } from "@app/composables/navigation";
import { withRefresh } from "@app/composables/latest";

const router = useRouter();
const route = useRoute();
const ctx = useOrgCtx();
const onBack = useSafeBack();

/** 设备时区：日期筛选按用户看到的自然日切分（服务端只存绝对时间戳/日期值） */
const BROWSER_TZ = (() => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  } catch {
    return "";
  }
})();

type GroupBy = "business" | "entry";
type SortOrder = "desc" | "asc";
interface FilterDraft {
  direction: "" | "plus" | "minus";
  type: "" | "active" | "archive";
  slotId: string;
  tplId: string;
  from: string;
  to: string;
  groupBy: GroupBy;
  sortOrder: SortOrder;
}

function defaultDraft(): FilterDraft {
  return { direction: "", type: "", slotId: "", tplId: "", from: "", to: "", groupBy: "business", sortOrder: "desc" };
}

/* ---------- 权限 ---------- */
/** owner/超管直接放行；否则按组织级权限键判定（与后端 canReadOrg/canWriteOrg 一致） */
const canWrite = computed(() => ctx.canManage || ctx.perm("org.point.log"));
const canRead = computed(() => canWrite.value || ctx.perm("org.point.exec"));
const canExport = computed(() => ctx.canManage || ctx.perm("org.point.log.export"));
const canAnalyze = computed(() => ctx.canManage || ctx.perm("org.stats.view"));

/* ---------- 列表状态 ---------- */
/** 每页条数：20 太小，翻 6 页才 120 条；50 条在移动端请求/渲染都可接受，后端上限 100 */
const PAGE_SIZE = 50;
/** 缓存进度重放最多补齐的页数 */
const RESUME_MAX_PAGES = 20;
/** 启动时/缓存恢复的补页上限；refreshInPlace 会按当前已加载页抬高，避免把进度截断 */
let resumeMaxPages = RESUME_MAX_PAGES;
const list = ref<PointLog[]>([]);
const page = ref(1);
const total = ref(0);
/** 初始即 loading：阻止触底加载在入参应用/组织就绪前抢跑 */
const loading = ref(true);
const finished = ref(false);
const refreshing = ref(false);
/** 加载失败信息：列表为空时展示错误空态，有缓存时展示顶部重试条（不再假装“没有数据”） */
const error = ref("");
/** 打开详情/操作弹层前的滚动位置：弹层关闭后回到原处（原地刷新期间列表不被拆掉） */
const operationScrollY = ref(0);
/** 组件已卸载：刷新/滚动恢复的延迟回调不再操作页面 */
let disposed = false;
function captureScroll() {
  operationScrollY.value = window.scrollY;
}
/** 弹层关闭动画/body 解锁可能晚于刷新完成，分几次恢复，避免被浏览器/弹层带回顶部 */
function scrollToY(y: number) {
  if (disposed || !Number.isFinite(y) || y <= 0) return;
  const run = () => {
    if (disposed) return;
    if (Math.abs(window.scrollY - y) > 2) window.scrollTo(0, y);
  };
  requestAnimationFrame(run);
  window.setTimeout(run, 60);
  window.setTimeout(run, 320);
}
function retryWithScroll() {
  captureScroll();
  if (list.value.length) void refreshInPlace();
  else void reload();
}
const hadCache = ref(false);
/** 进度重放（缓冲式）：重拉数据先攒缓冲不碰列表，补齐到缓存原进度后一次性覆盖，避免缩回第一页的闪烁 */
const resume = createResume<PointLog>();
/** 流水列表缓存键：v2 = 50 条/页。旧 20 条/页的页码语义不同，不能混用 */
function logsCacheKey() {
  return ctx.orgId ? `ologs:v2:${ctx.orgId}` : "";
}

/* ---------- 已生效筛选 ---------- */
const qMemberId = ref("");
const qMemberName = ref("");
const qSlotId = ref("");
const qTplId = ref("");
const qDirection = ref<"" | "plus" | "minus">("");
const qType = ref<"" | "active" | "archive">("");
const dateFrom = ref("");
const dateTo = ref("");
/** 分组口径：business=业务发生日（默认）/ entry=入账日。分组、日期筛选口径保持一致 */
const groupBy = ref<GroupBy>("business");
const sortOrder = ref<SortOrder>("desc");

const hasFilter = computed(
  () => !!(qMemberId.value || qSlotId.value || qTplId.value || qDirection.value || qType.value || dateFrom.value || dateTo.value)
);
const filterCount = computed(() => {
  let n = 0;
  if (qDirection.value) n++;
  if (qType.value) n++;
  if (qSlotId.value) n++;
  if (qTplId.value) n++;
  if (dateFrom.value || dateTo.value) n++;
  return n;
});
const isDefaultView = computed(
  () => !hasFilter.value && groupBy.value === "business" && sortOrder.value === "desc"
);

/* ---------- 筛选抽屉草稿 ---------- */
const showFilter = ref(false);
const draft = ref<FilterDraft>(defaultDraft());

function openFilter() {
  draft.value = {
    direction: qDirection.value,
    type: qType.value,
    slotId: qSlotId.value,
    tplId: qTplId.value,
    from: dateFrom.value,
    to: dateTo.value,
    groupBy: groupBy.value,
    sortOrder: sortOrder.value,
  };
  showFilter.value = true;
}

function applyDraft() {
  qDirection.value = draft.value.direction;
  qType.value = draft.value.type;
  qSlotId.value = draft.value.slotId;
  qTplId.value = draft.value.tplId;
  dateFrom.value = draft.value.from;
  dateTo.value = draft.value.to;
  groupBy.value = draft.value.groupBy;
  sortOrder.value = draft.value.sortOrder;
  showFilter.value = false;
  dropBatchForFilterChange();
  void reload();
  syncUrl();
}

function resetDraft() {
  draft.value = defaultDraft();
}

/* ---------- 选项 ---------- */
const activeSlots = ref<TimeSlot[]>([]);
const archivedSlots = ref<TimeSlot[]>([]);
const activeTpls = ref<PointTemplate[]>([]);
const archivedTpls = ref<PointTemplate[]>([]);

async function loadOpts() {
  if (!ctx.orgId) return;
  const base = { page: 1, pageSize: 100 };
  const [sa, sr, ta, tr] = await Promise.all([
    orgApi.listTimeSlots(ctx.orgId, { ...base, active: true }).catch(() => null),
    orgApi.listTimeSlots(ctx.orgId, { ...base, active: false }).catch(() => null),
    orgApi.listTemplates(ctx.orgId, { ...base, active: true }).catch(() => null),
    orgApi.listTemplates(ctx.orgId, { ...base, active: false }).catch(() => null),
  ]);
  activeSlots.value = sa?.list ?? [];
  archivedSlots.value = sr?.list ?? [];
  activeTpls.value = ta?.list ?? [];
  archivedTpls.value = tr?.list ?? [];
}

/** 时段 chip 列表（含已归档，历史流水仍可筛） */
const slotChips = computed(() => [
  { id: "", name: "全部时段", archived: false },
  ...activeSlots.value.map((s) => ({ id: s.id, name: s.name, archived: false })),
  ...archivedSlots.value.map((s) => ({ id: s.id, name: s.name, archived: true })),
]);
const tplChips = computed(() => [
  { id: "", name: "全部模板", archived: false },
  ...activeTpls.value.map((t) => ({ id: t.id, name: t.name, archived: false })),
  ...archivedTpls.value.map((t) => ({ id: t.id, name: t.name, archived: true })),
]);

/* ---------- 成员选择 ---------- */
const showMemberPick = ref(false);
const memberKw = ref("");
const memberOpts = ref<OrgMember[]>([]);
const memberLoading = ref(false);
let memberSeq = 0;
let memberTimer: ReturnType<typeof setTimeout> | undefined;

async function fetchMembers(initial = false) {
  if (!ctx.orgId) return;
  const seq = ++memberSeq;
  memberLoading.value = true;
  try {
    const d = await orgApi
      .listUsers(ctx.orgId, { page: 1, pageSize: 50, q: memberKw.value.trim() || undefined, active: "all" })
      .catch(() => null);
    if (seq !== memberSeq) return;
    memberOpts.value = d?.list ?? [];
  } finally {
    if (seq === memberSeq) {
      memberLoading.value = false;
      // 首次打开时给用户一个“列表确实为空”的兜底提示（搜索无结果另有文案）
      if (initial && !memberOpts.value.length) memberKw.value = "";
    }
  }
}

function openMemberPick() {
  showMemberPick.value = true;
  memberKw.value = "";
  memberOpts.value = [];
  void fetchMembers(true);
}

function onMemberSearch() {
  clearTimeout(memberTimer);
  memberTimer = setTimeout(() => void fetchMembers(false), 260);
}

function pickMember(m: OrgMember | null) {
  const changed = (m?.id ?? "") !== qMemberId.value;
  qMemberId.value = m?.id ?? "";
  qMemberName.value = m?.name ?? "";
  showMemberPick.value = false;
  if (!changed) return;
  dropBatchForFilterChange();
  void reload();
  syncUrl();
}

function clearMember() {
  if (!qMemberId.value) return;
  qMemberId.value = "";
  qMemberName.value = "";
  dropBatchForFilterChange();
  void reload();
  syncUrl();
}

/* ---------- 快捷跳转入参（成员管理页「流水」按钮带参进入） ----------
   /org-logs?member=<id>&memberName=<名>&type=archive|active&direction=plus|minus&start=&end=&slot=&tpl=&group=entry|business&order=asc|desc */
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function routeQueryStrings(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ["member", "memberName", "type", "direction", "slot", "tpl", "start", "end", "group", "order"]) {
    const v = route.query[k];
    if (typeof v === "string" && v) out[k] = v;
  }
  return out;
}

function applyRouteQuery() {
  const q = route.query;
  qMemberId.value = typeof q.member === "string" ? q.member : "";
  qMemberName.value =
    typeof q.memberName === "string" && q.memberName ? q.memberName : qMemberId.value ? "指定成员" : "";
  qType.value = q.type === "archive" || q.type === "active" ? q.type : "";
  qDirection.value = q.direction === "plus" || q.direction === "minus" ? q.direction : "";
  qSlotId.value = typeof q.slot === "string" ? q.slot : "";
  qTplId.value = typeof q.tpl === "string" ? q.tpl : "";
  dateFrom.value = typeof q.start === "string" && DATE_RE.test(q.start) ? q.start : "";
  dateTo.value = typeof q.end === "string" && DATE_RE.test(q.end) ? q.end : "";
  groupBy.value = q.group === "entry" ? "entry" : "business";
  sortOrder.value = q.order === "asc" ? "asc" : "desc";
}

/** 当前筛选 → URL 查询串（去掉默认值，链接更短） */
function stateQuery(): Record<string, string> {
  const q: Record<string, string> = {};
  if (qMemberId.value) {
    q.member = qMemberId.value;
    // 「指定成员」只是深链缺名字时的占位，不回写进 URL
    if (qMemberName.value && qMemberName.value !== "指定成员") q.memberName = qMemberName.value;
  }
  if (qType.value) q.type = qType.value;
  if (qDirection.value) q.direction = qDirection.value;
  if (qSlotId.value) q.slot = qSlotId.value;
  if (qTplId.value) q.tpl = qTplId.value;
  if (dateFrom.value) q.start = dateFrom.value;
  if (dateTo.value) q.end = dateTo.value;
  if (groupBy.value !== "business") q.group = groupBy.value;
  if (sortOrder.value !== "desc") q.order = sortOrder.value;
  return q;
}

function sameQuery(a: Record<string, string>, b: Record<string, string>) {
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  if (ka.length !== kb.length || ka.some((k, i) => k !== kb[i])) return false;
  return ka.every((k) => a[k] === b[k]);
}

/** 筛选变更后同步 URL（replace，不产生历史），返回/刷新/分享都能还原筛选 */
function syncUrl() {
  const q = stateQuery();
  if (sameQuery(q, routeQueryStrings())) return;
  void router.replace({ path: route.path, query: q }).catch(() => {});
}

// setup 阶段同步应用（早于任何子组件触发的自动加载），保证带参进入时首次请求就带筛选
applyRouteQuery();

// 组件被复用（同路由仅 query 变化）时重新应用；URL 已是当前筛选（自己 replace 的）则忽略，避免重复请求
watch(
  () => route.fullPath,
  () => {
    if (route.name !== "orgLogs") return;
    if (sameQuery(routeQueryStrings(), stateQuery())) return;
    applyRouteQuery();
    void reload();
  }
);

/* ---------- 列表加载（带请求代数守卫） ---------- */
/** 追加去重：同毫秒排序/边界重复时不会出现重复 key */
function appendUniqueLogs(prev: PointLog[], next: PointLog[]) {
  const seen = new Set(prev.map((l) => l.id));
  return [...prev, ...next.filter((l) => !seen.has(l.id))];
}
function dedupeLogs(items: PointLog[]) {
  const seen = new Set<string>();
  return items.filter((l) => (seen.has(l.id) ? false : (seen.add(l.id), true)));
}
let reqSeq = 0;
async function loadPage() {
  const seq = ++reqSeq;
  if (!ctx.orgId || !canRead.value) {
    if (seq === reqSeq) {
      loading.value = false;
      finished.value = true;
    }
    return;
  }
  const curPage = page.value;
  loading.value = true;
  error.value = "";
  try {
    const d = await trackSync(() => orgApi.listPointLogs(ctx.orgId, { ...query(), page: curPage, pageSize: PAGE_SIZE }));
    if (seq !== reqSeq) return; // 过期响应：期间已发生筛选切换/刷新，丢弃
    total.value = d.total;
    if (resume.active) {
      // 缓冲式重放：补齐到原进度前不触碰列表
      const r = resume.push(d.list, d.total, PAGE_SIZE, curPage, resumeMaxPages);
      finished.value = r.finished;
      page.value = r.page;
      if (r.go) {
        if (isDefaultView.value && ctx.orgId) saveList(logsCacheKey(), r.list, total.value, false, r.page);
        await loadPage();
        return;
      }
      list.value = dedupeLogs(resume.take());
      syncExpanded(true);
    } else {
      list.value = curPage === 1 ? d.list : appendUniqueLogs(list.value, d.list);
      if (list.value.length >= d.total || d.list.length < PAGE_SIZE) finished.value = true;
      else page.value = curPage + 1;
      syncExpanded(curPage === 1); // 首页按偏好全展开；续页只补新出现的天
    }
    if (isDefaultView.value && ctx.orgId) saveList(logsCacheKey(), list.value, total.value, finished.value, page.value);
    hadCache.value = false;
  } catch (e) {
    if (seq !== reqSeq) return;
    resume.abort();
    error.value = e instanceof Error ? e.message : "加载失败";
    // 不置 finished：否则底部重试/继续加载会一起失效，错误态会假装“已全部加载”
    if (hadCache.value) showToast("刷新失败，当前为缓存数据");
  } finally {
    if (seq === reqSeq) {
      loading.value = false;
      // 渲染完成后如果 sentinel 仍可见（内容还没填满视口），继续补一页；
      // 连续补页由 sentinelVisible/loading 守卫，不会无限递归。
      window.setTimeout(() => {
        if (!loading.value && !finished.value && !error.value) maybeFill();
      }, 100);
    }
  }
}

function query(): PointLogQuery & { order: SortOrder } {
  // 日期筛选口径跟随分组：按业务日看，就按业务日筛（logDate 为空时后端回退 createdAt）
  const dateField = groupBy.value === "business" ? "logDate" : "createdAt";
  return {
    ...(qMemberId.value && { orgMemberId: qMemberId.value }),
    ...(qSlotId.value && { timeSlotId: qSlotId.value }),
    ...(qTplId.value && { templateId: qTplId.value }),
    ...(qDirection.value && { direction: qDirection.value }),
    ...(qType.value && { type: qType.value }),
    ...(dateFrom.value && { startDate: dateFrom.value }),
    ...(dateTo.value && { endDate: dateTo.value }),
    ...((dateFrom.value || dateTo.value) && { dateField }),
    ...((dateFrom.value || dateTo.value) && BROWSER_TZ && { tz: BROWSER_TZ }),
    order: sortOrder.value,
  };
}

function reload() {
  resume.abort(); // 用户主动筛选/刷新：放弃重放缓冲，直接覆盖模式
  reqSeq++; // 使所有在途请求过期
  page.value = 1;
  finished.value = false;
  list.value = [];
  logGroupsActive.value = [];
  error.value = "";
  operationScrollY.value = 0;
  clearBatchSelection();
  return loadPage();
}

/** 触底自动加载 / 手动「加载更多」共用：避免并发重复请求 */
/* ---------- 自动加载（IntersectionObserver + 兜底） ---------- */
const ioSupported = typeof window !== "undefined" && "IntersectionObserver" in window;
const sentinelRef = ref<HTMLElement | null>(null);
/** sentinel 当前是否在预加载范围内（IO 回调维护；补页后据此判断是否继续填满视口） */
const sentinelVisible = ref(false);
let io: IntersectionObserver | null = null;

/** 批量模式下暂停自动加载：避免用户勾选时列表在脚下变长；全部天收起时也不自动拉（没有可见行） */
function autoLoadAllowed() {
  return !batchMode.value && logGroupsActive.value.length > 0;
}

/** 显式加载（兜底按钮）：force=true 允许“全部天收起”时也加载，但仍不在批量模式下拉 */
function requestMore(force = false) {
  if (loading.value || finished.value || error.value || !list.value.length || batchMode.value) return;
  if (!force && !autoLoadAllowed()) return;
  void loadPage();
}

/** 自动补页：sentinel 在预加载范围内、且当前不是批量/全部收起/加载中/错误/已到底 */
function maybeFill() {
  if (loading.value || finished.value || error.value || !list.value.length) return;
  if (!autoLoadAllowed() || !sentinelVisible.value) return;
  void loadPage();
}

/** 无 IntersectionObserver 时的滚动兜底（每 240px 预加载） */
function nearBottom(threshold = 240) {
  return window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - threshold;
}
function onWindowScroll() {
  if (ioSupported) return; // 有 IO 时由 sentinel 驱动，避免双通道重复请求
  if (loading.value || finished.value || error.value || !list.value.length || batchMode.value) return;
  if (!autoLoadAllowed()) return;
  if (nearBottom()) void loadPage();
}

// sentinel 在“骨架→列表”切换时才会挂载，用 watch 绑定/解绑
watch(
  sentinelRef,
  (el) => {
    io?.disconnect();
    io = null;
    sentinelVisible.value = false;
    if (!el || !ioSupported) return;
    io = new IntersectionObserver(
      (entries) => {
        sentinelVisible.value = entries.some((e) => e.isIntersecting);
        if (sentinelVisible.value) maybeFill();
      },
      { root: null, rootMargin: "0px 0px 600px 0px", threshold: 0 }
    );
    io.observe(el);
  },
  { flush: "post" }
);

/**
 * 原地刷新：保留当前滚动位置、已加载页数和展开的天。
 * 用于「下拉刷新 / 错误重试 / 批量修正·恢复 / 行被移出筛选后的重同步」——
 * 这些场景用户不希望被拉回第一页（旧实现 reload() 清空列表 → 骨架 → 回顶）。
 * 数据仍从服务端重拉，避免本地拼状态与服务端不一致；只是重拉期间不拆列表。
 */
async function refreshInPlace() {
  if (!ctx.orgId || !canRead.value) return;
  // 当前已加载到第几页：finished 时 page 是最后一页，否则 page 是“下一页”
  // 以“已加载行数”反推页数，而不是 page.value：重放中途失败时 page 可能已推进，
  // 用 page 会把列表裁短。refreshInPlace 也提高补页上限，避免 >20 页时截断已加载进度。
  const target = Math.max(1, Math.ceil(list.value.length / PAGE_SIZE));
  const y = operationScrollY.value || window.scrollY;
  resume.abort();
  resumeMaxPages = Math.max(RESUME_MAX_PAGES, target);
  resume.start(target);
  reqSeq++;
  page.value = 1;
  finished.value = false;
  error.value = "";
  await loadPage();
  if (disposed) return;
  // 批量模式下刷新/重试保留仍然存在的勾选；非批量才清空
  if (batchMode.value) {
    const ids = new Set(list.value.map((l) => l.id));
    batchSel.value = batchSel.value.filter((id) => ids.has(id));
    for (const id of [...batchSelMap.value.keys()]) if (!ids.has(id)) batchSelMap.value.delete(id);
  } else {
    clearBatchSelection();
  }
  await nextTick();
  if (!error.value) scrollToY(y);
}

function onRefresh() {
  captureScroll();
  navigator.vibrate?.(10);
  void withRefresh(refreshing, async () => {
    await refreshInPlace();
  });
}

/* ---------- 按天折叠（默认全展开，不需要逐天点开） ---------- */
const logGroupsActive = ref<string[]>([]);
/** 用户手动收起的天（按组织持久化）；不在集合里的天默认展开 */
const foldedDays = ref<Set<string>>(new Set());
const FOLD_PREFIX = "m:ologs:fold:";
function foldStorageKey() {
  return ctx.orgId ? `${FOLD_PREFIX}${ctx.orgId}` : "";
}
function loadFoldPrefs() {
  if (!ctx.orgId) return;
  try {
    const raw = localStorage.getItem(foldStorageKey());
    const arr = raw ? (JSON.parse(raw) as unknown) : [];
    foldedDays.value = new Set(
      Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string").slice(0, 200) : []
    );
  } catch {
    foldedDays.value = new Set();
  }
}
function saveFoldPrefs() {
  if (!ctx.orgId) return;
  try {
    localStorage.setItem(foldStorageKey(), JSON.stringify([...foldedDays.value].slice(0, 200)));
  } catch {
    /* 隐私模式/写满：忽略 */
  }
}

/** 当前已加载流水涉及的所有天（升序 key，仅用于展开集合，不决定展示顺序） */
const groupKeys = computed(() => {
  const keyOf = (l: PointLog) => (groupBy.value === "entry" ? dayKey(l.createdAt) : logDayKey(l));
  return [...new Set(list.value.map(keyOf))].sort();
});
const allDaysExpanded = computed(
  () => groupKeys.value.length > 0 && groupKeys.value.every((k) => logGroupsActive.value.includes(k))
);

/**
 * 同步展开集合。
 * reset=true：按用户偏好重算（默认全部展开）；
 * reset=false：续页只“补上新出现的天”，不改变用户已手动收起的天。
 */
function syncExpanded(reset: boolean) {
  const keys = groupKeys.value;
  if (!keys.length) {
    logGroupsActive.value = [];
    return;
  }
  if (reset) {
    logGroupsActive.value = keys.filter((k) => !foldedDays.value.has(k));
    return;
  }
  const set = new Set(logGroupsActive.value.filter((k) => keys.includes(k)));
  for (const k of keys) if (!foldedDays.value.has(k)) set.add(k);
  logGroupsActive.value = [...set];
}

/** 用户点了某天的折叠头：记录/解除收起偏好 */
function onActiveChange(v: string[]) {
  const next = new Set(v);
  const folded = new Set(foldedDays.value);
  for (const k of groupKeys.value) {
    if (next.has(k)) folded.delete(k);
    else folded.add(k);
  }
  foldedDays.value = folded;
  logGroupsActive.value = v;
  saveFoldPrefs();
  // 折叠有 300ms 高度过渡：等过渡结束再判断 sentinel，避免“还在动画里”误判可见而多拉一页
  window.setTimeout(maybeFill, 380);
}

function toggleAllDays() {
  const keys = groupKeys.value;
  if (!keys.length) return;
  if (allDaysExpanded.value) {
    const folded = new Set(foldedDays.value);
    for (const k of keys) folded.add(k);
    foldedDays.value = folded;
    logGroupsActive.value = [];
  } else {
    const folded = new Set(foldedDays.value);
    for (const k of keys) folded.delete(k);
    foldedDays.value = folded;
    logGroupsActive.value = [...keys];
  }
  saveFoldPrefs();
  window.setTimeout(maybeFill, 380);
}

/* ---------- 格式化 ---------- */
function pad2(n: number) {
  return String(n).padStart(2, "0");
}
function fmtClock(iso: string) {
  const d = new Date(iso);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function fmtStamp(iso: string) {
  return new Date(iso).toLocaleString("zh-CN", { hour12: false });
}
function fmtMD(day: string) {
  const p = day.split("-");
  return p.length === 3 ? `${Number(p[1])}-${Number(p[2])}` : day;
}
function memberName(l: PointLog) {
  return l.orgMember?.name ?? l.snapshot?.memberName ?? "未知成员";
}
function logSlotName(l: PointLog) {
  return l.timeSlot?.name ?? l.snapshot?.timeSlotName ?? "";
}
function logTplName(l: PointLog) {
  return l.pointTemplate?.name ?? l.snapshot?.templateName ?? "";
}
/** 业务发生日期与入账日期不同（补记）：列表上用「发生」标签提示，避免按入账日看时误判 */
function bizDiff(l: PointLog) {
  return !!l.logDate && fmtDate(l.logDate) !== fmtDate(l.createdAt);
}
function fmtPoint(n: number) {
  return `${n > 0 ? "+" : ""}${n}`;
}

/* ---------- 日期范围 ---------- */
const showDate = ref(false);
const dateCalKey = ref(0);
const calMin = new Date(new Date().getFullYear() - 3, 0, 1);
const calMax = new Date(new Date().getFullYear() + 1, 11, 31);

function openDateCal() {
  dateCalKey.value++;
  showDate.value = true;
}
const dateDefault = computed<Date[]>(() => {
  const d = draft.value;
  if (!d.from || !d.to) return [];
  return [new Date(`${d.from}T00:00:00`), new Date(`${d.to}T00:00:00`)];
});
function onCalConfirm(dates: [Date, Date]) {
  draft.value.from = fmtDay(dates[0]);
  draft.value.to = fmtDay(dates[1]);
  showDate.value = false;
}
function clearDraftDate() {
  draft.value.from = "";
  draft.value.to = "";
}
function fmtDay(d: Date) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

const datePresets = computed(() => {
  const now = new Date();
  const today = fmtDay(now);
  const day = (offset: number) => fmtDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset));
  const monthFirst = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-01`;
  return [
    { key: "today", text: "今天", from: today, to: today },
    { key: "7d", text: "近 7 天", from: day(6), to: today },
    { key: "30d", text: "近 30 天", from: day(29), to: today },
    { key: "month", text: "本月", from: monthFirst, to: today },
  ];
});
function isPresetOn(p: { from: string; to: string }) {
  return draft.value.from === p.from && draft.value.to === p.to;
}
function applyPreset(p: { from: string; to: string }) {
  draft.value.from = p.from;
  draft.value.to = p.to;
}
const draftRangeText = computed(() => {
  const { from, to } = draft.value;
  if (!from && !to) return "全部时间";
  return `${from ? fmtMD(from) : "…"} ~ ${to ? fmtMD(to) : "…"}`;
});

/* ---------- 已生效筛选 chips ---------- */
interface ActiveChip {
  key: string;
  text: string;
  clear: () => void;
}
const activeChips = computed<ActiveChip[]>(() => {
  const chips: ActiveChip[] = [];
  if (qMemberId.value) chips.push({ key: "member", text: qMemberName.value || "指定成员", clear: clearMember });
  if (qDirection.value)
    chips.push({
      key: "direction",
      text: qDirection.value === "plus" ? "只看加分" : "只看扣分",
      clear: () => {
        qDirection.value = "";
        applyChipChange();
      },
    });
  if (qType.value)
    chips.push({
      key: "type",
      text: qType.value === "active" ? "仅流水" : "仅归档",
      clear: () => {
        qType.value = "";
        applyChipChange();
      },
    });
  if (qSlotId.value) {
    const s = [...activeSlots.value, ...archivedSlots.value].find((x) => x.id === qSlotId.value);
    chips.push({
      key: "slot",
      text: s?.name ?? "时段",
      clear: () => {
        qSlotId.value = "";
        applyChipChange();
      },
    });
  }
  if (qTplId.value) {
    const t = [...activeTpls.value, ...archivedTpls.value].find((x) => x.id === qTplId.value);
    chips.push({
      key: "tpl",
      text: t?.name ?? "模板",
      clear: () => {
        qTplId.value = "";
        applyChipChange();
      },
    });
  }
  if (dateFrom.value || dateTo.value)
    chips.push({
      key: "date",
      text: `${dateFrom.value ? fmtMD(dateFrom.value) : "…"} ~ ${dateTo.value ? fmtMD(dateTo.value) : "…"}`,
      clear: () => {
        dateFrom.value = "";
        dateTo.value = "";
        applyChipChange();
      },
    });
  // 非默认的“查看口径”也展示出来，避免改了分组/排序却看不出当前状态
  if (groupBy.value === "entry")
    chips.push({
      key: "group",
      text: "按入账日分组",
      clear: () => {
        groupBy.value = "business";
        applyChipChange();
      },
    });
  if (sortOrder.value === "asc")
    chips.push({
      key: "order",
      text: "最早在前",
      clear: () => {
        sortOrder.value = "desc";
        applyChipChange();
      },
    });
  return chips;
});
function applyChipChange() {
  dropBatchForFilterChange();
  void reload();
  syncUrl();
}

function resetAll() {
  qMemberId.value = "";
  qMemberName.value = "";
  qSlotId.value = "";
  qTplId.value = "";
  qDirection.value = "";
  qType.value = "";
  dateFrom.value = "";
  dateTo.value = "";
  groupBy.value = "business";
  sortOrder.value = "desc";
  dropBatchForFilterChange();
  void reload();
  syncUrl();
}

/* ---------- 详情 ---------- */
const showDetail = ref(false);
const detail = ref<PointLog | null>(null);
const detailLoading = ref(false);
const detailError = ref("");
let detailSeq = 0;

function openDetail(l: PointLog) {
  captureScroll();
  detail.value = l;
  detailError.value = "";
  showDetail.value = true;
  void fetchDetail(l.id);
  navigator.vibrate?.(5);
}

async function fetchDetail(id: string) {
  const seq = ++detailSeq;
  detailLoading.value = true;
  detailError.value = "";
  try {
    const d = await orgApi.getPointLog(id);
    if (seq === detailSeq && detail.value?.id === id) detail.value = d;
  } catch (e) {
    if (seq === detailSeq) detailError.value = e instanceof Error ? e.message : "详情加载失败";
  } finally {
    if (seq === detailSeq) detailLoading.value = false;
  }
}

function retryDetail() {
  const l = detail.value;
  if (l) void fetchDetail(l.id);
}

const EVENT_TEXT: Record<string, string> = { archive: "归档", restore: "恢复", correct: "修正" };
function evLabel(type: string) {
  return EVENT_TEXT[type] ?? type;
}

function goMember(l: PointLog) {
  if (!l.orgMemberId) return;
  router.push(`/members/${l.orgMemberId}`);
}

/* ---------- CSV 导出 ----------
   用 blob 请求而不是 <a href>：失败（403/网络）能给出明确提示，而不是让浏览器
   下载一张 JSON 错误页；同时避免 iOS 上直接导航到 CSV 打开空白标签页。 */
const exporting = ref(false);
async function exportCsv() {
  if (!ctx.orgId || !canExport.value || exporting.value) return;
  if (!total.value) return showToast("当前没有可导出的流水");
  exporting.value = true;
  showLoadingToast({ message: "正在导出…", forbidClick: true, duration: 0 });
  try {
    const blob = await orgApi.downloadPointLogs(ctx.orgId, query());
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `积分流水-${fmtDay(new Date())}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    closeToast();
    navigator.vibrate?.(10);
    if (total.value > 10000) showToast("最多导出 10000 条，已按前 10000 条导出");
    else showToast({ type: "success", message: `已导出 ${total.value} 条` });
  } catch (e) {
    closeToast();
    showToast(e instanceof Error ? e.message : "导出失败");
  } finally {
    exporting.value = false;
  }
}

/* ---------- 重算余额 ---------- */
const recalcing = ref(false);
async function recalcBalance() {
  if (!ctx.orgId || !canWrite.value || recalcing.value) return;
  try {
    await showConfirmDialog({
      title: "重算余额",
      message: "按积分流水重新汇总全部成员余额（Point = Σ 有效流水）。\n用于修复历史遗留的余额与流水不一致；正常使用不会漂移。\n\n确定执行？",
    });
  } catch {
    return;
  }
  recalcing.value = true;
  showLoadingToast({ message: "正在重算…", forbidClick: true, duration: 0 });
  try {
    const d = await orgApi.recalcPointBalance(ctx.orgId);
    closeToast();
    navigator.vibrate?.(15);
    if (d.fixed === 0) {
      showToast({ type: "success", message: `已扫描 ${d.scanned} 人，余额全部一致，无需修复` });
    } else {
      const lines = d.changed
        .slice(0, 8)
        .map((c) => `${c.name}: ${c.before} → ${c.after}`)
        .join("\n");
      await showConfirmDialog({
        title: `已修复 ${d.fixed} 人（共扫 ${d.scanned} 人）`,
        message: `${lines}${d.changed.length > 8 ? `\n… 等共 ${d.changed.length} 人` : ""}${d.orphanRemoved ? `\n另清理孤儿余额行 ${d.orphanRemoved} 条` : ""}`,
        showCancelButton: false,
      }).catch(() => {});
    }
  } catch (e) {
    closeToast();
    showToast(e instanceof Error ? e.message : "重算失败");
  } finally {
    recalcing.value = false;
  }
}

/* ---------- 更多操作 ---------- */
const showMore = ref(false);
/** name 是 action-sheet 的主文案，key 才是动作标识（此前把 key 当 name，界面会显示成英文 export/recalc） */
type MoreKey = "export" | "recalc" | "analyze" | "refresh";
const moreActions = computed(() => {
  const acts: { key: MoreKey; name: string; subname: string }[] = [];
  if (canExport.value) acts.push({ key: "export", name: "导出 CSV", subname: "按当前筛选导出（最多 1 万条）" });
  if (canWrite.value) acts.push({ key: "recalc", name: "重算余额", subname: "按流水修复成员余额快照" });
  if (canAnalyze.value) acts.push({ key: "analyze", name: "流水分析", subname: "查看排行、趋势与模板构成" });
  acts.push({ key: "refresh", name: "刷新数据", subname: "重新拉取当前筛选的最新数据" });
  return acts;
});
function onMoreSelect(action: { key?: string }) {
  showMore.value = false;
  if (action.key === "export") return exportCsv();
  if (action.key === "recalc") return void recalcBalance();
  if (action.key === "analyze") return void router.push("/analytics");
  if (action.key === "refresh") void onRefresh();
}

/* ---------- 批量（点行勾选；归档=统一原因；恢复/修正=逐条详解） ---------- */
const batchMode = ref(false);
const batchSel = ref<string[]>([]);
const batchSelMap = ref(new Map<string, PointLog>());
const batchBusy = ref(false);
const batchAll = computed(() => list.value.length > 0 && list.value.every((l) => batchSel.value.includes(l.id)));
const selectedLogs = computed(() => [...batchSelMap.value.values()]);
const batchActiveLogs = computed(() => selectedLogs.value.filter((l) => l.active));
const batchArchivedLogs = computed(() => selectedLogs.value.filter((l) => !l.active));
const batchNet = computed(() => batchActiveLogs.value.reduce((s, l) => s + Number(l.point || 0), 0));

function toggleBatch() {
  if (!canWrite.value) return;
  batchMode.value = !batchMode.value;
  clearBatchSelection();
  navigator.vibrate?.(8);
  if (!batchMode.value) window.setTimeout(maybeFill, 80);
}
function clearBatchSelection() {
  batchSel.value = [];
  batchSelMap.value = new Map();
}
/** 当前筛选下这条流水是否还应出现在列表里（用于操作后原地增删，避免整页重拉） */
function rowMatchesFilter(l: PointLog) {
  if (qMemberId.value && l.orgMemberId !== qMemberId.value) return false;
  if (qSlotId.value && l.timeSlot?.id !== qSlotId.value) return false;
  if (qTplId.value && l.pointTemplate?.id !== qTplId.value) return false;
  if (qDirection.value === "plus" && !(Number(l.point) > 0)) return false;
  if (qDirection.value === "minus" && !(Number(l.point) < 0)) return false;
  if (qType.value === "active" && !l.active) return false;
  if (qType.value === "archive" && l.active) return false;
  if (dateFrom.value || dateTo.value) {
    const day = groupBy.value === "business" ? fmtDate(l.logDate ?? l.createdAt) : fmtDate(l.createdAt);
    if (dateFrom.value && day < dateFrom.value) return false;
    if (dateTo.value && day > dateTo.value) return false;
  }
  return true;
}

/**
 * 服务端返回的流水落到当前列表：
 * - 仍符合筛选 → 原位替换（归档行立即变灰、修正后分值/分组立即更新）；
 * - 已不符合（如“仅流水”里归档、扣分改加分）→ 直接移除并修正总数。
 * 这样单条操作不需要重拉整页，也就不会回第一页/丢滚动。
 */
function applyServerLog(log: PointLog): "patched" | "removed" | "missing" {
  const i = list.value.findIndex((x) => x.id === log.id);
  if (i < 0) return "missing";
  if (!rowMatchesFilter(log)) {
    list.value.splice(i, 1);
    total.value = Math.max(0, total.value - 1);
    if (list.value.length >= total.value) finished.value = true;
    syncExpanded(false);
    return "removed";
  }
  list.value.splice(i, 1, { ...list.value[i], ...log });
  if (list.value.length >= total.value) finished.value = true;
  syncExpanded(false);
  return "patched";
}

/** 筛选条件变化后，已勾选的流水可能已不在结果里：退出批量模式，避免对看不见的行执行操作 */
function dropBatchForFilterChange() {
  if (!batchMode.value || !batchSel.value.length) return;
  clearBatchSelection();
  batchMode.value = false;
  showToast("筛选条件已变化，已退出批量选择");
}
function toggleBatchRow(l: PointLog) {
  const i = batchSel.value.indexOf(l.id);
  if (i >= 0) {
    batchSel.value.splice(i, 1);
    batchSelMap.value.delete(l.id);
  } else {
    batchSel.value.push(l.id);
    batchSelMap.value.set(l.id, l);
  }
  navigator.vibrate?.(8);
}
function toggleBatchAll() {
  if (batchAll.value) clearBatchSelection();
  else {
    batchSel.value = list.value.map((l) => l.id);
    batchSelMap.value = new Map(list.value.map((l) => [l.id, l]));
  }
  navigator.vibrate?.(8);
}

const batchDlg = ref<{ show: boolean; ids: string[] }>({ show: false, ids: [] });
const batchDlgMessage = computed(() => `归档所选 ${batchDlg.value.ids.length} 条流水？归档后不计入余额。`);

function requestBatchArchive() {
  if (!canWrite.value) return;
  captureScroll();
  const logs = batchActiveLogs.value;
  if (!logs.length) return showToast("所选没有可归档的在用流水");
  batchDlg.value = { show: true, ids: logs.map((l) => l.id) };
}

async function confirmBatch(reason: string) {
  if (batchBusy.value) return;
  const { ids } = batchDlg.value;
  if (!ids.length) return;
  batchBusy.value = true;
  try {
    const r = await orgApi.batchArchivePointLog(ids, false, reason);
    navigator.vibrate?.(15);
    if (r.failCount) showToast({ type: "warning", message: `成功 ${r.okCount} · 失败 ${r.failCount}` });
    else showToast({ type: "success", message: `已归档 ${r.okCount} 条` });
    batchDlg.value.show = false;
    batchMode.value = false;
    // 只把接口确认成功的行标记为已归档；失败项保持原样，不需要整页重拉
    const okIds = new Set(r.results.filter((x) => x.ok).map((x) => x.id));
    let removed = false;
    for (const row of [...list.value]) {
      if (!okIds.has(row.id)) continue;
      if (applyServerLog({ ...row, active: false, archiveReason: reason }) === "removed") removed = true;
    }
    clearBatchSelection();
    invalidatePointCaches(ctx.orgId);
    // 批量归档把行移出当前筛选（如“仅流水”）时重拉当前进度，修正分页偏移
    if (removed) void refreshInPlace();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  } finally {
    batchBusy.value = false;
  }
}

const showBatchAdjust = ref(false);
const batchAdjustMode = ref<"restore" | "correct">("restore");
const batchAdjustLogs = ref<PointLog[]>([]);
function openBatchAdjust(mode: "restore" | "correct") {
  if (!canWrite.value) return;
  captureScroll();
  const logs = mode === "correct" ? batchActiveLogs.value : batchArchivedLogs.value;
  if (!logs.length) {
    return showToast(mode === "correct" ? "所选没有可修正的流水" : "所选没有可恢复的已归档流水");
  }
  batchAdjustLogs.value = logs;
  batchAdjustMode.value = mode;
  showBatchAdjust.value = true;
}
function onBatchAdjusted() {
  batchMode.value = false;
  clearBatchSelection();
  invalidatePointCaches(ctx.orgId);
  void refreshInPlace();
}

/* ---------- 单条归档/恢复 ---------- */
const archTarget = ref<PointLog | null>(null);
const showArchReason = ref(false);
const archMode = ref<"archive" | "restore">("archive");
const archiving = ref(false);
function archMsg(l: PointLog) {
  return archMode.value === "restore"
    ? `恢复「${memberName(l)}」的 ${fmtPoint(l.point)} 分记录？恢复原因将作为该得分的最新备注。`
    : `归档「${memberName(l)}」的 ${fmtPoint(l.point)} 分记录？归档后不计入余额。`;
}
function toggleArchive(l: PointLog) {
  if (!canWrite.value) return;
  if (!showDetail.value) captureScroll();
  archTarget.value = l;
  archMode.value = l.active ? "archive" : "restore";
  showArchReason.value = true;
}
async function confirmArchive(reason: string) {
  const l = archTarget.value;
  if (!l || archiving.value) return;
  const restore = archMode.value === "restore";
  archiving.value = true;
  try {
    const r = await orgApi.archivePointLog(l.id, restore, reason);
    navigator.vibrate?.(15);
    showToast({ type: "success", message: restore ? "已恢复" : "已归档" });
    // 服务端返回最新 log：原位替换/移除当前行，不重拉列表
    const applied = applyServerLog(r.log);
    if (detail.value?.id === l.id) {
      detail.value = r.log;
      void fetchDetail(l.id);
    }
    invalidatePointCaches(ctx.orgId);
    // 行被移出当前筛选 → 分页偏移会变，原地重拉已加载页（保留滚动）避免漏行
    if (applied === "removed") void refreshInPlace();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  } finally {
    archiving.value = false;
  }
}

/* ---------- 单条修正/恢复（可更正分值/模板/时段/日期/备注；完整留痕） ---------- */
const showAdjust = ref(false);
const adjustMode = ref<"correct" | "restore">("correct");
const adjustLog = ref<PointLog | null>(null);
const adjustPoint = ref(0);
/** "" = 保持当前模板（不提交 pointTemplateId，避免把已归档模板重新提交被后端拒绝） */
const adjustTplId = ref("");
const adjustSlotId = ref("");
const adjustLogDate = ref("");
const adjustNote = ref("");
const adjustReason = ref("");
const adjusting = ref(false);

const showAdjustCal = ref(false);
const adjustCalKey = ref(0);
const adjustCalMin = new Date(new Date().getFullYear() - 5, 0, 1);
const adjustCalMax = new Date(new Date().getFullYear() + 1, 11, 31);
const adjustCalDefault = computed<Date[]>(() => (adjustLogDate.value ? [new Date(`${adjustLogDate.value}T00:00:00`)] : []));

/** 选择固定分模板时自动对齐分值，避免“选了模板却被后端以分值不一致拒绝” */
function pickAdjustTpl(t: PointTemplate) {
  adjustTplId.value = t.id;
  if (t.minPoint == null && t.maxPoint == null && t.point !== 0) adjustPoint.value = t.point;
}

function openAdjustCal() {
  adjustCalKey.value++;
  showAdjustCal.value = true;
}
function onAdjustDateConfirm(d: Date | Date[]) {
  adjustLogDate.value = fmtDay(d as Date);
  showAdjustCal.value = false;
}

function openAdjust(l: PointLog) {
  if (!showDetail.value) captureScroll();
  const d = detail.value?.id === l.id ? detail.value : l;
  adjustMode.value = d.active ? "correct" : "restore";
  adjustLog.value = d;
  adjustPoint.value = d.point;
  adjustTplId.value = "";
  adjustSlotId.value = "";
  adjustLogDate.value = d.logDate ? fmtDate(d.logDate) : "";
  adjustNote.value = d.note ?? "";
  adjustReason.value = "";
  showDetail.value = false;
  showAdjust.value = true;
  navigator.vibrate?.(8);
}

const adjustOriginalTpl = computed(() => {
  const l = adjustLog.value;
  return l?.pointTemplate?.name ?? l?.snapshot?.templateName ?? "未关联";
});
const adjustOriginalSlot = computed(() => {
  const l = adjustLog.value;
  return l?.timeSlot?.name ?? l?.snapshot?.timeSlotName ?? "未关联";
});

type Overrides = { point?: number; pointTemplateId?: string; timeSlotId?: string; note?: string; logDate?: string };
/** 只提交真正改动的字段：不制造“打开又关闭就多一条修正记录”的假变更 */
function buildOverrides(): Overrides {
  const l = adjustLog.value;
  if (!l) return {};
  const o: Overrides = {};
  if (Number.isFinite(adjustPoint.value) && adjustPoint.value !== l.point) o.point = adjustPoint.value;
  if (adjustTplId.value && adjustTplId.value !== (l.pointTemplate?.id ?? "")) o.pointTemplateId = adjustTplId.value;
  if (adjustSlotId.value && adjustSlotId.value !== (l.timeSlot?.id ?? "")) o.timeSlotId = adjustSlotId.value;
  const note = adjustNote.value.trim();
  if (note && note !== (l.note ?? "")) o.note = note;
  const origDate = l.logDate ? fmtDate(l.logDate) : "";
  if (adjustLogDate.value && adjustLogDate.value !== origDate) o.logDate = adjustLogDate.value;
  return o;
}

const adjustDirty = computed(() => Object.keys(buildOverrides()).length > 0 || !!adjustReason.value.trim());

/** 没有实际改动（修正）或没填恢复原因时，确认按钮不可点，避免“提交成功但什么都没变” */
const canSubmitAdjust = computed(() =>
  adjustMode.value === "restore" ? !!adjustReason.value.trim() : adjustDiff.value.length > 0
);

const adjustDiff = computed(() => {
  const l = adjustLog.value;
  if (!l) return [];
  const o = buildOverrides();
  const parts: string[] = [];
  if (o.point !== undefined) parts.push(`分值 ${fmtPoint(l.point)} → ${fmtPoint(o.point)}`);
  if (o.pointTemplateId) {
    const t = activeTpls.value.find((x) => x.id === o.pointTemplateId);
    parts.push(`模板 ${adjustOriginalTpl.value} → ${t?.name ?? "新模板"}`);
  }
  if (o.timeSlotId) {
    const s = activeSlots.value.find((x) => x.id === o.timeSlotId);
    parts.push(`时段 ${adjustOriginalSlot.value} → ${s?.name ?? "新时段"}`);
  }
  if (o.logDate) parts.push(`发生日期 ${l.logDate ? fmtDate(l.logDate) : "未填"} → ${o.logDate}`);
  if (o.note) parts.push("备注已修改");
  return parts;
});

/** 与后端 applyPointLogChange 一致：固定分模板要求分值一致，区间模板校验上下限（0 分不受限） */
function validateAdjust(): string {
  if (!Number.isFinite(adjustPoint.value)) return "请输入有效分值";
  if (adjustTplId.value) {
    const t = activeTpls.value.find((x) => x.id === adjustTplId.value);
    if (!t) return "积分模板不存在";
    if (adjustPoint.value !== 0) {
      if (t.minPoint == null && t.maxPoint == null) {
        if (adjustPoint.value !== t.point) return `模板「${t.name}」为固定分模板（${t.point} 分），分值需与之一致`;
      } else {
        if (t.minPoint != null && adjustPoint.value < t.minPoint) return `分值需不低于 ${t.minPoint}`;
        if (t.maxPoint != null && adjustPoint.value > t.maxPoint) return `分值需不超过 ${t.maxPoint}`;
      }
    }
  }
  if (adjustLogDate.value && !DATE_RE.test(adjustLogDate.value)) return "发生日期格式非法";
  return "";
}

function requestCloseAdjust() {
  if (adjusting.value) return;
  if (!adjustDirty.value) {
    showAdjust.value = false;
    return;
  }
  void showConfirmDialog({ title: "放弃修改？", message: "当前修正内容尚未保存，关闭后将丢失。" })
    .then(() => {
      showAdjust.value = false;
    })
    .catch(() => {});
}

async function doAdjust() {
  const l = adjustLog.value;
  if (!l || adjusting.value) return;
  const reason = adjustReason.value.trim();
  const overrides = buildOverrides();
  if (adjustMode.value === "restore" && !reason) return showToast("恢复原因必填");
  if (adjustMode.value === "correct" && !Object.keys(overrides).length) return showToast("没有需要修改的内容");
  const invalid = validateAdjust();
  if (invalid) return showToast(invalid);
  adjusting.value = true;
  try {
    const r = await orgApi.archivePointLog(l.id, true, reason || undefined, overrides);
    navigator.vibrate?.(15);
    showToast({ type: "success", message: adjustMode.value === "correct" ? "已修正" : "已恢复" });
    adjustLog.value = null;
    showAdjust.value = false;
    const applied = applyServerLog(r.log);
    if (detail.value?.id === l.id) detail.value = r.log;
    invalidatePointCaches(ctx.orgId);
    if (applied === "removed") void refreshInPlace();
  } catch (e) {
    showToast(e instanceof Error ? e.message : adjustMode.value === "correct" ? "修正失败" : "恢复失败");
  } finally {
    adjusting.value = false;
  }
}

/* ---------- 弹层返回拦截：按浏览器返回/手势先关弹层，而不是退出整页 ---------- */
usePopupBack(showDetail);
// 注意：筛选/成员弹层关闭后要 router.replace 同步 URL。history 哨兵回退（usePopupBack）
// 会晚于 replace 到达并把它退回旧地址，导致筛选被路由 watcher 清空，所以这两个弹层不挂返回拦截。

/* ---------- 初始化 ---------- */
const initialLoading = computed(() => loading.value && !list.value.length);

onMounted(async () => {
  window.addEventListener("scroll", onWindowScroll, { passive: true });
  await ctx.load().catch(() => {});
  if (!canRead.value) {
    loading.value = false;
    finished.value = true;
    return;
  }
  loadFoldPrefs();
  void loadOpts();
  if (isDefaultView.value && ctx.orgId) {
    hadCache.value = hydrateList(logsCacheKey(), { list, total, finished, page });
    if (hadCache.value) {
      // 缓存里的 page 是“下一页”：未加载完时已加载页 = page-1；已加载完时 page 就是最后一页
      resumeMaxPages = RESUME_MAX_PAGES;
      resume.start(Math.max(1, Math.ceil(list.value.length / PAGE_SIZE)));
      // 先把缓存的天展开，再发起后台重拉：否则 sentinel 会在“9 个折叠头、页高 850px”的
      // 过渡帧里被判为可见，白拉一页（用户没滚也加载 page=2）。
      syncExpanded(true);
    }
  }
  if (hadCache.value) {
    // 缓存先行：不清列表，重拉第一页并自动补齐到原进度；数据变化时后台覆盖
    page.value = 1;
    finished.value = false;
    void loadPage();
  } else {
    void reload();
  }
});

onBeforeUnmount(() => {
  disposed = true;
  io?.disconnect();
  io = null;
  window.removeEventListener("scroll", onWindowScroll);
  clearTimeout(memberTimer);
});
</script>

<template>
  <div class="org-logs">
    <van-nav-bar title="积分流水" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack">
      <template #right>
        <span v-if="canWrite && ctx.org && canRead" class="nav-batch" @click="toggleBatch">{{ batchMode ? "取消" : "批量" }}</span>
        <van-icon v-if="ctx.org && canRead" name="ellipsis" size="22" class="nav-more" aria-label="更多操作" @click="showMore = true" />
      </template>
    </van-nav-bar>

    <!-- 组织未就绪 / 无组织 / 无权限：给明确状态，不发请求也不闪错误 toast -->
    <div v-if="!ctx.loaded" class="boot-skeleton">
      <div v-for="i in 4" :key="i" class="sk-card">
        <div class="sk-block" style="height: 16px; width: 45%" />
        <div class="sk-block" style="height: 12px; width: 70%; margin-top: 9px" />
      </div>
    </div>

    <van-empty v-else-if="!ctx.org" description="尚未加入任何组织" />

    <van-empty v-else-if="!canRead" image="error" description="没有查看积分流水的权限">
      <p class="denied-hint">请联系组织管理员开通「积分流水」权限后再试</p>
    </van-empty>

    <template v-else>
      <!-- 顶部筛选：成员 + 筛选入口 + 已生效条件，滚动时吸顶 -->
      <div class="filter-wrap">
        <div class="filter-main">
          <button type="button" class="member-btn" @click="openMemberPick">
            <van-icon name="friends-o" size="16" />
            <span class="member-text" :class="{ dim: !qMemberName }">{{ qMemberName || "全部成员" }}</span>
            <van-icon name="arrow-down" size="11" class="caret" />
            <van-icon v-if="qMemberName" name="clear" size="15" class="clr" aria-label="清除成员筛选" @click.stop="clearMember" />
          </button>
          <button type="button" class="filter-btn" :class="{ on: filterCount > 0 }" @click="openFilter">
            <van-icon name="filter-o" size="15" />
            <span>筛选</span>
            <span v-if="filterCount" class="filter-badge">{{ filterCount }}</span>
          </button>
        </div>

        <div v-if="activeChips.length" class="active-row">
          <span v-for="c in activeChips" :key="c.key" class="active-chip">
            <span class="chip-text">{{ c.text }}</span>
            <van-icon name="cross" size="11" class="chip-x" @click="c.clear()" />
          </span>
          <button type="button" class="clear-all" @click="resetAll">清除全部</button>
        </div>
      </div>

      <!-- 结果概况：条数、进度、只读、错误重试（列表为空时由下方错误空态统一承担，避免重复提示） -->
      <div v-if="!initialLoading && (list.length || !error)" class="list-sum">
        <button v-if="error" type="button" class="sum-err" @click="retryWithScroll">
          <van-icon name="warning-o" size="13" /> {{ error }}，点击重试
        </button>
        <template v-else>
          <span>共 <b>{{ total }}</b> 条<template v-if="list.length && list.length < total"> · 已显示 {{ list.length }}</template></span>
          <span v-if="!canWrite" class="ro-tag">只读</span>
          <span v-if="loading" class="sum-sync">更新中…</span>
        </template>
        <button v-if="list.length" type="button" class="fold-all" @click="toggleAllDays">
          {{ allDaysExpanded ? "收起全部" : "展开全部" }}
        </button>
      </div>

      <!-- 首屏骨架：不再白屏等数据 -->
      <div v-if="initialLoading" class="list-skeleton">
        <div v-for="i in 6" :key="i" class="sk-row-card">
          <div class="sk-block" style="height: 18px; width: 40px; flex: none" />
          <div class="sk-lines">
            <div class="sk-block" style="height: 14px; width: 38%" />
            <div class="sk-block" style="height: 12px; width: 72%; margin-top: 8px" />
          </div>
        </div>
      </div>

      <van-pull-refresh v-else v-model="refreshing" @refresh="onRefresh" :style="batchMode ? 'padding-bottom: 150px' : ''">
        <div class="log-list">
          <DayGroups
            :active="logGroupsActive"
            :logs="list"
            :by="groupBy"
            :order="sortOrder"
            :show-meta="true"
            @update:active="onActiveChange"
          >
            <template #row="{ log }">
              <van-swipe-cell :key="log.id" class="dg-swipe" :disabled="!canWrite || batchMode">
                <div
                  class="log-row"
                  :class="{ archived: !log.active, 'batch-on': batchMode }"
                  role="button"
                  tabindex="0"
                  @click="batchMode ? toggleBatchRow(log) : openDetail(log)"
                  @keydown.enter="batchMode ? toggleBatchRow(log) : openDetail(log)"
                >
                  <span v-if="batchMode" class="batch-check">
                    <van-icon :name="batchSel.includes(log.id) ? 'checked' : 'circle'" :class="{ on: batchSel.includes(log.id) }" />
                  </span>
                  <span class="log-point" :class="{ minus: log.point < 0, zero: log.point === 0, off: !log.active }">{{ fmtPoint(log.point) }}</span>
                  <div class="log-mid">
                    <div class="log-head">
                      <span class="log-name">
                        {{ memberName(log) }}
                        <van-tag v-if="!log.active" plain type="warning" class="arch-tag">已归档</van-tag>
                      </span>
                      <span class="log-side">
                        <span class="log-time">{{ fmtClock(log.createdAt) }}</span>
                        <van-icon v-if="!batchMode" name="arrow" size="11" class="log-arrow" />
                      </span>
                    </div>
                    <div class="log-sub">
                      <span v-if="bizDiff(log)" class="biz-tag">发生 {{ fmtMD(fmtDate(log.logDate)) }}</span>
                      <span v-if="logSlotName(log)" class="slot-tag">{{ logSlotName(log) }}</span>
                      <span class="log-note">{{ log.note || logTplName(log) || "积分变动" }}</span>
                      <span v-if="log.attachments?.length" class="att-count" :aria-label="`${log.attachments.length} 个附件`">📎{{ log.attachments.length }}</span>
                    </div>
                  </div>
                </div>
                <template #right>
                  <van-button
                    v-if="canWrite && !batchMode"
                    square
                    :type="log.active ? 'danger' : 'success'"
                    :text="log.active ? '归档' : '恢复'"
                    class="sq"
                    @click="log.active ? toggleArchive(log) : openAdjust(log)"
                  />
                </template>
              </van-swipe-cell>
            </template>
          </DayGroups>

          <!-- 空态：区分「没数据」「筛选无结果」「加载失败」 -->
          <van-empty
            v-if="finished && !list.length && !error"
            :image-size="80"
            :description="hasFilter ? '没有符合当前筛选的流水' : '还没有积分流水'"
          >
            <van-button v-if="hasFilter" size="small" round plain type="primary" @click="resetAll">清除筛选</van-button>
            <van-button v-else-if="canWrite" size="small" round type="primary" @click="router.push('/quick-points')">去发分</van-button>
          </van-empty>
          <van-empty v-if="!loading && !list.length && error" image="error" :image-size="80" description="加载失败">
            <van-button size="small" round type="primary" @click="reload">重新加载</van-button>
          </van-empty>

          <!-- 自动加载哨兵：正常路径不需要点按钮；按钮只在无 IO / 全部收起 / 批量模式下兜底 -->
          <div ref="sentinelRef" class="feed-foot" data-t="ologs-sentinel">
            <template v-if="error && list.length">
              <button type="button" class="feed-retry" data-t="ologs-retry" @click="retryWithScroll">加载失败，点击重试</button>
            </template>
            <template v-else-if="!finished && list.length">
              <div v-if="loading" class="feed-loading" data-t="ologs-loading">
                <van-loading size="14" color="#969799" /> 加载中…
              </div>
              <div v-else-if="batchMode" class="feed-hint">批量操作中，退出后继续自动加载</div>
              <button
                v-else-if="!ioSupported || !autoLoadAllowed()"
                type="button"
                class="feed-more"
                data-t="ologs-more"
                @click="requestMore(true)"
              >
                加载更多<template v-if="total > list.length">（还有 {{ total - list.length }} 条）</template>
              </button>
              <div v-else class="feed-hint" data-t="ologs-hint">
                继续上滑自动加载<template v-if="total > list.length"> · 还有 {{ total - list.length }} 条</template>
              </div>
            </template>
            <div v-else-if="finished && list.length" class="feed-done" data-t="ologs-end">已全部加载 {{ total }} 条</div>
          </div>
        </div>
      </van-pull-refresh>

      <!-- 批量操作条：两行布局，窄屏不挤压、不截断 -->
      <div v-if="batchMode" class="batch-bar safe-bottom">
        <div class="batch-top">
          <button type="button" class="batch-sel-all" @click="toggleBatchAll">
            <van-icon :name="batchAll ? 'checked' : 'circle'" class="batch-ico" :class="{ on: batchAll }" />
            <span>{{ batchAll ? "取消全选" : "全选" }}<template v-if="list.length < total">（已加载 {{ list.length }}）</template></span>
          </button>
          <span class="batch-sum">
            已选 {{ batchSel.length }} 条<template v-if="batchActiveLogs.length"> · 净 <b :class="{ minus: batchNet < 0 }">{{ fmtPoint(batchNet) }}</b></template>
          </span>
          <button type="button" class="batch-done" @click="toggleBatch">完成</button>
        </div>
        <div class="batch-actions">
          <van-button size="small" round plain type="primary" :disabled="!batchActiveLogs.length" @click="openBatchAdjust('correct')">
            修正 {{ batchActiveLogs.length || "" }}
          </van-button>
          <van-button size="small" round plain type="danger" :disabled="!batchActiveLogs.length" @click="requestBatchArchive">
            归档 {{ batchActiveLogs.length || "" }}
          </van-button>
          <van-button size="small" round plain type="success" :disabled="!batchArchivedLogs.length" @click="openBatchAdjust('restore')">
            恢复 {{ batchArchivedLogs.length || "" }}
          </van-button>
        </div>
      </div>

      <!-- 筛选抽屉：草稿态，点「查看结果」才请求 -->
      <van-popup v-model:show="showFilter" position="bottom" round class="filter-sheet" :style="{ height: '88vh' }">
        <div class="sheet-head">
          <span class="sheet-title">筛选流水</span>
          <span class="head-spacer" />
          <van-icon name="cross" size="18" class="sheet-close" aria-label="关闭" @click="showFilter = false" />
        </div>
        <div class="sheet-body">
          <section class="f-sec">
            <div class="sec-title">
              时间范围
              <span class="sec-hint">{{ draft.groupBy === "business" ? "按业务发生日筛选" : "按入账日筛选" }}</span>
            </div>
            <div class="chips">
              <button
                v-for="p in datePresets"
                :key="p.key"
                type="button"
                class="chip"
                :class="{ on: isPresetOn(p) }"
                @click="applyPreset(p)"
              >
                {{ p.text }}
              </button>
            </div>
            <button type="button" class="range-row" @click="openDateCal">
              <van-icon name="calendar-o" size="15" />
              <span :class="{ dim: !draft.from && !draft.to }">{{ draftRangeText }}</span>
              <van-icon v-if="draft.from || draft.to" name="clear" size="14" class="clr" @click.stop="clearDraftDate" />
              <van-icon name="arrow" size="12" class="range-arrow" />
            </button>
          </section>

          <section class="f-sec">
            <div class="sec-title">变动</div>
            <div class="chips">
              <button type="button" class="chip" :class="{ on: draft.direction === '' }" @click="draft.direction = ''">全部</button>
              <button type="button" class="chip" :class="{ on: draft.direction === 'plus' }" @click="draft.direction = 'plus'">加分</button>
              <button type="button" class="chip" :class="{ on: draft.direction === 'minus' }" @click="draft.direction = 'minus'">扣分</button>
            </div>
          </section>

          <section class="f-sec">
            <div class="sec-title">状态</div>
            <div class="chips">
              <button type="button" class="chip" :class="{ on: draft.type === '' }" @click="draft.type = ''">全部</button>
              <button type="button" class="chip" :class="{ on: draft.type === 'active' }" @click="draft.type = 'active'">流水</button>
              <button type="button" class="chip" :class="{ on: draft.type === 'archive' }" @click="draft.type = 'archive'">已归档</button>
            </div>
          </section>

          <section class="f-sec">
            <div class="sec-title">时段</div>
            <div class="chips">
              <button
                v-for="s in slotChips"
                :key="s.id || 'all'"
                type="button"
                class="chip"
                :class="{ on: draft.slotId === s.id }"
                @click="draft.slotId = s.id"
              >
                {{ s.name }}<em v-if="s.archived" class="chip-arch">已归档</em>
              </button>
            </div>
          </section>

          <section class="f-sec">
            <div class="sec-title">积分模板</div>
            <div class="chips">
              <button
                v-for="t in tplChips"
                :key="t.id || 'all'"
                type="button"
                class="chip"
                :class="{ on: draft.tplId === t.id }"
                @click="draft.tplId = t.id"
              >
                {{ t.name }}<em v-if="t.archived" class="chip-arch">已归档</em>
              </button>
            </div>
          </section>

          <section class="f-sec">
            <div class="sec-title">分组与排序</div>
            <div class="field-label">按天分组</div>
            <div class="seg">
              <button type="button" class="seg-btn" :class="{ on: draft.groupBy === 'business' }" @click="draft.groupBy = 'business'">业务日</button>
              <button type="button" class="seg-btn" :class="{ on: draft.groupBy === 'entry' }" @click="draft.groupBy = 'entry'">入账日</button>
            </div>
            <div class="field-label">排序</div>
            <div class="seg">
              <button type="button" class="seg-btn" :class="{ on: draft.sortOrder === 'desc' }" @click="draft.sortOrder = 'desc'">最新在前</button>
              <button type="button" class="seg-btn" :class="{ on: draft.sortOrder === 'asc' }" @click="draft.sortOrder = 'asc'">最早在前</button>
            </div>
          </section>
        </div>
        <div class="sheet-foot safe-bottom">
          <van-button block round plain @click="resetDraft">重置</van-button>
          <van-button block round type="primary" @click="applyDraft">查看结果</van-button>
        </div>
      </van-popup>

      <!-- 成员选择：打开即加载，搜索防抖；含已归档成员（其历史流水仍需可查） -->
      <van-popup v-model:show="showMemberPick" position="bottom" round class="member-sheet" :style="{ height: '70vh' }">
        <div class="sheet-head">
          <span class="sheet-title">选择成员</span>
          <span class="head-spacer" />
          <van-icon name="cross" size="18" class="sheet-close" aria-label="关闭" @click="showMemberPick = false" />
        </div>
        <van-search v-model="memberKw" placeholder="搜索成员姓名" shape="round" @update:model-value="onMemberSearch" />
        <div class="pick-list">
          <div class="pick-item" :class="{ on: !qMemberId }" @click="pickMember(null)">
            <span>全部成员</span>
            <van-icon v-if="!qMemberId" name="success" color="#1989fa" />
          </div>
          <div
            v-for="m in memberOpts"
            :key="m.id"
            class="pick-item"
            :class="{ on: m.id === qMemberId }"
            @click="pickMember(m)"
          >
            <span class="pick-name">
              <HighlightText :text="m.name" :query="memberKw" />
              <van-tag v-if="m.active === false" plain type="warning" class="pick-arch">已归档</van-tag>
            </span>
            <van-icon v-if="m.id === qMemberId" name="success" color="#1989fa" />
          </div>
          <div v-if="memberLoading" class="pick-empty"><van-loading size="16" /> 加载中…</div>
          <div v-else-if="memberKw && !memberOpts.length" class="pick-empty">没有找到「{{ memberKw }}」</div>
          <div v-else-if="!memberOpts.length" class="pick-empty">暂无成员</div>
        </div>
      </van-popup>

      <!-- 更多操作：图标按钮不再裸奔，全部带文字说明 -->
      <van-action-sheet
        v-model:show="showMore"
        :actions="moreActions"
        title="更多操作"
        :description="`${ctx.org?.name ?? ''} · ${hasFilter ? `已筛选 ${filterCount + (qMemberName ? 1 : 0)} 项` : '未筛选'}`"
        cancel-text="取消"
        close-on-click-action
        @select="onMoreSelect"
      />

      <!-- 日期范围 -->
      <van-calendar
        :key="dateCalKey"
        :show="showDate"
        type="range"
        :min-date="calMin"
        :max-date="calMax"
        :default-date="dateDefault"
        allow-same-day
        title="选择时间范围"
        color="#1989fa"
        @confirm="onCalConfirm"
        @update:show="(v: boolean) => (showDate = v)"
      />

      <!-- 批量归档（统一原因） -->
      <ArchiveReasonDialog
        :show="batchDlg.show"
        title="批量归档"
        :message="batchDlgMessage"
        placeholder="填写归档原因（必填，将写入每条流水）"
        confirm-text="确认归档"
        @update:show="(v: boolean) => (batchDlg.show = v)"
        @confirm="confirmBatch"
      />

      <BatchAdjustSheet
        v-model:show="showBatchAdjust"
        :mode="batchAdjustMode"
        :logs="batchAdjustLogs"
        :templates="activeTpls"
        :slots="activeSlots"
        @done="onBatchAdjusted"
      />

      <ArchiveReasonDialog
        v-model:show="showArchReason"
        :title="archMode === 'restore' ? '恢复流水' : '归档流水'"
        :message="archTarget ? archMsg(archTarget) : ''"
        :placeholder="archMode === 'restore' ? '填写恢复原因（作为该得分的最新备注）' : '填写归档原因'"
        :confirm-text="archMode === 'restore' ? '确认恢复' : '确认归档'"
        :confirm-type="archMode === 'restore' ? 'primary' : 'danger'"
        @confirm="confirmArchive"
      />

      <!-- 详情：固定头 + 滚动正文 + 固定底栏 -->
      <van-popup v-model:show="showDetail" position="bottom" round class="detail-popup" :style="{ height: '88vh' }">
        <div class="sheet-head detail-head">
          <span class="sheet-title">流水详情</span>
          <van-tag v-if="detail && !detail.active" plain type="warning">已归档</van-tag>
          <span class="head-spacer" />
          <van-icon name="cross" size="18" class="sheet-close" aria-label="关闭" @click="showDetail = false" />
        </div>

        <div v-if="detail" class="detail-body">
          <div class="detail-point" :class="{ minus: detail.point < 0, zero: detail.point === 0, off: !detail.active }">
            {{ fmtPoint(detail.point) }} <span class="unit">分</span>
          </div>
          <div class="detail-member">{{ memberName(detail) }}</div>

          <div v-if="detailLoading" class="detail-loading"><van-loading size="14" /> 正在补全详情…</div>
          <div v-else-if="detailError" class="detail-err">
            <van-icon name="warning-o" size="14" />
            <span>详情加载失败：{{ detailError }}</span>
            <button type="button" class="retry-link" @click="retryDetail">重试</button>
          </div>

          <div class="detail-card">
            <div class="d-row">
              <span class="d-k">成员</span>
              <span class="d-v">
                <a v-if="detail.orgMember" class="link" @click="goMember(detail)">{{ detail.orgMember.name }}</a>
                <template v-else>{{ memberName(detail) }}</template>
              </span>
            </div>
            <div v-if="detail.logDate" class="d-row">
              <span class="d-k">发生日期</span>
              <span class="d-v">{{ fmtDate(detail.logDate) }}<span v-if="bizDiff(detail)" class="d-hint">（补记）</span></span>
            </div>
            <div class="d-row">
              <span class="d-k">入账时间</span>
              <span class="d-v">{{ fmtStamp(detail.createdAt) }}</span>
            </div>
            <div class="d-row">
              <span class="d-k">备注</span>
              <span class="d-v" :class="{ dim: !detail.note }">{{ detail.note || "—" }}</span>
            </div>
            <div class="d-row">
              <span class="d-k">积分模板</span>
              <span class="d-v">{{ logTplName(detail) || "—" }}</span>
            </div>
            <div class="d-row">
              <span class="d-k">时段</span>
              <span class="d-v">{{ logSlotName(detail) || "—" }}</span>
            </div>
            <div v-if="detail.snapshot?.groups?.length" class="d-row">
              <span class="d-k">当时分组</span>
              <span class="d-v">{{ detail.snapshot.groups.map((g) => (g.work ? `${g.name}·${g.work}` : g.name)).join("、") }}</span>
            </div>
            <template v-if="detail.snapshot">
              <div class="d-row">
                <span class="d-k">变动前余额</span>
                <span class="d-v">{{ detail.snapshot.balanceBefore }}</span>
              </div>
              <div class="d-row">
                <span class="d-k">变动后余额</span>
                <span class="d-v">{{ detail.snapshot.balanceAfter }}</span>
              </div>
              <div v-if="detail.snapshot.operator" class="d-row">
                <span class="d-k">操作人</span>
                <span class="d-v">{{ detail.snapshot.operator.name ?? "系统" }}</span>
              </div>
            </template>
            <div v-if="!detail.active" class="d-row">
              <span class="d-k">归档原因</span>
              <span class="d-v" :class="{ dim: !detail.archiveReason }">{{ detail.archiveReason || "—" }}</span>
            </div>
          </div>

          <template v-if="detail.events?.length">
            <div class="d-sec">变动记录（{{ detail.events.length }}）</div>
            <div class="ev-list">
              <div v-for="ev in detail.events" :key="ev.id" class="ev-item">
                <span class="ev-tag" :class="`ev-${ev.type}`">{{ evLabel(ev.type) }}</span>
                <div class="ev-main">
                  <div class="ev-content">{{ ev.content || "—" }}</div>
                  <div class="ev-meta">{{ ev.operatorName ?? "系统" }} · {{ fmtStamp(ev.createdAt) }}</div>
                </div>
              </div>
            </div>
          </template>

          <template v-if="detail.attachments?.length">
            <div class="d-sec">附件（{{ detail.attachments.length }}）</div>
            <div class="detail-card attach-card">
              <PointAttaches :attachments="detail.attachments" />
            </div>
          </template>
        </div>

        <div v-if="detail" class="sheet-foot detail-foot safe-bottom">
          <template v-if="canWrite">
            <van-button v-if="detail.active" block round plain type="primary" class="foot-btn" @click="openAdjust(detail)">修正</van-button>
            <van-button
              block
              round
              :type="detail.active ? 'danger' : 'success'"
              class="foot-btn"
              :loading="archiving"
              @click="detail.active ? toggleArchive(detail) : openAdjust(detail)"
            >
              {{ detail.active ? "归档" : "恢复" }}
            </van-button>
          </template>
          <van-button v-else block round plain @click="showDetail = false">关闭</van-button>
        </div>
      </van-popup>

      <!-- 修正 / 恢复：只提交改动字段；固定分模板自动校验 -->
      <van-popup
        :show="showAdjust"
        position="bottom"
        round
        class="adjust-popup"
        :style="{ height: '90vh' }"
        :close-on-click-overlay="!adjusting"
        @update:show="(v: boolean) => (v ? (showAdjust = true) : requestCloseAdjust())"
      >
        <div class="sheet-head">
          <span class="sheet-title">{{ adjustMode === "correct" ? "修正流水" : "恢复流水" }}</span>
          <span class="head-spacer" />
          <van-icon name="cross" size="18" class="sheet-close" aria-label="关闭" @click="requestCloseAdjust" />
        </div>

        <div class="adjust-body">
          <div class="adjust-member">
            <span class="am-name">{{ adjustLog ? memberName(adjustLog) : "" }}</span>
            <span class="am-cur">当前 {{ adjustLog ? fmtPoint(adjustLog.point) : 0 }} 分</span>
          </div>
          <div v-if="adjustDiff.length" class="adjust-diff">
            <div class="diff-title">本次修改</div>
            <div v-for="(d, i) in adjustDiff" :key="i" class="diff-line">· {{ d }}</div>
          </div>

          <div class="field-label">分值（正数加分，负数扣分，0 分仅记录）</div>
          <PointField v-model="adjustPoint" placeholder="正=加分 负=扣分" />

          <div class="field-label">积分模板（选填，更改后按新模板校验分值）</div>
          <div class="chips tpl-chips">
            <button type="button" class="chip" :class="{ on: !adjustTplId }" @click="adjustTplId = ''">
              保持不变<em class="chip-cur">{{ adjustOriginalTpl }}</em>
            </button>
            <button
              v-for="t in activeTpls"
              :key="t.id"
              type="button"
              class="chip"
              :class="{ on: adjustTplId === t.id }"
              @click="pickAdjustTpl(t)"
            >
              {{ t.name }}<em class="chip-cur">{{ t.minPoint == null && t.maxPoint == null ? t.point : `${t.minPoint ?? "−"}~${t.maxPoint ?? "+"}` }}</em>
            </button>
          </div>

          <div class="field-label">时段（选填）</div>
          <div class="chips">
            <button type="button" class="chip" :class="{ on: !adjustSlotId }" @click="adjustSlotId = ''">
              保持不变<em class="chip-cur">{{ adjustOriginalSlot }}</em>
            </button>
            <button
              v-for="s in activeSlots"
              :key="s.id"
              type="button"
              class="chip"
              :class="{ on: adjustSlotId === s.id }"
              @click="adjustSlotId = s.id"
            >
              {{ s.name }}
            </button>
          </div>

          <div class="field-label">发生日期（选填）</div>
          <van-field :model-value="adjustLogDate" readonly is-link placeholder="保持原日期（不修改）" @click="openAdjustCal">
            <template #button>
              <van-icon v-if="adjustLogDate" name="clear" size="15" class="date-clear" @click.stop="adjustLogDate = ''" />
            </template>
          </van-field>

          <div class="field-label">备注（选填，留空则保留原备注）</div>
          <van-field v-model="adjustNote" type="textarea" rows="2" autosize maxlength="200" show-word-limit placeholder="备注（将记入流水）" />

          <div class="field-label">
            {{ adjustMode === "correct" ? "修正说明（选填，将作为变更留痕）" : "恢复原因（必填，将作为变更留痕）" }}
          </div>
          <van-field
            v-model="adjustReason"
            type="textarea"
            rows="2"
            autosize
            maxlength="100"
            show-word-limit
            :placeholder="adjustMode === 'correct' ? '说明修正理由' : '说明恢复理由，如「原扣分误操作已更正」'"
          />

        </div>

        <div class="sheet-foot safe-bottom">
          <van-button block round plain :disabled="adjusting" @click="requestCloseAdjust">取消</van-button>
          <van-button block round type="primary" :loading="adjusting" :disabled="adjusting || !canSubmitAdjust" @click="doAdjust">
            {{ adjustMode === "correct" ? "确认修正" : "确认恢复" }}
          </van-button>
        </div>
      </van-popup>

      <van-calendar
        :key="adjustCalKey"
        :show="showAdjustCal"
        type="single"
        :min-date="adjustCalMin"
        :max-date="adjustCalMax"
        :default-date="adjustCalDefault"
        :allow-same-day="true"
        title="选择发生日期"
        color="#1989fa"
        @confirm="onAdjustDateConfirm"
        @update:show="(v: boolean) => (showAdjustCal = v)"
      />
    </template>
  </div>
</template>

<style scoped>
.org-logs {
  min-height: 100vh;
  background: #f7f8fa;
}

/* ---------- 顶部筛选 ---------- */
.filter-wrap {
  position: sticky;
  top: calc(46px + env(safe-area-inset-top));
  z-index: 5;
  background: #f7f8fa;
  padding: 8px 12px 6px;
  box-shadow: 0 4px 10px rgba(0, 0, 0, 0.04);
}
.filter-main {
  display: flex;
  gap: 8px;
  align-items: center;
}
.member-btn,
.filter-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 38px;
  border: 0;
  border-radius: 10px;
  background: #fff;
  color: #323233;
  font-size: 13px;
  font-family: inherit;
  padding: 0 12px;
  cursor: pointer;
}
.member-btn {
  flex: 1;
  min-width: 0;
}
.member-btn:active,
.filter-btn:active {
  background: #f2f3f5;
}
.member-text {
  flex: 1;
  min-width: 0;
  text-align: left;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.member-text.dim {
  color: #969799;
}
.caret {
  color: #c8c9cc;
  flex: none;
}
.clr {
  color: #c8c9cc;
  flex: none;
  padding: 4px;
  margin-right: -4px;
}
.filter-btn {
  flex: none;
  color: #646566;
  padding: 0 12px;
}
.filter-btn.on {
  color: #1989fa;
  background: #e8f3ff;
}
.filter-badge {
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 8px;
  background: #1989fa;
  color: #fff;
  font-size: 10px;
  line-height: 16px;
  text-align: center;
}
.active-row {
  display: flex;
  gap: 6px;
  overflow-x: auto;
  padding: 7px 0 2px;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
}
.active-row::-webkit-scrollbar {
  display: none;
}
.active-chip {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 6px 0 9px;
  border-radius: 13px;
  background: #e8f3ff;
  color: #1989fa;
  font-size: 12px;
  white-space: nowrap;
}
.chip-text {
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.chip-x {
  padding: 3px;
  color: #1989fa;
  opacity: 0.75;
}
.clear-all {
  flex: none;
  border: 0;
  background: transparent;
  color: #969799;
  font-size: 12px;
  font-family: inherit;
  padding: 0 4px;
}

/* ---------- 结果概况 ---------- */
.list-sum {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 14px 8px;
  font-size: 12px;
  color: #969799;
}
.list-sum b {
  color: #323233;
  font-weight: 600;
}
.fold-all {
  margin-left: auto;
  flex: none;
  border: 0;
  background: transparent;
  color: #1989fa;
  font-size: 12px;
  font-family: inherit;
  padding: 0 2px;
}
.ro-tag {
  padding: 0 5px;
  border-radius: 4px;
  background: #f2f3f5;
  color: #969799;
  font-size: 10px;
}
.sum-sync {
  color: #1989fa;
  font-size: 11px;
}
.sum-err {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: transparent;
  color: #ee0a24;
  font-size: 12px;
  font-family: inherit;
  padding: 0;
}

/* ---------- 骨架 ---------- */
.boot-skeleton,
.list-skeleton {
  padding: 12px;
}
.sk-card {
  background: #fff;
  border-radius: 10px;
  padding: 13px 14px;
  margin-bottom: 8px;
}
.sk-row-card {
  display: flex;
  gap: 10px;
  background: #fff;
  border-radius: 10px;
  padding: 13px 14px;
  margin-bottom: 8px;
}
.sk-lines {
  flex: 1;
}

/* ---------- 列表 ---------- */
.log-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  background: #fff;
  border-radius: 10px;
  padding: 10px 12px;
  margin-bottom: 6px;
  cursor: pointer;
}
.log-row:active {
  background: #f7f8fa;
}
.log-row.archived {
  background: #fbfbfc;
}
.log-row.archived .log-name,
.log-row.archived .log-note {
  color: #969799;
}
.log-row.batch-on {
  padding-left: 8px;
}
.batch-check {
  display: inline-flex;
  flex: none;
  padding-top: 3px;
}
.batch-check .van-icon {
  font-size: 20px;
  color: #c8c9cc;
}
.batch-check .van-icon.on {
  color: #1989fa;
}
.log-point {
  font-size: 17px;
  font-weight: 700;
  color: #07c160;
  min-width: 38px;
  flex: none;
  padding-top: 1px;
  font-variant-numeric: tabular-nums;
}
.log-point.minus {
  color: #ee0a24;
}
.log-point.zero {
  color: #646566;
}
.log-point.off {
  color: #c8c9cc;
  text-decoration: line-through;
}
.log-mid {
  flex: 1;
  min-width: 0;
}
.log-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.log-name {
  flex: 1;
  min-width: 0;
  font-size: 14px;
  font-weight: 500;
  color: #323233;
  display: flex;
  align-items: center;
  gap: 6px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.arch-tag {
  transform: scale(0.85);
  transform-origin: left center;
  flex: none;
}
.log-side {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
.log-time {
  font-size: 11px;
  color: #969799;
  white-space: nowrap;
}
.log-arrow {
  color: #dcdee0;
}
.log-sub {
  margin-top: 3px;
  font-size: 12px;
  color: #646566;
  display: flex;
  align-items: center;
  gap: 5px;
  overflow: hidden;
}
.log-note {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.biz-tag {
  flex: none;
  padding: 0 5px;
  border-radius: 4px;
  background: #fff7e8;
  color: #b7791f;
  font-size: 10px;
  line-height: 16px;
}
.slot-tag {
  flex: none;
  font-size: 10px;
  line-height: 16px;
  color: #1989fa;
  background: #e8f3ff;
  border-radius: 4px;
  padding: 0 5px;
}
.att-count {
  flex: none;
  color: #1989fa;
  font-size: 11px;
}
.dg-swipe {
  border-radius: 12px;
  overflow: hidden;
}
.sq {
  height: 100%;
}
/* ---------- 自动加载底栏 ---------- */
.feed-foot {
  min-height: 46px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 8px 0 20px;
}
.feed-loading {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #969799;
}
.feed-hint {
  font-size: 12px;
  color: #c8c9cc;
}
.feed-more,
.feed-retry {
  border: 0;
  background: transparent;
  color: #1989fa;
  font-size: 13px;
  font-family: inherit;
  padding: 8px 14px;
}
.feed-done {
  font-size: 11px;
  color: #c8c9cc;
}

/* ---------- 批量栏 ---------- */
.batch-bar {
  position: fixed;
  left: 10px;
  right: 10px;
  bottom: calc(10px + var(--safe-bottom, 0px));
  z-index: 2000;
  background: rgba(255, 255, 255, 0.97);
  backdrop-filter: blur(8px);
  border-radius: 16px;
  padding: 8px 10px 10px;
  box-shadow: 0 4px 18px rgba(0, 0, 0, 0.14);
}
.batch-top {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 2px 8px;
  font-size: 12px;
  color: #323233;
}
.batch-sel-all {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 0;
  background: transparent;
  padding: 0;
  font-size: 12px;
  color: #323233;
  font-family: inherit;
  flex: none;
}
.batch-ico {
  font-size: 19px;
  color: #c8c9cc;
}
.batch-ico.on {
  color: #1989fa;
}
.batch-sum {
  flex: 1;
  min-width: 0;
  text-align: right;
  color: #646566;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.batch-sum b {
  color: #07c160;
}
.batch-sum b.minus {
  color: #ee0a24;
}
.batch-done {
  flex: none;
  border: 0;
  background: #f2f3f5;
  border-radius: 12px;
  height: 26px;
  padding: 0 10px;
  font-size: 12px;
  color: #323233;
  font-family: inherit;
}
.batch-actions {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}
.batch-actions .van-button {
  min-width: 0;
  height: 38px;
  padding: 0 6px;
  font-size: 13px;
}

/* ---------- 弹层通用 ---------- */
.sheet-head {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 16px 8px;
}
.sheet-title {
  font-size: 16px;
  font-weight: 600;
  color: #323233;
}
.head-spacer {
  flex: 1;
}
.sheet-close {
  color: #969799;
  padding: 4px;
  margin-right: -4px;
}
.sheet-body {
  flex: 1;
  overflow-y: auto;
  padding: 0 16px 12px;
}
.sheet-foot {
  flex: none;
  display: flex;
  gap: 10px;
  padding: 10px 16px calc(10px + max(var(--app-kb), var(--safe-bottom)));
  border-top: 1px solid #f2f3f5;
  background: #fff;
}
.sheet-foot .van-button {
  flex: 1;
  height: 42px;
}
.filter-sheet,
.member-sheet,
.detail-popup,
.adjust-popup {
  display: flex;
  flex-direction: column;
}
.f-sec {
  padding: 2px 0 0;
}
.sec-title {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: #323233;
  margin: 8px 0 7px;
}
.sec-hint {
  font-size: 11px;
  font-weight: 400;
  color: #969799;
}
.field-label {
  margin: 12px 0 6px;
  font-size: 12px;
  color: #969799;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-height: 31px;
  padding: 4px 11px;
  border-radius: 16px;
  border: 1px solid #ebedf0;
  background: #fff;
  font-size: 12px;
  color: #323233;
  font-family: inherit;
  line-height: 1.3;
}
.chip.on {
  border-color: #1989fa;
  color: #1989fa;
  background: #e8f3ff;
}
.chip-arch {
  font-style: normal;
  font-size: 10px;
  color: #b7791f;
}
.chip-cur {
  font-style: normal;
  font-size: 10px;
  color: #969799;
  margin-left: 2px;
}
.range-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 38px;
  margin-top: 8px;
  padding: 0 12px;
  border: 1px solid #ebedf0;
  border-radius: 10px;
  background: #fff;
  font-size: 13px;
  color: #323233;
  font-family: inherit;
}
.range-row .dim {
  color: #969799;
}
.range-row .clr {
  margin-left: auto;
}
.range-arrow {
  color: #c8c9cc;
  margin-left: auto;
}
.range-row .clr + .range-arrow {
  margin-left: 0;
}
.seg {
  display: flex;
  background: #f2f3f5;
  border-radius: 9px;
  padding: 3px;
  margin-bottom: 4px;
}
.seg-btn {
  flex: 1;
  height: 32px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  font-size: 12px;
  color: #646566;
  font-family: inherit;
}
.seg-btn.on {
  background: #fff;
  color: #1989fa;
  font-weight: 600;
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
}

/* ---------- 成员选择 ---------- */
.member-sheet .van-search {
  flex: none;
}
.pick-list {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding-bottom: calc(12px + var(--safe-bottom));
}
.pick-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  min-height: 46px;
  padding: 0 20px;
  font-size: 14px;
  color: #323233;
  gap: 8px;
}
.pick-item:active {
  background: #f2f3f5;
}
.pick-item.on {
  color: #1989fa;
}
.pick-name {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.pick-arch {
  transform: scale(0.8);
}
.pick-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 22px 20px;
  font-size: 13px;
  color: #969799;
}

/* ---------- 详情 ---------- */
.detail-body {
  flex: 1;
  overflow-y: auto;
  padding: 0 16px 12px;
}
.detail-point {
  text-align: center;
  font-size: 32px;
  font-weight: 700;
  color: #07c160;
  padding: 6px 0 0;
  font-variant-numeric: tabular-nums;
}
.detail-point.minus {
  color: #ee0a24;
}
.detail-point.zero {
  color: #646566;
}
.detail-point.off {
  color: #969799;
  text-decoration: line-through;
}
.detail-point .unit {
  font-size: 14px;
  font-weight: 400;
}
.detail-member {
  text-align: center;
  font-size: 14px;
  color: #323233;
  padding: 2px 0 12px;
}
.detail-loading,
.detail-err {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  margin-bottom: 8px;
  border-radius: 8px;
  font-size: 12px;
}
.detail-loading {
  background: #f7f8fa;
  color: #969799;
}
.detail-err {
  background: #fef0f0;
  color: #ee0a24;
  flex-wrap: wrap;
}
.retry-link {
  border: 0;
  background: transparent;
  color: #1989fa;
  font-size: 12px;
  font-family: inherit;
  margin-left: auto;
  padding: 0;
}
.detail-card {
  background: #fff;
  border: 1px solid #f2f3f5;
  border-radius: 12px;
  padding: 4px 12px;
}
.d-row {
  display: flex;
  gap: 10px;
  padding: 9px 0;
  border-bottom: 1px solid #f7f8fa;
  font-size: 13px;
  line-height: 1.5;
}
.d-row:last-child {
  border-bottom: 0;
}
.d-k {
  flex: none;
  width: 76px;
  color: #969799;
}
.d-v {
  flex: 1;
  min-width: 0;
  color: #323233;
  word-break: break-word;
}
.d-v.dim {
  color: #c8c9cc;
}
.d-hint {
  color: #b7791f;
  font-size: 11px;
}
.link {
  color: #1989fa;
}
.d-sec {
  font-size: 12px;
  font-weight: 600;
  color: #646566;
  margin: 14px 2px 8px;
}
.ev-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.ev-item {
  display: flex;
  gap: 8px;
  background: #fff;
  border: 1px solid #f2f3f5;
  border-radius: 10px;
  padding: 9px 10px;
}
.ev-tag {
  flex: none;
  height: 18px;
  line-height: 18px;
  padding: 0 6px;
  border-radius: 4px;
  font-size: 10px;
}
.ev-archive {
  color: #ee0a24;
  background: #fef0f0;
}
.ev-restore {
  color: #07c160;
  background: #f0f9eb;
}
.ev-correct {
  color: #1989fa;
  background: #e8f3ff;
}
.ev-main {
  flex: 1;
  min-width: 0;
}
.ev-content {
  font-size: 12px;
  color: #323233;
  line-height: 1.5;
  word-break: break-word;
}
.ev-meta {
  margin-top: 2px;
  font-size: 10px;
  color: #969799;
}
.attach-card {
  padding: 2px 10px;
}

/* ---------- 修正 ---------- */
.adjust-body {
  flex: 1;
  overflow-y: auto;
  padding: 0 16px 12px;
}
.adjust-member {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 10px;
  background: #f7f8fa;
  border-radius: 10px;
}
.am-name {
  font-size: 14px;
  font-weight: 500;
  color: #323233;
}
.am-cur {
  font-size: 12px;
  color: #646566;
}
.tpl-chips .chip {
  padding: 5px 10px;
}
.date-clear {
  color: #c8c9cc;
}
.adjust-diff {
  margin-top: 14px;
  padding: 10px 12px;
  border-radius: 10px;
  background: #f0f7ff;
}
.diff-title {
  font-size: 12px;
  font-weight: 600;
  color: #1989fa;
  margin-bottom: 4px;
}
.diff-line {
  font-size: 12px;
  color: #323233;
  line-height: 1.7;
}

/* ---------- 空态 / 无权限 ---------- */
.denied-hint {
  margin: 0;
  padding: 0 20px;
  font-size: 12px;
  color: #969799;
  text-align: center;
  line-height: 1.6;
}
.nav-batch {
  margin-right: 16px;
  font-size: 14px;
  color: #1989fa;
}
.nav-more {
  color: #323233;
}
</style>
