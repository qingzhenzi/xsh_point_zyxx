<script setup lang="ts">
/** 组织积分流水（全组织）：多维度筛选 + 按天折叠 + 快照详情 + 附件预览下载 + 归档（填原因）/恢复 + CSV 导出（权限 org.point.log，对齐桌面 OrgPointLogs） */
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { showToast, showConfirmDialog } from "vant";
import { orgApi, type PointLog, type PointTemplate, type TimeSlot, type OrgMember } from "@/api";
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
import { useSafeBack } from "@app/composables/navigation";
import { withRefresh } from "@app/composables/latest";

const onBack = useSafeBack();

const router = useRouter();
const route = useRoute();
const ctx = useOrgCtx();

const list = ref<PointLog[]>([]);
const page = ref(1);
const total = ref(0);
/** 初始即 loading：阻止 van-list 在入参应用/组织就绪前抢跑自动加载 */
const loading = ref(true);
const finished = ref(false);
const refreshing = ref(false);
/** 缓存兕底：默认视图（无筛选）结果入缓存，进页先渲染缓存再后台覆盖，真实性由同步角标提示 */
const hadCache = ref(false);
/** 进度重放（缓冲式）：重拉数据先攒缓冲不碰列表，补齐到缓存原进度后一次性覆盖，避免先缩回第一页的闪烁 */
const resume = createResume<PointLog>();

/* ---------- 筛选 ---------- */
const qMemberId = ref("");
const qMemberName = ref("");
const showMemberPick = ref(false);
const memberKw = ref("");
const memberOpts = ref<OrgMember[]>([]);
const qSlotId = ref("");
const qTplId = ref("");
const qDirection = ref<"" | "plus" | "minus">("");
const qType = ref<"" | "active" | "archive">("");
/** 时间口径 + 排序：业务日期/入账日期 × 最新/最早 */
const timeMode = ref<"business-desc" | "business-asc" | "entry-desc" | "entry-asc">("business-desc");
const timeOptions = [
  { text: "业务日↓", value: "business-desc" },
  { text: "业务日↑", value: "business-asc" },
  { text: "入账日↓", value: "entry-desc" },
  { text: "入账日↑", value: "entry-asc" },
];
const timeGroup = computed(() => (timeMode.value.startsWith("entry") ? "entry" : "business"));
const timeOrder = computed<"asc" | "desc">(() => (timeMode.value.endsWith("-asc") ? "asc" : "desc"));
const dateFrom = ref("");
const hasFilter = computed(() => !!(qMemberId.value || qSlotId.value || qTplId.value || qDirection.value || qType.value || dateFrom.value || dateTo.value));
function resetAll() {
  qMemberId.value = "";
  qSlotId.value = "";
  qTplId.value = "";
  qDirection.value = "";
  qType.value = "";
  dateFrom.value = "";
  dateTo.value = "";
  void reload();
}
const dateTo = ref("");
const showDate = ref(false);

/** 卡片上的时段名：优先关联关系，回退快照（历史流水） */
function logSlotName(l: PointLog) {
  return l.timeSlot?.name ?? l.snapshot?.timeSlotName ?? "";
}

