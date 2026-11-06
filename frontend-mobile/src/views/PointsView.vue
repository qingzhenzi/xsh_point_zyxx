<script setup lang="ts">
import { onActivated, onMounted, ref, watch } from "vue";
import { showToast } from "vant";
import { myApi, type MyPointLog, type MyPointLogDetail, type MySummary } from "@app/api/my";
import { fmtDate } from "@app/utils/datetime";
import DayGroups from "@app/components/DayGroups.vue";
import PointAttaches from "@app/components/PointAttaches.vue";
import { logDayKey } from "@app/utils/day";
import { useOrgCtx } from "@app/stores/orgctx";
import { createResume, hydrateList, hydrateObj, saveList, trackSync, writeCache } from "@app/utils/dataCache";
import { useLatest, withRefresh } from "@app/composables/latest";

// keep-alive include 依赖组件名（不写则缓存不生效，页面每次切换都重建）
defineOptions({ name: "PointsView" });

const ctx = useOrgCtx();
/** 竞态守卫：切日期/月份/快速刷新时旧响应后到直接丢弃 */
const L = useLatest();   // 流水列表的竞态守卫
const S = useLatest();   // 概要用独立守卫，避免与列表互相作废（列表卡在 loading）

const summary = ref<MySummary | null>(null);
const loadingSummary = ref(false);
const logs = ref<MyPointLog[]>([]);
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const loading = ref(false);
const finished = ref(false);
const refreshing = ref(false);

/** 按天折叠展开状态；重置后仅一天有记录时默认展开 */
const logGroupsActive = ref<string[]>([]);
function soloDayActive() {
  const days = [...new Set(logs.value.map(logDayKey))].sort();
  logGroupsActive.value = days.length ? [days[days.length - 1]] : [];
}

/** 缓存兕底：冷启动/离线先渲染上次数据，角标提示新鲜度 */
const hadCache = ref(false);
/** 进度重放（缓冲式）：重拉数据先攒缓冲不碰列表，补齐到缓存原进度后一次性覆盖，避免先缩回第一页的闪烁 */
const resume = createResume<MyPointLog>();
/** 挂载首拉标志：区分缓存重拉（保持重放）与用户主动刷新（放弃重放直接覆盖） */
let resumeBoot = false;
/** 最近一次成功拉取时间：回访/回前台时超过 60s 才静默重验 */
let lastLoadAt = 0;

async function loadPage(reset = false) {
  const orgId = ctx.orgId;
  if (!orgId) {
    loading.value = false;
    return;
  }
  const s = L.begin();
  if (reset) {
    if (!resumeBoot) resume.abort(); // 用户主动刷新/切日期：放弃重放缓冲，直接覆盖模式
    page.value = 1;
    finished.value = false;
  }
  loading.value = true;
  try {
    const data = await trackSync(() =>
      myApi.pointLogs(orgId, {
        page: page.value,
        pageSize,
        ...(dateFrom.value && { startDate: dateFrom.value }),
        ...(dateTo.value && { endDate: dateTo.value }),
      })
    );
    if (!L.is(s)) return; // 快速切日期/tab 时旧响应后到，丢弃
    total.value = data.total;
    if (resume.active) {
      // 缓冲式重放：补齐到原进度前不触碰列表，避免先缩到一页再逐页增长的闪烁
      const r = resume.push(data.list, data.total, pageSize, page.value);
      finished.value = r.finished;
      page.value = r.page;
      if (r.go) {
        if (!dateFrom.value && !dateTo.value) saveList(`pts:logs:${orgId}`, r.list, total.value, false, r.page);
        void loadPage();
        return;
      }
      logs.value = resume.take(); // 一次性覆盖
      soloDayActive();
    } else {
      logs.value = reset ? data.list : [...logs.value, ...data.list];
      if (logs.value.length >= data.total || data.list.length < pageSize) finished.value = true;
      else page.value += 1;
      if (reset) soloDayActive();
    }
    // 只缓存默认视图（不带日期筛选），筛选结果不入缓存；含续页累计与真实进度页码
    if (!dateFrom.value && !dateTo.value) saveList(`pts:logs:${orgId}`, logs.value, total.value, finished.value, page.value);
    lastLoadAt = Date.now();
    hadCache.value = false;
  } catch (e) {
    resume.abort(); // 重放失败：保留原列表（缓存数据），回归直接覆盖模式
    if (L.is(s) && !hadCache.value) showToast(e instanceof Error ? e.message : "加载失败");
    if (L.is(s)) finished.value = true;
  } finally {
    if (L.is(s)) {
      loading.value = false;
      refreshing.value = false;
    }
  }
}

