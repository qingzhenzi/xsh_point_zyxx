<script setup lang="ts">
import { computed, onActivated, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { showToast } from "vant";
import { orgApi, type Schedule } from "@/api";
import { fmtDateTime } from "@app/utils/datetime";
import { useOrgCtx } from "@app/stores/orgctx";
import { createResume, hydrateList, saveList, trackSync } from "@app/utils/dataCache";

// keep-alive include 依赖组件名（不写则缓存不生效，页面每次切换都重建）
defineOptions({ name: "ScheduleView" });

const router = useRouter();
const ctx = useOrgCtx();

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
    if (!hadCache.value) showToast(e instanceof Error ? e.message : "加载失败");
    finished.value = true;
  } finally {
    loading.value = false;
    refreshing.value = false;
  }
}

function onRefresh() {
  loadPage(true);
  navigator.vibrate?.(10);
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

onMounted(() => {
  if (isDefaultView()) {
    hadCache.value = hydrateList(`sched:${ctx.orgId}`, { list: items, total, finished, page });
  }
  revalidate(); // 内含 resume.start（缓存恢复的真实进度页码）+ 首拉
  document.addEventListener("visibilitychange", onVisible);
});

// keep-alive 页回访 / PWA 回前台：数据超过 60s 静默重验（缓冲式补齐，不缩水）
let activatedOnce = false;
onActivated(() => {
  if (!activatedOnce) {
    activatedOnce = true;
    return;
  }
  if (Date.now() - lastLoadAt > 60_000) revalidate();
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
    <van-nav-bar title="我的日程" fixed placeholder />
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
        <van-empty v-if="finished && !items.length" :description="emptyText" />
      </van-list>
    </van-pull-refresh>
  </div>
</template>

<style scoped>
.schedule-page { padding-bottom: calc(66px + var(--safe-bottom)); }
.status-chips {
  display: flex;
  gap: 8px;
  padding: 10px 12px 2px;
}
.chip {
  padding: 6px 14px;
  border-radius: 14px;
  cursor: pointer;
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
