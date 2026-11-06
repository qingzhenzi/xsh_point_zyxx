<script setup lang="ts">
import { computed, onActivated, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { showToast } from "vant";
import { orgApi, type Schedule } from "@/api";
import { fmtDateTime } from "@app/utils/datetime";
import { useOrgCtx } from "@app/stores/orgctx";
import { createResume, hydrateList, saveList, trackSync } from "@app/utils/dataCache";
import { useLatest, withRefresh } from "@app/composables/latest";

// keep-alive include 依赖组件名（不写则缓存不生效，页面每次切换都重建）
defineOptions({ name: "ScheduleView" });

const router = useRouter();
const ctx = useOrgCtx();
/** 竞态守卫：切筛选/月份/代打卡视图时旧响应后到直接丢弃 */
const L = useLatest();

const items = ref<Schedule[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 15;
const finished = ref(false);
const refreshing = ref(false);
const loading = ref(false);
const status = ref<"all" | "pending" | "done" | "failed">("all");
const memberName = ref("");
const q = ref("");
const expired = ref<"" | "1">("");
/** 1 = 查看我被授权代打卡的日程（schedule_proxy_submitter 授权） */
const proxy = ref<"" | "1">("");

const STATUS: Record<string, { text: string; type: "primary" | "success" | "danger" | "warning" }> = {
  pending: { text: "待处理", type: "warning" },
  done: { text: "已完成", type: "success" },
  failed: { text: "失败", type: "danger" },
  error: { text: "异常", type: "danger" },
};

/** 缓存兕底：冷启动/离线时先渲染上次成功的数据，避免每次都白屏等服务器 */
const hadCache = ref(false);
/** 进度重放（缓冲式）：重拉数据先攒缓冲不碰列表，补齐到缓存原进度后一次性覆盖，避免先缩回第一页的闪烁 */
const resume = createResume<Schedule>();
/** 挂载首拉标志：区分缓存重拉（保持重放）与用户主动刷新/筛选（放弃重放直接覆盖） */
let resumeBoot = false;
/** 最近一次成功拉取时间：回访/回前台时超过 60s 才静默重验 */
let lastLoadAt = 0;
/** 默认视图（无状态筛选/搜索/代打卡/过期标记）：仅此结果入缓存，避免筛选态污染缓存 */
function isDefaultView() {
  return status.value === "all" && !q.value && !expired.value && !proxy.value;
}
/** 静默重验（挂载/回访/回前台/切组织）：当前列表进度为目标，缓冲式补齐，不缩水不闪烁 */
function revalidate() {
  resume.start(page.value);
  resumeBoot = true;
  loadPage(true);
  resumeBoot = false;
}

async function loadPage(reset = false) {
  const orgId = ctx.orgId;
  if (!orgId) return;
  if (proxy.value === "1") return loadProxyAll();
  const s = L.begin();
  if (reset) {
    if (!resumeBoot) resume.abort(); // 用户主动刷新/筛选/搜索：放弃重放缓冲，直接覆盖模式
    page.value = 1;
    finished.value = false;
  }
  loading.value = true;
  try {
    const data = await trackSync(() =>
      orgApi.mySchedule.list(orgId, {
        page: page.value,
        pageSize,
        status: status.value === "all" ? undefined : status.value,
        q: q.value || undefined,
        ...(expired.value && { expired: "1" }),
        ...(proxy.value === "1" && { proxy: "1" }),
      })
    );
    if (!L.is(s)) return; // 快速切筛选/月份时旧响应后到，丢弃（列表与筛选不符的根因）
    memberName.value = data.memberName ?? memberName.value;
    total.value = data.total;
    if (resume.active) {
      // 缓冲式重放：补齐到原进度前不触碰列表，避免先缩到一页再逐页增长的闪烁
      const r = resume.push(data.list, data.total, pageSize, page.value);
      finished.value = r.finished;
      page.value = r.page;
      if (r.go) {
        if (isDefaultView()) saveList(`sched:${orgId}`, r.list, total.value, false, r.page);
        void loadPage();
        return;
      }
      items.value = resume.take(); // 一次性覆盖
    } else {
      items.value = reset ? data.list : [...items.value, ...data.list];
      if (items.value.length >= data.total || data.list.length < pageSize) finished.value = true;
      else page.value += 1;
    }
    // 只缓存默认视图；含续页累计与真实进度页码
    if (isDefaultView()) saveList(`sched:${orgId}`, items.value, total.value, finished.value, page.value);
    lastLoadAt = Date.now();
    hadCache.value = false;
  } catch (e) {
    // 有缓存兕底时静默（角标已提示「缓存数据」），避免每次离线都弹 toast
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

/** 代打卡视图：全量拉取授权日程后按批次聚合（同批次可能跨页，分页聚合会把同一组拆成多卡）。
 *  数据仅来自 proxy=1（后端按授权过滤，无越权面）；非默认视图不入缓存（缓存三原则）。 */
async function loadProxyAll() {
  const orgId = ctx.orgId;
  if (!orgId) return;
  const s = L.begin();
  loading.value = true;
  try {
    const first = await trackSync(() => orgApi.mySchedule.list(orgId, { page: 1, pageSize: 100, proxy: "1" }));
    if (!L.is(s)) return;
    const all: Schedule[] = [...first.list];
    let total = first.total;
    for (let p = 2; all.length < total && p <= 10; p++) {
      const d = await trackSync(() => orgApi.mySchedule.list(orgId, { page: p, pageSize: 100, proxy: "1" }));
      if (!L.is(s)) return; // 中途切走即中止后续分页
      all.push(...d.list);
      total = d.total;
    }
    items.value = all;
    total.value = total;
    finished.value = true;
    page.value = 1;
    lastLoadAt = Date.now();
    hadCache.value = false;
  } catch (e) {
    if (L.is(s) && !hadCache.value) showToast(e instanceof Error ? e.message : "加载失败");
    if (L.is(s)) finished.value = true;
  } finally {
    if (L.is(s)) {
      loading.value = false;
      refreshing.value = false;
    }
  }
}

function onRefresh() {
  navigator.vibrate?.(10);
  void withRefresh(refreshing, () => loadPage(true));
}

let searchTimer: ReturnType<typeof setTimeout> | undefined;
function onSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadPage(true), 350);
}

function switchStatus(s: typeof status.value) {
  if (s === "proxy") {
    // 我代打卡：列表来源切换（后端 proxy=1）；选中时清过期开关
    proxy.value = proxy.value === "1" ? "" : "1";
    if (proxy.value === "1") expired.value = "";
  } else if (s === "expired") {
    // 已过期是独立开关：再次点击取消；选中时清状态（后端 expired=1 强制仅 pending+过期，status 会被忽略）
    expired.value = expired.value === "1" ? "" : "1";
    if (expired.value === "1") status.value = "all";
  } else {
    status.value = s;
  }
  loadPage(true);
}

function openDetail(item: Schedule) {
  router.push(`/schedule/${item.id}`);
}

const emptyText = computed(() => (proxy.value === "1" ? "暂无待代打卡的日程" : ctx.org ? "当前组织暂无日程" : "请先在「我的」中选择组织"));

/** 跳转日程管理并直接打开新建面板（需 org.schedule.submit，成员级权限亦可） */
function goCreate() {
  navigator.vibrate?.(10);
  router.push({ path: "/schedule-manage", query: { create: "1" } });
}

/** 代打卡视图按批次聚合：同 batchId（同一次创建的组日程）合为一张卡；单条授权仍走原详情页。 */
const proxyGroups = computed(() => {
  if (proxy.value !== "1") return null;
  const map = new Map<string, { key: string; batchId: string | null; title: string; rows: Schedule[] }>();
  for (const it of items.value) {
    const key = it.batchId ? `batch:${it.batchId}` : `single:${it.id}`;
    let g = map.get(key);
    if (!g) {
      g = { key, batchId: it.batchId, title: it.title, rows: [] };
      map.set(key, g);
    }
    g.rows.push(it);
  }
  return [...map.values()].map((g) => ({
    ...g,
    done: g.rows.filter((r) => r.status === "done").length,
    auditing: g.rows.filter((r) => r.status === "pending" && r.openAwaiting).length,
  }));
});

function openGroup(g: NonNullable<ReturnType<typeof proxyGroups>>[number]) {
  // 批次仅 1 条被授权：不暴露批次规模，直接走单条详情页
  if (g.batchId && g.rows.length > 1) router.push(`/schedule/proxy/${g.batchId}`);
  else openDetail(g.rows[0]);
}

onMounted(() => {
  if (isDefaultView()) {
    hadCache.value = hydrateList(`sched:${ctx.orgId}`, { list: items, total, finished, page });
  }
  revalidate(); // 内含 resume.start（缓存恢复的真实进度页码）+ 首拉
  document.addEventListener("visibilitychange", onVisible);
});

// keep-alive 页回访：无条件重验（缓冲式补齐，不缩水）；PWA 回前台仍 60s 节流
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

// 切组织后（keep-alive 页不重新挂载）重新加载新组织数据，避免残留旧组织列表
watch(
  () => ctx.orgId,
  (id, old) => {
    if (!id || id === old) return;
    if (isDefaultView()) {
      hadCache.value = hydrateList(`sched:${id}`, { list: items, total, finished, page });
    }
    revalidate();
  }
);
</script>

<template>
  <div class="schedule-page">
    <van-nav-bar title="我的日程" fixed placeholder safe-area-inset-top>
      <template #right>
        <span v-if="ctx.perm('org.schedule.submit')" class="nav-create" @click="goCreate">＋ 创建</span>
      </template>
    </van-nav-bar>
    <van-search v-model="q" placeholder="搜索日程标题/备注" @update:model-value="onSearch" />
    <div class="status-chips">
      <van-tag
        v-for="s in [
          ['all', '全部'],
          ['pending', '待处理'],
          ['done', '已完成'],
          ['failed', '失败'],
          ['expired', '已过期'],
          ['proxy', '我代打卡'],
        ]"
        :key="s[0]"
        size="large"
        :type="(s[0] === 'expired' ? expired === '1' : s[0] === 'proxy' ? proxy === '1' : status === s[0] && expired !== '1' && proxy !== '1') ? 'primary' : 'default'"
        class="chip"
        @click="switchStatus(s[0] as typeof status)"
      >
        {{ s[1] }}
      </van-tag>
    </div>

    <!-- 首屏骨架屏：数据加载中显示明显的等待动画 -->
    <div v-if="loading && !items.length" class="sk-skeleton" aria-hidden="true">
      <div v-for="n in 4" :key="n" class="sk-card">
        <div class="sk-block" style="height: 15px; width: 55%; margin-bottom: 10px" />
        <div class="sk-block" style="height: 12px; width: 80%; margin-bottom: 8px" />
        <div class="sk-block" style="height: 12px; width: 40%" />
      </div>
    </div>

    <van-pull-refresh v-show="!loading || items.length" v-model="refreshing" @refresh="onRefresh">
      <van-list
        v-model:loading="loading"
        :finished="finished"
        finished-text="没有更多了"
        @update:loading="(v: boolean) => v && !refreshing && loadPage()"
      >
        <!-- 代打卡视图：批次聚合卡片 -->
        <template v-if="proxyGroups">
          <div v-for="g in proxyGroups" :key="g.key" class="m-card sch-card" @click="openGroup(g)">
            <div class="sch-top">
              <span class="sch-title">{{ g.title }}</span>
              <span class="sch-tags">
                <van-tag plain type="primary">代打卡</van-tag>
                <van-tag v-if="g.rows.length > 1" plain type="warning">{{ g.rows.length }} 人</van-tag>
              </span>
            </div>
            <div class="sch-meta">
              <span>已完成 {{ g.done }}/{{ g.rows.length }}</span>
              <span v-if="g.auditing" class="pending-count">审核中 {{ g.auditing }}</span>
              <span v-if="g.rows.length === 1 && g.rows[0].orgMember?.name" class="proxy-owner">为 {{ g.rows[0].orgMember!.name }}</span>
              <span v-else-if="g.rows.length > 1" class="proxy-owner">
                {{ g.rows.slice(0, 3).map((r) => r.orgMember?.name ?? "?").join("、") }}{{ g.rows.length > 3 ? " 等" : "" }}
              </span>
            </div>
            <div class="sch-foot">
              <span>{{ g.rows.length > 1 ? "组日程 · 点击进入代打卡" : "点击查看详情" }}</span>
              <span v-if="g.rows[0].expireTime" class="expire">到期 {{ fmtDateTime(g.rows[0].expireTime!) }}</span>
            </div>
          </div>
        </template>
        <!-- 普通视图：我的日程 -->
        <template v-else>
          <div v-for="item in items" :key="item.id" class="m-card sch-card" @click="openDetail(item)">
          <div class="sch-top">
            <span class="sch-title">{{ item.title }}</span>
            <span class="sch-tags">
              <van-tag v-if="proxy === '1'" plain type="primary">代打卡</van-tag>
              <van-tag v-if="item.status === 'pending' && item.openRejected" plain type="danger">已驳回可重提</van-tag>
              <van-tag v-else-if="item.status === 'pending' && item.openAwaiting" plain type="warning">审核中</van-tag>
              <van-tag :type="STATUS[item.status]?.type ?? 'default'">{{ STATUS[item.status]?.text ?? item.status }}</van-tag>
            </span>
          </div>
          <div class="sch-meta">
            <span v-if="proxy === '1' && item.orgMember?.name" class="proxy-owner">为 {{ item.orgMember.name }}</span>
            <span v-if="item.timeSlot">{{ item.timeSlot.name }}</span>
            <span v-if="(item.slots?.length ?? 0) > 1" class="multi-slot">{{ item.slots!.length }} 个时段</span>
            <span v-if="item._count?.changeRequests" class="pending-count">{{ item._count.changeRequests }} 条申请记录</span>
          </div>
          <div class="sch-foot">
            <span>{{ fmtDateTime(item.createdAt) }}</span>
            <span v-if="item.expireTime" class="expire">到期 {{ fmtDateTime(item.expireTime) }}</span>
          </div>
          </div>
        </template>
        <van-empty v-if="finished && !items.length" :description="emptyText"><van-button v-if="ctx.perm('org.schedule.submit')" size="small" round type="primary" @click="goCreate">创建日程</van-button></van-empty>
      </van-list>
    </van-pull-refresh>
  </div>
</template>

<style scoped>
.schedule-page { padding-bottom: calc(112px + var(--safe-bottom)); }
.nav-create { color: #1989fa; font-weight: 500; }
.status-chips {
  display: flex;
  gap: 8px;
  padding: 10px 28px 2px 12px;
  overflow-x: auto;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
  mask-image: linear-gradient(to right, #000 calc(100% - 26px), transparent);
}
.status-chips::-webkit-scrollbar { display: none; }
.chip {
  flex: 0 0 auto;
  padding: 5px 12px;
  border-radius: 14px;
  cursor: pointer;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
}
.proxy-owner {
  color: #1989fa;
  font-weight: 500;
}
.sch-card:active {
  background: #f2f3f5;
}
.sch-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.sch-title {
  flex: 1;
  min-width: 0;
  font-size: 16px;
  font-weight: 600;
  color: #323233;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sch-tags {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.sch-meta {
  margin-top: 8px;
  display: flex;
  gap: 10px;
  font-size: 12px;
  color: #969799;
  flex-wrap: wrap;
}
.multi-slot {
  color: #1989fa;
}
.pending-count {
  color: #ee9c01;
}
.sch-foot {
  margin-top: 8px;
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: #c8c9cc;
}
.expire {
  color: #ee0a24;
}
</style>