/* ---------- 流水详情（对齐管理/公开页：点行查看完整信息与附件） ---------- */
const showDetail = ref(false);
const detail = ref<MyPointLogDetail | null>(null);
const detailLoading = ref(false);
function openDetail(l: MyPointLog) {
  detail.value = l;
  showDetail.value = true;
  if (!ctx.orgId) return;
  // 拉取详情补齐快照（变动前后余额/操作人/当时分组）与附件
  detailLoading.value = true;
  myApi
    .pointLogDetail(l.id, ctx.orgId)
    .then((d) => {
      if (detail.value?.id === l.id) detail.value = d;
    })
    .catch(() => {
      /* 保留列表数据展示基础字段 */
    })
    .finally(() => {
      detailLoading.value = false;
    });
}

async function onRefresh() {
  navigator.vibrate?.(10);
  await withRefresh(refreshing, async () => {
    const orgId = ctx.orgId;
    if (orgId) {
      try {
        summary.value = await trackSync(() => myApi.summary(orgId));
        writeCache(`pts:sum:${orgId}`, summary.value);
        lastLoadAt = Date.now();
      } catch {
        /* 概要失败不阻塞流水 */
      }
    }
    await loadPage(true);
  });
}

/* ---------- 时间筛选（对齐桌面 DateRangeQuick 常用区间） ---------- */
type RangeKey = "all" | "today" | "yesterday" | "7d" | "30d" | "thisMonth" | "custom";
const rangeKey = ref<RangeKey>("all");
const dateFrom = ref("");
const dateTo = ref("");
const showDate = ref(false);

function fmtDay(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function addDays(d: Date, n: number) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}
function pickRange(k: RangeKey) {
  rangeKey.value = k;
  const now = new Date();
  const today = fmtDay(now);
  if (k === "today") { dateFrom.value = today; dateTo.value = today; }
  else if (k === "yesterday") { const y = fmtDay(addDays(now, -1)); dateFrom.value = y; dateTo.value = y; }
  else if (k === "7d") { dateFrom.value = fmtDay(addDays(now, -6)); dateTo.value = today; }
  else if (k === "30d") { dateFrom.value = fmtDay(addDays(now, -29)); dateTo.value = today; }
  else if (k === "thisMonth") { dateFrom.value = fmtDay(new Date(now.getFullYear(), now.getMonth(), 1)); dateTo.value = today; }
  else if (k === "all") { dateFrom.value = ""; dateTo.value = ""; }
  else { showDate.value = true; return; }
  loadPage(true);
}
const calMin = new Date(new Date().getFullYear() - 2, 0, 1);
const calMax = new Date(new Date().getFullYear() + 1, 11, 31);
function onCalConfirm(dates: [Date, Date]) {
  dateFrom.value = fmtDay(dates[0]);
  dateTo.value = fmtDay(dates[1]);
  showDate.value = false;
  loadPage(true);
}

/** 拉取个人概要（余额卡）；失败保留缓存/现状，角标示警 */
async function loadSummary() {
  const orgId = ctx.orgId;
  if (!orgId) return;
  const s = S.begin();
  loadingSummary.value = true;
  try {
    const d = await trackSync(() => myApi.summary(orgId));
    if (!S.is(s)) return;
    summary.value = d;
    writeCache(`pts:sum:${orgId}`, summary.value);
  } catch {
    /* 空：保留缓存/现状 */
  } finally {
    if (S.is(s)) loadingSummary.value = false;
  }
}

onMounted(() => {
  const orgId = ctx.orgId;
  // 缓存先行（同步、不等网络）：流水与概要秒显，随后后台覆盖
  if (orgId && !dateFrom.value && !dateTo.value) {
    hadCache.value = hydrateList(`pts:logs:${orgId}`, { list: logs, total, finished, page });
    if (hadCache.value) {
      resume.start(page.value); // 缓存真实进度页码
      soloDayActive();
    }
  }
  hydrateObj<MySummary>(`pts:sum:${orgId}`, (d) => (summary.value = d));
  resumeBoot = true;
  loadPage(true);
  resumeBoot = false;
  loadSummary(); // 网络拉新，不阻塞渲染
  document.addEventListener("visibilitychange", onVisible);
});

// keep-alive 页回访：无条件重验（概要 + 流水第一页）；PWA 回前台仍 60s 节流
let activatedOnce = false;
onActivated(() => {
  if (!activatedOnce) {
    activatedOnce = true;
    return;
  }
  revalidate();
});
function onVisible() {
  if (document.visibilityState === "visible" && Date.now() - lastLoadAt > 60_000) revalidate();
}
function revalidate() {
  const orgId = ctx.orgId;
  if (!orgId) return;
  myApi
    .summary(orgId)
    .then((s) => {
      summary.value = s;
      writeCache(`pts:sum:${orgId}`, s);
    })
    .catch(() => {});  // 缓冲式重验：当前列表进度为目标，补齐后一次性覆盖，不缩水不闪烁
  resume.start(page.value);
  resumeBoot = true;
  loadPage(true);
  resumeBoot = false;
}