function fmtDay(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const calMin = new Date(new Date().getFullYear() - 2, 0, 1);
const calMax = new Date(new Date().getFullYear() + 1, 11, 31);
function onCalConfirm(dates: [Date, Date]) {
  dateFrom.value = fmtDay(dates[0]);
  dateTo.value = fmtDay(dates[1]);
  showDate.value = false;
  reload();
}
function clearDate() {
  dateFrom.value = "";
  dateTo.value = "";
  reload();
}
const slots = ref<TimeSlot[]>([]);
const tpls = ref<PointTemplate[]>([]);

/* 下拉选项必须引用稳定：DropdownMenu 渲染标题时会读子项 props.options，
   若每次渲染产生新数组（内联字面量/.map()）会与菜单渲染互相触发 → 无限递归（生产无保护→卡死）。
   静态项用常量，动态项用 computed 缓存。 */
const directionOptions = [
  { text: "变动", value: "" },
  { text: "加分", value: "plus" },
  { text: "扣分", value: "minus" },
];
const typeOptions = [
  { text: "状态", value: "" },
  { text: "流水", value: "active" },
  { text: "归档", value: "archive" },
];
const slotOptions = computed(() => [
  { text: "时段", value: "" },
  ...slots.value.map((s) => ({ text: s.name, value: s.id })),
]);
const tplOptions = computed(() => [
  { text: "模板", value: "" },
  ...tpls.value.map((t) => ({ text: t.name, value: t.id })),
]);

async function loadOpts() {
  const [s, t] = await Promise.all([
    orgApi.listTimeSlots(ctx.orgId!, { page: 1, pageSize: 100, active: true }).catch(() => null),
    orgApi.listTemplates(ctx.orgId!, { page: 1, pageSize: 100, active: true }).catch(() => null),
  ]);
  slots.value = s?.list ?? [];
  tpls.value = t?.list ?? [];
}

let mTimer: ReturnType<typeof setTimeout> | undefined;
/** 搜索请求代数：快速输入时丢弃旧响应，避免旧结果覆盖新结果 */
let mSeq = 0;
const memberSearching = ref(false);
function onMemberSearch() {
  clearTimeout(mTimer);
  const seq = ++mSeq;
  mTimer = setTimeout(async () => {
    memberSearching.value = true;
    const d = await orgApi.listUsers(ctx.orgId!, { page: 1, pageSize: 20, q: memberKw.value || undefined }).catch(() => null);
    if (seq !== mSeq) return; // 已有更新的搜索
    memberOpts.value = d?.list ?? [];
    memberSearching.value = false;
  }, 300);
}
function pickMember(m: OrgMember | null) {
  qMemberId.value = m?.id ?? "";
  qMemberName.value = m?.name ?? "";
  showMemberPick.value = false;
  reload();
}
function clearMember() {
  qMemberId.value = "";
  qMemberName.value = "";
  reload();
}

/* ---------- 快捷跳转入参（成员管理页「流水」按钮带参进入） ----------
   /org-logs?member=<id>&memberName=<名>&type=archive|active&direction=plus|minus&start=&end= */
function applyRouteQuery() {
  const q = route.query;
  if (typeof q.member === "string" && q.member) {
    qMemberId.value = q.member;
    qMemberName.value = typeof q.memberName === "string" && q.memberName ? q.memberName : "指定成员";
  }
  if (q.type === "archive" || q.type === "active") qType.value = q.type;
  if (q.direction === "plus" || q.direction === "minus") qDirection.value = q.direction;
  if (typeof q.start === "string" && q.start) dateFrom.value = q.start;
  if (typeof q.end === "string" && q.end) dateTo.value = q.end;
}

// setup 阶段同步应用（早于任何子组件触发的自动加载），保证带参进入时首次请求就带筛选
applyRouteQuery();

// 组件被复用（同路由仅 query 变化）时重置筛选并重新应用，保证任意页面跳转都能生效
watch(
  () => route.fullPath,
  () => {
    if (route.name !== "orgLogs") return;
    qMemberId.value = "";
    qMemberName.value = "";
    qType.value = "";
    qDirection.value = "";
    dateFrom.value = "";
    dateTo.value = "";
    applyRouteQuery();
    reload();
  }
);

function query() {
  return {
    ...(qMemberId.value && { orgMemberId: qMemberId.value }),
    ...(qSlotId.value && { timeSlotId: qSlotId.value }),
    ...(qTplId.value && { templateId: qTplId.value }),
    ...(qDirection.value && { direction: qDirection.value }),
    ...(qType.value && { type: qType.value }),
    ...(dateFrom.value && { startDate: dateFrom.value }),
    ...(dateTo.value && { endDate: dateTo.value }),
    order: timeOrder.value,
  };
}

/* ---------- 列表加载（带请求代数守卫） ----------
   筛选切换/下拉刷新/带参重入都会 reload()；若旧筛选的在途分页响应晚于新请求返回，
   会把旧数据追加/覆盖到新列表（表现为「选了成员还看到别人」+ 重复行）。
   reqSeq 使所有旧响应作废：非当前代数的响应一律丢弃。 */
let reqSeq = 0;
async function loadPage() {
  const seq = ++reqSeq;
  if (!ctx.orgId) {
    if (seq === reqSeq) {
      loading.value = false;
      finished.value = true;
    }
    return;
  }
  const curPage = page.value;
  loading.value = true;
  try {
    const d = await trackSync(() => orgApi.listPointLogs(ctx.orgId!, { ...query(), page: curPage, pageSize: 20 }));
    if (seq !== reqSeq) return; // 过期响应：期间已发生筛选切换/刷新，丢弃
    total.value = d.total;
    if (resume.active) {
      // 缓冲式重放：补齐到原进度前不触碰列表，避免先缩到一页再逐页增长的闪烁
      const r = resume.push(d.list, d.total, 20, curPage);
      finished.value = r.finished;
      page.value = r.page;
      if (r.go) {
        if (isDefaultView() && ctx.orgId) saveList(`ologs:${ctx.orgId}`, r.list, total.value, false, r.page); // 中途退出也保留进度
        void loadPage();
        return;
      }
      list.value = resume.take(); // 一次性覆盖
      soloDayActive();
    } else {
      list.value = curPage === 1 ? d.list : [...list.value, ...d.list];
      if (list.value.length >= d.total || d.list.length < 20) finished.value = true;
      else page.value = curPage + 1;
      if (curPage === 1) soloDayActive(); // 重置后：仅一天有记录时默认展开
    }
    // 默认视图入缓存（含续页累计与真实进度页码，恢复时满列表）；筛选结果不入
    if (isDefaultView() && ctx.orgId) saveList(`ologs:${ctx.orgId}`, list.value, total.value, finished.value, page.value);
    hadCache.value = false;
  } catch (e) {
    if (seq !== reqSeq) return;
    resume.abort(); // 重放失败：保留原列表（缓存数据），回归直接覆盖模式
    if (!hadCache.value) showToast(e instanceof Error ? e.message : "加载失败");
    finished.value = true;
  } finally {
    if (seq === reqSeq) loading.value = false;
  }
}

function reload() {
  resume.abort(); // 用户主动筛选/刷新：放弃重放缓冲，直接覆盖模式
  reqSeq++; // 使所有在途请求过期
  page.value = 1;
  finished.value = false;
  list.value = [];
  return loadPage();
}

function onRefresh() {
  navigator.vibrate?.(10);
  void withRefresh(refreshing, async () => {
    await reload();
  });
}

/* ---------- 按天折叠（同公示页：天卡片，仅一天有记录时默认展开） ---------- */
const logGroupsActive = ref<string[]>([]);
function soloDayActive() {
  const keyOf = (l: (typeof list.value)[number]) => (timeGroup.value === "entry" ? dayKey(l.createdAt) : logDayKey(l));
  const days = [...new Set(list.value.map(keyOf))].sort();
  if (!days.length) return (logGroupsActive.value = []);
  // 默认展开“最新/最早”的那一天，与排序口径一致
  logGroupsActive.value = [timeOrder.value === "asc" ? days[0] : days[days.length - 1]];
}

/* ---------- 详情 ---------- */
const showDetail = ref(false);
const detail = ref<PointLog | null>(null);
const detailLoading = ref(false);
function openDetail(l: PointLog) {
  detail.value = l;
  showDetail.value = true;
  // 拉取详情补齐附件等字段
  detailLoading.value = true;
  orgApi
    .getPointLog(l.id)
    .then((d) => {
      if (detail.value?.id === l.id) detail.value = d;
    })
    .catch(() => {
      /* 保留列表数据 */
    })
    .finally(() => {
      detailLoading.value = false;
    });
}

/* ---------- CSV 导出（当前筛选） ---------- */
function exportCsv() {
  if (!ctx.orgId) return;
  const a = document.createElement("a");
  a.href = orgApi.exportPointLogsUrl(ctx.orgId, query());
  a.click();
  navigator.vibrate?.(10);
}

/* ---------- 重算余额（按流水修复成员余额快照；对齐桌面 积分流水→重算余额） ---------- */
const recalcing = ref(false);
async function recalcBalance() {
  if (!ctx.orgId || recalcing.value) return;
  try {
    await showConfirmDialog({
      title: "重算余额",
      message: "按积分流水重新汇总全部成员余额（Point = Σ 有效流水）。\n用于修复历史遗留的余额与流水不一致；正常使用不会漂移。\n\n确定执行？",
    });
  } catch {
    return;
  }
  recalcing.value = true;
  try {
    const d = await orgApi.recalcPointBalance(ctx.orgId);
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
    showToast(e instanceof Error ? e.message : "重算失败");
  } finally {
    recalcing.value = false;
  }
}

/* ---------- 批量归档/恢复（点行勾选；恢复=完整详解弹层，归档=统一原因） ---------- */
const batchMode = ref(false);
const batchSel = ref<string[]>([]);
const batchSelMap = ref(new Map<string, PointLog>());
const batchAll = computed(() => list.value.length > 0 && list.value.every((l) => batchSel.value.includes(l.id)));
const batchActiveCount = computed(() => [...batchSelMap.value.values()].filter((l) => l.active).length);
const batchArchivedCount = computed(() => batchSelMap.value.size - batchActiveCount.value);
function toggleBatch() {
  batchMode.value = !batchMode.value;
  batchSel.value = [];
  batchSelMap.value = new Map();
  navigator.vibrate?.(8);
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
  if (batchAll.value) {
    batchSel.value = [];
    batchSelMap.value = new Map();
  } else {
    batchSel.value = list.value.map((l) => l.id);
    batchSelMap.value = new Map(list.value.map((l) => [l.id, l]));
  }
  navigator.vibrate?.(8);
}
const batchDlg = ref<{ show: boolean; ids: string[] }>({ show: false, ids: [] });
const batchDlgMessage = computed(() => `归档所选 ${batchDlg.value.ids.length} 条流水？归档后不计入余额。`);

/** 批量归档：统一原因 */
function requestBatchArchive() {
  const logs = [...batchSelMap.value.values()].filter((l) => l.active);
  if (!logs.length) return showToast("所选没有可归档的在用流水");
  batchDlg.value = { show: true, ids: logs.map((l) => l.id) };
}

/** 批量恢复/批量修正：逐条可定制的详解弹层（对齐单条恢复/修正的分值/模板/时段/日期/备注） */
const showBatchAdjust = ref(false);
const batchAdjustMode = ref<"restore" | "correct">("restore");
const batchAdjustLogs = ref<PointLog[]>([]);
function openBatchAdjust(mode: "restore" | "correct") {
  const logs = [...batchSelMap.value.values()].filter((l) => (mode === "correct" ? l.active : !l.active));
  if (!logs.length) {
    return showToast(mode === "correct" ? "所选没有可修正的流水" : "所选没有可恢复的已归档流水");
  }
  batchAdjustLogs.value = logs;
  batchAdjustMode.value = mode;
  showBatchAdjust.value = true;
}
/** 批量恢复/修正成功（含部分失败后关闭）：清空勾选并刷新列表 */
function onBatchAdjusted() {
  batchSel.value = [];
  batchSelMap.value = new Map();
  invalidatePointCaches(ctx.orgId);
  reload();
}
async function confirmBatch(reason: string) {
  const { ids } = batchDlg.value;
  try {
    const r = await orgApi.batchArchivePointLog(ids, false, reason);
    navigator.vibrate?.(15);
    if (r.failCount) showToast({ type: "warning", message: `成功 ${r.okCount} · 失败 ${r.failCount}` });
    else showToast({ type: "success", message: `已归档 ${r.okCount} 条` });
    batchDlg.value.show = false;
    batchSel.value = [];
    batchSelMap.value = new Map();
    invalidatePointCaches(ctx.orgId);
    reload();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}

/* ---------- 归档/恢复（原因必填：归档原因入 archiveReason，恢复原因作为该得分的最新备注） ---------- */
const archTarget = ref<PointLog | null>(null);
const showArchReason = ref(false);
const archMode = ref<"archive" | "restore">("archive");
function archMsg(l: PointLog) {
  return archMode.value === "restore"
    ? `恢复「${l.orgMember?.name ?? ""}」的 ${l.point > 0 ? "+" : ""}${l.point} 分记录？恢复原因将作为该得分的最新备注。`
    : `归档「${l.orgMember?.name ?? ""}」的 ${l.point > 0 ? "+" : ""}${l.point} 分记录？归档后不计入余额。`;
}
function toggleArchive(l: PointLog) {
  archTarget.value = l;
  archMode.value = l.active ? "archive" : "restore";
  showArchReason.value = true;
}
async function confirmArchive(reason: string) {
  const l = archTarget.value;
  if (!l) return;
  const restore = archMode.value === "restore";
  try {
    await orgApi.archivePointLog(l.id, restore, reason);
    navigator.vibrate?.(15);
    showToast({ type: "success", message: restore ? "已恢复" : "已归档" });
    if (detail.value?.id === l.id)
      detail.value = restore
        ? { ...detail.value, active: true, archiveReason: null, note: reason }
        : { ...detail.value, active: false, archiveReason: reason };
    invalidatePointCaches(ctx.orgId);
    reload();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}

/* ---------- 修正/恢复（修正：激活流水原地更正；恢复：归档流水恢复并可更正分值/模板/时段/日期/备注；完整留痕） ---------- */
const showAdjust = ref(false);
/** correct 原地修正（激活）/ restore 恢复（归档→激活） */
const adjustMode = ref<"correct" | "restore">("correct");
const adjustLog = ref<PointLog | null>(null);
const adjustPoint = ref(0);
const adjustTplId = ref<string | null>(null);
const adjustSlotId = ref("");
const adjustLogDate = ref("");
const adjustNote = ref("");
const adjustReason = ref("");
const adjusting = ref(false);

/** 发生日期：用项目统一的 van-calendar 选择（替代原生 type=date） */
const showAdjustCal = ref(false);
const adjustCalMin = new Date(new Date().getFullYear() - 5, 0, 1);
const adjustCalMax = new Date(new Date().getFullYear() + 1, 11, 31);
function onAdjustDateConfirm(d: Date | Date[]) {
  adjustLogDate.value = fmtDay(d as Date);
  showAdjustCal.value = false;
}

function openAdjust(l: PointLog) {
  // 详情拉取可能已补充关联对象；优先用 detail
  const d = detail.value?.id === l.id ? detail.value : l;
  adjustMode.value = d.active ? "correct" : "restore";
  adjustLog.value = d;
  adjustPoint.value = d.point;
  adjustTplId.value = d.pointTemplate?.id ?? null;
  adjustSlotId.value = d.timeSlot?.id ?? "";
  adjustLogDate.value = d.logDate ? fmtDate(d.logDate) : "";
  adjustNote.value = d.note ?? "";
  adjustReason.value = "";
  showDetail.value = false;
  showAdjust.value = true;
  navigator.vibrate?.(8);
}

async function doAdjust() {
  const l = adjustLog.value;
  if (!l) return;
  // 恢复（归档→激活）必须填原因；原地修正选填
  if (adjustMode.value === "restore" && !adjustReason.value.trim()) return showToast("恢复原因必填");
  if (!Number.isFinite(adjustPoint.value)) return showToast("请输入有效分值");
  const tpl = tpls.value.find((t) => t.id === adjustTplId.value);
  if (tpl && adjustPoint.value !== 0 && (tpl.minPoint != null || tpl.maxPoint != null)) {
    if (tpl.minPoint != null && adjustPoint.value < tpl.minPoint) return showToast(`分值需不低于 ${tpl.minPoint}`);
    if (tpl.maxPoint != null && adjustPoint.value > tpl.maxPoint) return showToast(`分值需不超过 ${tpl.maxPoint}`);
  }
  adjusting.value = true;
  try {
    const r = await orgApi.archivePointLog(l.id, true, adjustReason.value.trim() || undefined, {
      point: adjustPoint.value,
      ...(adjustTplId.value && { pointTemplateId: adjustTplId.value }),
      ...(adjustSlotId.value && { timeSlotId: adjustSlotId.value }),
      ...(adjustNote.value.trim() && { note: adjustNote.value.trim() }),
      ...(adjustLogDate.value.trim() && { logDate: adjustLogDate.value.trim() }),
    });
    navigator.vibrate?.(15);
    showToast({ type: "success", message: adjustMode.value === "correct" ? "已修正" : "已恢复" });
    adjustLog.value = null;
    showAdjust.value = false;
    // 详情若仍停留在该流水，用返回结果同步（避免再次请求）
    if (detail.value?.id === l.id) detail.value = r.log;
    invalidatePointCaches(ctx.orgId);
    reload();
  } catch (e) {
    showToast(e instanceof Error ? e.message : adjustMode.value === "correct" ? "修正失败" : "恢复失败");
  } finally {
    adjusting.value = false;
  }
}

function goMember(l: PointLog) {
  if (!l.orgMemberId) return;
  router.push(`/members/${l.orgMemberId}`);
}

/** 是否默认视图（无任何筛选）：仅默认视图结果入缓存 */
function isDefaultView() {
  return (
    !qMemberId.value &&
    !qSlotId.value &&
    !qTplId.value &&
    !qDirection.value &&
    !qType.value &&
    !dateFrom.value &&
    !dateTo.value &&
    timeMode.value === "business-desc"
  );
}

onMounted(async () => {
  await ctx.load().catch(() => {});
  loadOpts();
  if (isDefaultView() && ctx.orgId) {
    hadCache.value = hydrateList(`ologs:${ctx.orgId}`, { list, total, finished, page });
    if (hadCache.value) resume.start(page.value); // 缓存真实进度页码（hydrate 已恢复 page ref）
  }
  if (hadCache.value) {
    // 缓存先行：不清列表，重拉第一页并自动补齐到原进度；数据变化时后台覆盖
    page.value = 1;
    finished.value = false;
    loadPage();
  } else {
    reload();
  }
});
</script>

<template>
  <div>
    <van-nav-bar title="积分流水" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack">
      <template #right>
        <span class="nav-batch" @click="toggleBatch">{{ batchMode ? "取消" : "批量" }}</span>
        <van-icon name="description" size="18" @click="exportCsv" />
        <van-icon name="balance-o" size="18" :class="{ spin: recalcing }" @click="recalcBalance" />
      </template>
    </van-nav-bar>

    <!-- 筛选区 -->
    <div class="filter-bar">
      <div class="f-row" @click="showMemberPick = true">
        <van-icon name="friends-o" />
        <span :class="{ dim: !qMemberName }">{{ qMemberName || "全部成员" }}</span>
        <van-icon v-if="qMemberName" name="clear" class="clr" @click.stop="clearMember" />
      </div>
      <van-dropdown-menu>
        <van-dropdown-item v-model="qDirection" :options="directionOptions" @change="reload" />
        <van-dropdown-item v-model="qType" :options="typeOptions" @change="reload" />
        <van-dropdown-item v-model="qSlotId" :options="slotOptions" @change="reload" />
        <van-dropdown-item v-model="qTplId" :options="tplOptions" @change="reload" />
        <van-dropdown-item v-model="timeMode" :options="timeOptions" @change="reload" />
      </van-dropdown-menu>
      <div class="f-row" @click="showDate = true">
        <van-icon name="calendar-o" />
        <span :class="{ dim: !dateFrom && !dateTo }">{{ dateFrom || dateTo ? `${dateFrom || "…"} ~ ${dateTo || "…"}` : "全部时间" }}</span>
        <van-icon v-if="dateFrom || dateTo" name="close" class="f-clear" @click.stop="clearDate" />
      </div>
    </div>

    <!-- 列表（按天折叠，同公示页） -->
    <van-pull-refresh v-model="refreshing" @refresh="onRefresh" :style="batchMode ? 'padding-bottom: 72px' : ''">
      <van-list :loading="loading" :finished="finished" finished-text="没有更多了">
        <DayGroups v-model:active="logGroupsActive" :logs="list" :by="timeGroup" :order="timeOrder">
          <template #row="{ log }">
            <van-swipe-cell :key="log.id" class="dg-swipe">
              <div class="log-row" @click="batchMode ? toggleBatchRow(log) : openDetail(log)">
                <span v-if="batchMode" class="batch-check">
                  <van-icon :name="batchSel.includes(log.id) ? 'checked' : 'circle'" :class="{ on: batchSel.includes(log.id) }" />
                </span>
                <span class="log-point" :class="{ minus: log.point < 0 }">{{ log.point > 0 ? "+" : "" }}{{ log.point }}</span>
                <div class="log-mid">
                  <div class="log-head">
                    <span class="log-name">
                      {{ log.orgMember?.name ?? log.snapshot?.memberName ?? "未知成员" }}
                      <van-tag v-if="!log.active" plain type="warning" class="arch-tag">已归档</van-tag>
                    </span>
                    <span class="log-time">{{ new Date(log.createdAt).toLocaleTimeString() }}</span>
                  </div>
                  <div class="log-sub">
                    <span v-if="logSlotName(log)" class="slot-tag">{{ logSlotName(log) }}</span>
                    {{ log.note || log.snapshot?.templateName || log.pointTemplate?.name || "积分变动" }}
                    <span v-if="log.logDate && fmtDate(log.logDate) !== fmtDate(log.createdAt)" class="log-bizdate">发生 {{ fmtDate(log.logDate) }}</span>
                    <span v-if="log.attachments?.length" class="att-count">📎{{ log.attachments.length }}</span>
                  </div>
                </div>
              </div>
              <template #right>
                <van-button v-if="!batchMode" square :type="log.active ? 'danger' : 'success'" :text="log.active ? '归档' : '恢复'" class="sq" @click="log.active ? toggleArchive(log) : openAdjust(log)" />
              </template>
            </van-swipe-cell>
          </template>
        </DayGroups>
        <div v-if="!finished && !loading" class="load-more" @click="loadPage()">加载更多</div>
        <van-empty v-if="finished && !list.length" description="没有符合条件的流水" :image-size="70"><van-button v-if="hasFilter" size="small" round plain type="primary" @click="resetAll">清除筛选</van-button></van-empty>
      </van-list>
    </van-pull-refresh>

    <!-- 批量模式底部悬浮操作条 -->
    <div v-if="batchMode" class="batch-bar safe-bottom">
      <div class="batch-left" @click="toggleBatchAll">
        <van-icon :name="batchAll ? 'checked' : 'circle'" :class="{ on: batchAll }" />
        <span>全选（{{ batchSel.length }}）</span>
      </div>
      <van-button size="small" round type="primary" :disabled="!batchActiveCount" @click="openBatchAdjust('correct')">修正（{{ batchActiveCount }}）</van-button>
      <van-button size="small" round type="danger" :disabled="!batchActiveCount" @click="requestBatchArchive()">归档（{{ batchActiveCount }}）</van-button>
      <van-button size="small" round type="success" :disabled="!batchArchivedCount" @click="openBatchAdjust('restore')">恢复（{{ batchArchivedCount }}）</van-button>
    </div>

    <!-- 批量归档（统一原因） -->
    <ArchiveReasonDialog
      :show="batchDlg.show"
      title="批量归档"
      :message="batchDlgMessage"
      placeholder="填写归档原因"
      confirm-text="确认归档"
      @update:show="(v: boolean) => (batchDlg.show = v)"
      @confirm="confirmBatch"
    />

    <!-- 批量恢复/修正（逐条可更正分值/模板/时段/日期/备注） -->
    <BatchAdjustSheet
      v-model:show="showBatchAdjust"
      :mode="batchAdjustMode"
      :logs="batchAdjustLogs"
      :templates="tpls"
      :slots="slots"
      @done="onBatchAdjusted"
    />

    <!-- 成员选择 -->
    <van-popup :show="showMemberPick" position="bottom" round :style="{ height: '60vh' }" @update:show="(v: boolean) => !v && (showMemberPick = false)">
      <div class="popup-title">选择成员</div>
      <van-search v-model="memberKw" placeholder="搜索成员" @update:model-value="onMemberSearch" />
      <div class="pick-list">
        <div class="pick-item" @click="pickMember(null)"><span class="dim">全部成员</span></div>
        <div v-for="m in memberOpts" :key="m.id" class="pick-item" :class="{ on: m.id === qMemberId }" @click="pickMember(m)">
          <span><HighlightText :text="m.name" :query="memberKw" /></span>
          <van-icon v-if="m.id === qMemberId" name="success" color="#1989fa" />
        </div>
        <div v-if="memberSearching" class="pick-empty">搜索中…</div>
        <div v-else-if="memberKw && !memberOpts.length" class="pick-empty">没有找到「{{ memberKw }}」</div>
      </div>
    </van-popup>

    <!-- 日期范围（日历选择） -->
    <van-calendar
      :show="showDate"
      type="range"
      :min-date="calMin"
      :max-date="calMax"
      allow-same-day
      title="选择流水时间范围"
      color="#1989fa"
      @confirm="onCalConfirm"
      @update:show="(v: boolean) => (showDate = v)"
    />

    <!-- 归档原因 -->
    <ArchiveReasonDialog
      v-model:show="showArchReason"
      :title="archMode === 'restore' ? '恢复流水' : '归档流水'"
      :message="archTarget ? archMsg(archTarget) : ''"
      :placeholder="archMode === 'restore' ? '填写恢复原因（作为该得分的最新备注）' : '填写归档原因'"
      :confirm-text="archMode === 'restore' ? '确认恢复' : '确认归档'"
      :confirm-type="archMode === 'restore' ? 'primary' : 'danger'"
      @confirm="confirmArchive"
    />

    <!-- 详情 -->
    <van-popup :show="showDetail" position="bottom" round :style="{ height: '72vh' }" @update:show="(v: boolean) => !v && (showDetail = false)">
      <template v-if="detail">
        <div class="popup-title">流水详情</div>
        <div class="dt-point" :class="{ minus: detail.point < 0 }">{{ detail.point > 0 ? "+" : "" }}{{ detail.point }} 分</div>
        <van-cell-group inset>
          <van-cell title="成员" :value="detail.orgMember?.name ?? detail.snapshot?.memberName" is-link @click="goMember(detail)" />
          <van-cell v-if="detail.logDate" title="发生日期" :value="fmtDate(detail.logDate)" />
          <van-cell title="入账时间" :value="new Date(detail.createdAt).toLocaleString()" />
          <van-cell title="备注" :value="detail.note || '—'" />
          <van-cell title="积分模板" :value="detail.snapshot?.templateName ?? detail.pointTemplate?.name ?? '—'" />
          <van-cell title="时段" :value="detail.snapshot?.timeSlotName ?? detail.timeSlot?.name ?? '—'" />
          <van-cell v-if="detail.snapshot?.groups?.length" title="当时分组" :value="detail.snapshot.groups.map((g) => (g.work ? `${g.name}·${g.work}` : g.name)).join('、')" />
          <van-cell v-if="detail.snapshot" title="变动前余额" :value="String(detail.snapshot.balanceBefore)" />
          <van-cell v-if="detail.snapshot" title="变动后余额" :value="String(detail.snapshot.balanceAfter)" />
          <van-cell v-if="detail.snapshot?.operator" title="操作人" :value="detail.snapshot.operator.name ?? '系统'" />
          <van-cell v-if="!detail.active" title="归档原因" :value="detail.archiveReason || '—'" />
        </van-cell-group>
        <template v-if="detail.events?.length">
          <div class="form-sec">变动记录</div>
          <van-cell-group inset>
            <van-cell v-for="ev in detail.events" :key="ev.id">
              <template #title>
                <span class="ev-tag" :class="{ off: ev.type === 'archive' }">{{ ev.type === "restore" ? "恢复" : "归档" }}</span>{{ ev.content || "—" }}
              </template>
              <template #label>{{ ev.operatorName ?? "系统" }} · {{ new Date(ev.createdAt).toLocaleString() }}</template>
            </van-cell>
          </van-cell-group>
        </template>
        <template v-if="detail.attachments?.length">
          <div class="form-sec">附件（{{ detail.attachments.length }}）</div>
          <van-cell-group inset>
            <PointAttaches :attachments="detail.attachments" />
          </van-cell-group>
        </template>
        <div class="popup-foot safe-bottom">
          <van-button v-if="detail.active" block round type="primary" @click="openAdjust(detail)">修正此流水</van-button>
          <van-button
            block
            round
            :type="detail.active ? 'danger' : 'success'"
            @click="detail.active ? toggleArchive(detail) : openAdjust(detail)"
          >
            {{ detail.active ? "归档此流水" : "恢复此流水" }}
          </van-button>
        </div>
      </template>
    </van-popup>

    <!-- 修正流水（激活流水原地更正分值/模板/时段/日期/备注；完整留痕） -->
    <van-popup :show="showAdjust" position="bottom" round :style="{ maxHeight: '92vh' }" @update:show="(v: boolean) => (showAdjust = v)">
      <div class="popup-title">{{ adjustMode === "correct" ? "修正流水" : "恢复流水" }}</div>
      <div class="correct-body">
        <div class="field-label">成员</div>
        <div class="correct-member">{{ adjustLog?.orgMember?.name ?? adjustLog?.snapshot?.memberName ?? "" }}</div>

        <div class="field-label">分值（正数加分，负数扣分，0 分仅记录）</div>
        <PointField v-model="adjustPoint" placeholder="正=加分 负=扣分" />

        <div class="field-label">积分模板</div>
        <div class="tpl-chips">
          <span class="tpl-chip" :class="{ on: adjustTplId === null }" @click="adjustTplId = null">保持当前</span>
          <span v-for="t in tpls" :key="t.id" class="tpl-chip" :class="{ on: adjustTplId === t.id }" @click="adjustTplId = t.id">
            {{ t.name }}
            <em class="tpl-pt">{{ t.minPoint == null && t.maxPoint == null ? t.point : `${t.minPoint ?? "−"}~${t.maxPoint ?? "+"}` }}</em>
          </span>
        </div>

        <div class="field-label">时段（选填）</div>
        <div class="chips">
          <span class="chip" :class="{ on: !adjustSlotId }" @click="adjustSlotId = ''">保持当前</span>
          <span v-for="s in slots" :key="s.id" class="chip" :class="{ on: adjustSlotId === s.id }" @click="adjustSlotId = s.id">{{ s.name }}</span>
        </div>

        <div class="field-label">发生日期（选填，不填则保留原日期）</div>
        <van-field :model-value="adjustLogDate" readonly is-link placeholder="保持原日期" @click="showAdjustCal = true">
          <template #button>
            <van-icon v-if="adjustLogDate" name="clear" class="date-clear" @click.stop="adjustLogDate = ''" />
          </template>
        </van-field>

        <div class="field-label">备注（选填）</div>
        <van-field v-model="adjustNote" type="textarea" rows="2" autosize placeholder="备注（将记入流水）" />

        <div class="field-label">{{ adjustMode === "correct" ? "修正说明（选填，将作为变更留痕）" : "恢复原因（必填，将作为变更留痕）" }}</div>
        <van-field
          v-model="adjustReason"
          type="textarea"
          rows="2"
          autosize
          :maxlength="100"
          show-word-limit
          :placeholder="adjustMode === 'correct' ? '说明修正理由' : '说明恢复理由，如「原扣分误操作已更正」'"
        />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round plain @click="showAdjust = false">取消</van-button>
        <van-button block round type="primary" :loading="adjusting" @click="doAdjust">{{ adjustMode === "correct" ? "确认修正" : "确认恢复" }}</van-button>
      </div>
    </van-popup>

    <!-- 发生日期选择（项目统一 van-calendar，替代原生 type=date） -->
    <van-calendar
      :show="showAdjustCal"
      type="single"
      :min-date="adjustCalMin"
      :max-date="adjustCalMax"
      :allow-same-day="true"
      title="选择发生日期"
      color="#1989fa"
      @confirm="onAdjustDateConfirm"
      @update:show="(v: boolean) => (showAdjustCal = v)"
    />
  </div>
</template>

<style scoped>
.filter-bar { padding: 8px 12px 0; }
.f-row {
  display: flex; align-items: center; gap: 6px;
  background: #fff; border-radius: 8px; padding: 9px 12px;
  font-size: 13px; color: #323233; margin-bottom: 6px;
}
.f-row .dim { color: #c8c9cc; }
.f-row .clr { color: #c8c9cc; }
.f-row .f-clear { color: #c8c9cc; margin-left: auto; }
.nav-batch { margin-right: 14px; font-size: 14px; color: #1989fa; cursor: pointer; }
/* 导航栏右侧图标间距 + 重算中转圈 */
.van-nav-bar .van-icon { margin-left: 14px; cursor: pointer; }
.van-nav-bar .van-icon.spin { animation: icon-spin 0.9s linear infinite; }
@keyframes icon-spin {
  to { transform: rotate(360deg); }
}
.batch-check { display: inline-flex; flex: none; cursor: pointer; }
.batch-check .van-icon { font-size: 20px; color: #c8c9cc; }
.batch-check .van-icon.on { color: #1989fa; }
.batch-bar {
  position: fixed;
  left: 12px;
  right: 12px;
  bottom: calc(12px + var(--safe-bottom, 0px));
  display: flex;
  align-items: center;
  gap: 8px;
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(6px);
  border-radius: 24px;
  padding: 8px 14px;
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.12);
  z-index: 10;
}
.batch-left { display: flex; align-items: center; gap: 6px; font-size: 13px; color: #323233; flex: 1; cursor: pointer; }
.batch-left .van-icon { font-size: 20px; color: #c8c9cc; }
.batch-left .van-icon.on { color: #1989fa; }
.log-row { display: flex; align-items: flex-start; gap: 10px; background: #fff; border-radius: 10px; padding: 11px 12px; margin-bottom: 6px; }
.load-more { text-align: center; padding: 14px 0 18px; font-size: 13px; color: #1989fa; }
.list-fill { min-height: calc(100vh - 300px); }
.dg-swipe { border-radius: 12px; overflow: hidden; }
.log-point { font-size: 17px; font-weight: 700; color: #07c160; min-width: 42px; padding-top: 2px; }
.log-point.minus { color: #ee0a24; }
.log-mid { flex: 1; min-width: 0; }
.log-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.log-name { flex: 1; min-width: 0; font-size: 14px; font-weight: 500; color: #323233; display: flex; align-items: center; gap: 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.arch-tag { transform: scale(0.85); }
.log-sub { margin-top: 3px; font-size: 12px; color: #646566; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.log-sub .att-count { color: #1989fa; }
.log-bizdate {
  display: inline-block;
  margin-left: 6px;
  padding: 0 5px;
  border-radius: 4px;
  background: #eef4ff;
  color: #4a7bd4;
  font-size: 11px;
}
.slot-tag {
  display: inline-block;
  font-size: 11px;
  line-height: 16px;
  color: #1989fa;
  background: #e8f3ff;
  border-radius: 4px;
  padding: 0 5px;
  margin-right: 5px;
  vertical-align: 1px;
}
.log-time { font-size: 11px; color: #969799; flex-shrink: 0; white-space: nowrap; }
.sq { height: 100%; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + max(var(--app-kb), var(--safe-bottom))); }
.form-sec { font-size: 13px; font-weight: 600; color: #646566; padding: 14px 18px 8px; }
.ev-tag { display: inline-block; margin-right: 6px; padding: 0 6px; border-radius: 4px; font-size: 11px; color: #07c160; background: #f0f9eb; }
.ev-tag.off { color: #ee0a24; background: #fef0f0; }
.pick-list { max-height: 40vh; overflow-y: auto; padding-bottom: 12px; }
.pick-item { display: flex; justify-content: space-between; align-items: center; padding: 12px 20px; font-size: 14px; color: #323233; }
.pick-item:active { background: #f2f3f5; }
.pick-item.on { color: #1989fa; }
.pick-item .dim { color: #969799; }
.pick-empty { padding: 18px 20px; font-size: 13px; color: #969799; text-align: center; }
.dt-point { text-align: center; font-size: 28px; font-weight: 700; color: #07c160; padding: 4px 0 12px; }
.dt-point.minus { color: #ee0a24; }

/* ---- 修正流水弹层 ---- */
.correct-body { overflow-y: auto; padding: 0 16px 12px; }
.field-label { margin: 12px 0 6px; font-size: 13px; color: #646566; }
.correct-member { padding: 10px; background: #f7f8fa; border-radius: 8px; font-size: 13px; color: #323233; }
.date-clear { color: #c8c9cc; font-size: 16px; }
.tpl-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 8px; }
.tpl-chip { display: inline-flex; align-items: center; gap: 4px; border: 1px solid #dcdee0; border-radius: 8px; padding: 6px 10px; font-size: 13px; color: #323233; cursor: pointer; }
.tpl-chip.on { border-color: #1989fa; color: #1989fa; background: #e8f3ff; }
.tpl-chip em { font-style: normal; color: #969799; margin-left: 4px; font-size: 12px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; padding-bottom: 6px; }
.chip { padding: 7px 13px; border-radius: 16px; background: #fff; border: 1px solid #ebedf0; font-size: 13px; color: #323233; cursor: pointer; }
.chip.on { border-color: #1989fa; color: #1989fa; background: #e8f3ff; }
</style>