// 切组织后（keep-alive 页不重新挂载）：新组织缓存先行，再后台拉新
watch(
  () => ctx.orgId,
  (id, old) => {
    if (!id || id === old) return;
    if (!dateFrom.value && !dateTo.value) {
      hadCache.value = hydrateList(`pts:logs:${id}`, { list: logs, total, finished, page });
      if (hadCache.value) {
        resume.start(page.value);
        soloDayActive();
      }
    }
    hydrateObj<MySummary>(`pts:sum:${id}`, (d) => (summary.value = d));
    resumeBoot = true;
    loadPage(true);
    resumeBoot = false;
    loadSummary();
  }
);

function fmtDate(iso: string) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
</script>

<template>
  <div class="points-page">
    <van-nav-bar title="我的积分" fixed placeholder safe-area-inset-top />
    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <!-- 余额卡（加载中显示骨架） -->
      <div v-if="loadingSummary && !summary" class="balance-card sk-skeleton" aria-hidden="true" style="padding: 18px">
        <div class="sk-block" style="height: 12px; width: 30%; margin-bottom: 10px" />
        <div class="sk-block" style="height: 30px; width: 45%; margin-bottom: 8px" />
        <div class="sk-block" style="height: 11px; width: 55%" />
      </div>
      <div v-else class="balance-card">
        <div class="balance-label">当前余额</div>
        <div class="balance-num">{{ summary?.member.balance ?? "—" }}</div>
        <div class="balance-sub" v-if="summary">{{ summary.org.name }} · 累计 {{ summary.member.logCount }} 笔流水</div>
      </div>

      <!-- 时间筛选 -->
      <div class="chip-row">
        <span class="chip" :class="{ on: rangeKey === 'all' }" @click="pickRange('all')">全部</span>
        <span class="chip" :class="{ on: rangeKey === 'today' }" @click="pickRange('today')">今天</span>
        <span class="chip" :class="{ on: rangeKey === 'yesterday' }" @click="pickRange('yesterday')">昨天</span>
        <span class="chip" :class="{ on: rangeKey === '7d' }" @click="pickRange('7d')">近7天</span>
        <span class="chip" :class="{ on: rangeKey === '30d' }" @click="pickRange('30d')">近30天</span>
        <span class="chip" :class="{ on: rangeKey === 'thisMonth' }" @click="pickRange('thisMonth')">本月</span>
        <span class="chip" :class="{ on: rangeKey === 'custom' }" @click="pickRange('custom')">自定义</span>
      </div>

      <div v-if="loading && !logs.length && !finished" class="sk-skeleton" aria-hidden="true">
      <div v-for="n in 5" :key="n" class="sk-row">
        <div class="sk-block round" style="width: 40px; height: 40px; flex-shrink: 0" />
        <div style="flex: 1">
          <div class="sk-block" style="height: 14px; width: 50%; margin-bottom: 8px" />
          <div class="sk-block" style="height: 12px; width: 80%" />
        </div>
      </div>
    </div>
    <van-list v-show="!loading || logs.length" :loading="loading" :finished="finished" finished-text="没有更多了">
        <DayGroups v-model:active="logGroupsActive" :logs="logs">
          <template #row="{ log }">
            <div class="log-line" @click="openDetail(log)">
              <div class="log-main">
                <div class="log-head">
                  <span class="log-title">{{ log.pointTemplate?.name ?? "积分变动" }}</span>
                  <span class="log-time">{{ fmtDate(log.createdAt) }}</span>
                </div>
                <div class="log-note"><span v-if="log.timeSlot" class="slot-tag">{{ log.timeSlot.name }}</span>{{ log.note || "—" }}<span v-if="log.logDate && fmtDate(log.logDate) !== fmtDate(log.createdAt)" class="log-bizdate">发生 {{ fmtDate(log.logDate) }}</span></div>
              </div>
              <div class="log-point" :class="log.point >= 0 ? 'plus' : 'minus'">
                {{ log.point >= 0 ? "+" : "" }}{{ log.point }}
              </div>
            </div>
          </template>
        </DayGroups>
        <div v-if="!finished && !loading" class="load-more" @click="loadPage()">加载更多</div>
        <van-empty v-if="finished && !logs.length" description="暂无积分流水" />
      </van-list>
    </van-pull-refresh>
    <!-- 自定义日期（日历范围选择） -->
    <van-calendar
      :show="showDate"
      type="range"
      :min-date="calMin"
      :max-date="calMax"
      allow-same-day
      title="选择流水范围"
      color="#1989fa"
      @confirm="onCalConfirm"
      @update:show="(v: boolean) => (showDate = v)"
    />
    <!-- 流水详情（成员端仅看自己的：含变动前后余额/操作人/附件） -->
    <van-popup :show="showDetail" position="bottom" round :style="{ height: '72vh' }" @update:show="(v: boolean) => (showDetail = v)">
      <template v-if="detail">
        <div class="popup-title">流水详情<van-loading v-if="detailLoading" size="14" style="display:inline-block;margin-left:8px;vertical-align:middle" /></div>
        <div class="dt-point" :class="{ minus: detail.point < 0 }">{{ detail.point > 0 ? "+" : "" }}{{ detail.point }} 分</div>
        <van-cell-group inset>
          <van-cell v-if="detail.logDate" title="发生日期" :value="fmtDate(detail.logDate)" />
          <van-cell title="入账时间" :value="new Date(detail.createdAt).toLocaleString()" />
          <van-cell title="备注" :value="detail.note || '—'" />
          <van-cell title="积分模板" :value="detail.snapshot?.templateName ?? detail.pointTemplate?.name ?? '—'" />
          <van-cell title="时段" :value="detail.snapshot?.timeSlotName ?? detail.timeSlot?.name ?? '—'" />
          <van-cell v-if="detail.snapshot?.groups?.length" title="当时分组" :value="detail.snapshot.groups.map((g) => (g.work ? `${g.name}·${g.work}` : g.name)).join('、')" />
          <van-cell v-if="detail.snapshot?.balanceBefore != null" title="变动前余额" :value="String(detail.snapshot.balanceBefore)" />
          <van-cell v-if="detail.snapshot?.balanceAfter != null" title="变动后余额" :value="String(detail.snapshot.balanceAfter)" />
          <van-cell v-if="detail.snapshot?.operator" title="操作人" :value="detail.snapshot.operator.name ?? '系统'" />
        </van-cell-group>
        <template v-if="detail.attachments?.length">
          <div class="form-sec">附件（{{ detail.attachments.length }}）</div>
          <van-cell-group inset>
            <PointAttaches :attachments="detail.attachments" />
          </van-cell-group>
        </template>
      </template>
    </van-popup>
  </div>
</template>

<style scoped>
.points-page { padding-bottom: calc(112px + var(--safe-bottom)); }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.form-sec { font-size: 13px; font-weight: 600; color: #646566; padding: 14px 18px 8px; }
.dt-point { text-align: center; font-size: 28px; font-weight: 700; color: #07c160; padding: 4px 0 12px; }
.dt-point.minus { color: #ee0a24; }
.log-line { cursor: pointer; }
.slot-tag { display: inline-block; margin-right: 6px; padding: 0 6px; border-radius: 4px; background: #e8f3ff; color: #1989fa; font-size: 11px; }
.chip-row { display: flex; gap: 8px; padding: 10px 28px 2px 12px; overflow-x: auto; scrollbar-width: none; -webkit-overflow-scrolling: touch; mask-image: linear-gradient(to right, #000 calc(100% - 26px), transparent); }
.chip-row::-webkit-scrollbar { display: none; }
.load-more { text-align: center; padding: 14px 0 18px; font-size: 13px; color: #1989fa; }
.list-fill { min-height: calc(100vh - 340px); }
.chip { flex-shrink: 0; padding: 5px 12px; border-radius: 14px; background: #fff; border: 1px solid #ebedf0; font-size: 12px; color: #323233; }
.chip.on { border-color: #1989fa; color: #1989fa; background: #e8f3ff; }
.balance-card {
  margin: 10px 12px;
  padding: 22px 18px;
  border-radius: 14px;
  background: linear-gradient(135deg, #1989fa, #3ea6ff);
  color: #fff;
  text-align: center;
}
.balance-label {
  font-size: 13px;
  opacity: 0.85;
}
.balance-num {
  font-size: 42px;
  font-weight: 700;
  margin: 4px 0;
}
.balance-sub {
  font-size: 12px;
  opacity: 0.8;
}
.log-line { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 11px 0; border-bottom: 1px solid #f7f8fa; }
.log-line:last-child { border-bottom: none; }
.log-main { flex: 1; min-width: 0; }
.log-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.log-title {
  font-size: 14px;
  color: #323233;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.log-bizdate {
  display: inline-block;
  margin-left: 6px;
  padding: 0 5px;
  border-radius: 4px;
  background: #eef4ff;
  color: #4a7bd4;
  font-size: 11px;
}
.log-note {
  font-size: 12px;
  color: #646566;
  margin-top: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.log-time {
  font-size: 11px;
  color: #969799;
  flex-shrink: 0;
  white-space: nowrap;
  margin-top: 3px;
}
.log-point {
  font-size: 18px;
  font-weight: 700;
}
.log-point.plus {
  color: #07c160;
}
.log-point.minus {
  color: #ee0a24;
}
</style>
