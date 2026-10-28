<script setup lang="ts">
import { computed, onActivated, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { showToast } from "vant";
import { useAuthStore } from "@/stores/auth";
import { useOrgCtx } from "@app/stores/orgctx";
import { useAgentUi } from "@app/stores/agentUi";
import { myApi } from "@app/api/my";
import { alertApi, orgApi, type Alert } from "@/api";
import AlertPopup from "@app/components/AlertPopup.vue";
import { hydrateObj, trackSync, writeCache } from "@app/utils/dataCache";
import { useLatest, withRefresh } from "@app/composables/latest";

// keep-alive include 依赖组件名（不写则缓存不生效，页面每次切换都重建）
defineOptions({ name: "HomeView" });

const router = useRouter();
const auth = useAuthStore();
const ctx = useOrgCtx();
const agentUi = useAgentUi();

const summary = ref<Awaited<ReturnType<typeof myApi.summary>> | null>(null);
const loading = ref(false);
/** 竞态守卫：快速刷新/切组织时旧响应丢弃 */
const L = useLatest();
/** 最近一次成功拉取时间：回访/回前台时超过 60s 才静默重验，避免无谓请求 */
let lastLoadAt = 0;

async function loadSummary() {
  const orgId = ctx.orgId;
  if (!orgId) return;
  const s = L.begin();
  loading.value = true;
  try {
    const d = await trackSync(() => myApi.summary(orgId));
    if (!L.is(s)) return; // 快速刷新/切组织时旧响应丢弃
    summary.value = d;
    writeCache(`home:sum:${orgId}`, summary.value);
    lastLoadAt = Date.now();
  } catch {
    // 保留已有数据（可能是缓存兕底），仅无数据时置空
    if (L.is(s) && !summary.value) summary.value = null;
  } finally {
    if (L.is(s)) loading.value = false;
  }
}

onMounted(() => {
  // 缓存先行：orgId 由 store 从 localStorage 同步恢复，不等 ctx.load() 网络返回
  if (ctx.orgId) {
    // 冷启动/离线：先渲染上次成功的数据（角标会提示新鲜度），后台再拉最新
    hydrateObj<Awaited<ReturnType<typeof myApi.summary>>>(`home:sum:${ctx.orgId}`, (d) => (summary.value = d));
    hydrateObj<{ sys: Alert | null; org: Alert | null }>(`home:bn:${ctx.orgId}`, (d) => {
      sysAlert.value = d.sys ?? null;
      orgAlert.value = d.org ?? null;
    });
  }
  loadSummary();
  loadBanners();
  // 组织上下文后台刷新；orgId 校正/首次出现时由 watch 触发重载（含新组织缓存先行）
  void ctx.load().catch(() => {});
  // 考勤启用状态（决定「上班打卡」入口；失败静默）
  void ctx.loadAttendance().catch(() => {});
  document.addEventListener("visibilitychange", onVisible);
});

// keep-alive 页回访：无条件重验（用户明确在意新鲜度）；PWA 回前台仍 60s 节流
let activatedOnce = false;
onActivated(() => {
  if (!activatedOnce) {
    activatedOnce = true;
    return; // 首次 activated 紧随 mounted，避免双请求
  }
  loadSummary();
  loadBanners();
});
function onVisible() {
  if (document.visibilityState === "visible" && Date.now() - lastLoadAt > 60_000) {
    loadSummary();
    loadBanners();
  }
}

// 切组织后（keep-alive 页不重新挂载）重新加载新组织概要与公告横幅
watch(
  () => ctx.orgId,
  (id, old) => {
    if (!id || id === old) return;
    hydrateObj<Awaited<ReturnType<typeof myApi.summary>>>(`home:sum:${id}`, (d) => (summary.value = d));
    hydrateObj<{ sys: Alert | null; org: Alert | null }>(`home:bn:${id}`, (d) => {
      sysAlert.value = d.sys ?? null;
      orgAlert.value = d.org ?? null;
    });
    loadSummary();
    loadBanners();
  }
);

/* ---------- 最新公告横幅：组织内默认展示组织公告（置顶），系统公告次之；点击带 tab/open 参数直达对应公告 ---------- */
const orgAlert = ref<Alert | null>(null);
const orgAlertClosed = ref(false);
const sysAlert = ref<Alert | null>(null);
const alertClosed = ref(false);
async function loadBanners() {
  const orgId = ctx.orgId;
  const s = L.begin();
  const jobs: Promise<void>[] = [
    trackSync(() => alertApi.list({ page: 1, pageSize: 1 }))
      .then((d) => {
        if (!L.is(s)) return;
        sysAlert.value = d.list[0] ?? null;
        alertClosed.value = false;
      })
      .catch(() => {}),
  ];
  if (orgId) {
    jobs.push(
      trackSync(() => orgApi.listAlerts(orgId, { page: 1, pageSize: 1 }))
        .then((d) => {
          if (!L.is(s)) return;
          orgAlert.value = d.list[0] ?? null;
          orgAlertClosed.value = false;
        })
        .catch(() => {})
    );
  }
  await Promise.all(jobs);
  if (orgId) writeCache(`home:bn:${orgId}`, { sys: sysAlert.value, org: orgAlert.value });
}

const greeting = computed(() => {
  const h = new Date().getHours();
  if (h < 6) return "夜深了";
  if (h < 12) return "早上好";
  if (h < 14) return "中午好";
  if (h < 18) return "下午好";
  return "晚上好";
});

interface GridItem {
  icon: string;
  text: string;
  to?: string;
  /** 自定义动作（如打开 AI 浮层）；优先于 to */
  action?: () => void;
  show: boolean;
}
/** 基础区（所有成员可见） */
const basicItems = computed<GridItem[]>(() => [
  { icon: "chat-o", text: "本机助手", action: () => agentUi.open(), show: true },
  { icon: "calendar-o", text: "我的日程", to: "/schedule", show: true },
  { icon: "gold-coin-o", text: "我的积分", to: "/points", show: true },
  { icon: "clock-o", text: "上班打卡", to: "/attendance", show: ctx.attendEnabled },
  { icon: "edit", text: "提交申请", to: "/schedule", show: true },
  { icon: "volume-o", text: "组织公告", to: "/notices", show: true },
  { icon: "bar-chart-o", text: "积分公示", to: ctx.orgId ? `/public/org/${ctx.orgId}` : "", show: !!ctx.orgId },
]);

/** 管理区（按组织级 RBAC 权限渲染，后端仍会兑底校验） */
const manageItems = computed<GridItem[]>(() => [
  { icon: "records", text: "日程审核", to: "/review", show: ctx.perm("org.schedule.review") },
  { icon: "balance-o", text: "快速发分", to: "/quick-points", show: ctx.perm("org.point.exec") },
  { icon: "friends-o", text: "成员管理", to: "/members", show: ctx.perm("org.member.manage") || ctx.perm("org.member.export") },
  { icon: "bill-o", text: "积分流水", to: "/org-logs", show: ctx.perm("org.point.log") },
  { icon: "chart-trending-o", text: "流水分析", to: "/analytics", show: ctx.perm("org.stats.view") },
  { icon: "tosend", text: "日程管理", to: "/schedule-manage", show: ctx.perm("org.schedule.manage") || ctx.perm("org.schedule.submit") },
  { icon: "edit", text: "积分申请", to: "/point-request", show: ctx.perm("org.point.request") },
  { icon: "checked", text: "积分审核", to: "/point-review", show: ctx.perm("org.point.review") },
  { icon: "clock-o", text: "定时任务", to: "/tasks", show: ctx.perm("org.task.manage") },
  { icon: "setting-o", text: "组织配置", to: "/config", show: ctx.perm("org.timeslot.manage") || ctx.perm("org.point.template") || ctx.perm("org.work.manage") || ctx.perm("org.group.manage") },
  { icon: "shield-o", text: "操作审计", to: "/audit", show: ctx.perm("org.audit.view") },
  { icon: "box", text: "归档数据", to: "/archive", show: ctx.canManage },
  { icon: "manager", text: "组织用户", to: "/orgusers", show: ctx.canManage || ctx.perm("org.member.manage") },
  { icon: "apps-o", text: "组织管理", to: "/orgs", show: ctx.isOwnerAnywhere },
  { icon: "warning-o", text: "系统管理", to: "/system", show: auth.canManageUsers },
].filter((i) => i.show));

function onTap(item: GridItem) {
  if (item.action) {
    navigator.vibrate?.(8);
    item.action();
    return;
  }
  if (item.to) router.push(item.to);
}

const refreshing = ref(false);
async function refresh() {
  navigator.vibrate?.(10);
  await withRefresh(refreshing, async () => {
    await ctx.load(true).catch(() => {});
    await loadSummary();
    loadBanners();
  });
}
</script>

<template>
  <div class="page home-page">
    <van-pull-refresh v-model="refreshing" :disabled="false" @refresh="refresh">
      <!-- 顶部问候 -->
      <div class="m-card hero">
        <div class="hero-row">
          <div>
            <div class="hello">{{ greeting }}，{{ auth.user?.name ?? "同学" }}</div>
            <div class="org-name" @click="router.push('/profile')">
              <van-icon name="shop-o" />
              {{ ctx.org?.name ?? "未加入组织" }}
              <van-icon name="arrow" />
            </div>
          </div>
        </div>
      </div>

      <!-- 最新公告：组织公告（默认置顶）+ 系统公告，明显区分 -->
      <div v-if="orgAlert && !orgAlertClosed" class="m-card alert-banner org" @click="router.push({ path: '/notices', query: { tab: 'org', open: orgAlert.id } })">
        <van-icon name="shop-o" color="#07c160" size="18" />
        <span class="ab-tag org">组织公告</span>
        <div class="ab-text">{{ orgAlert.content }}</div>
        <span v-if="orgAlert.attachments?.length" class="ab-att">📎{{ orgAlert.attachments.length }}</span>
        <van-icon name="cross" color="#c8c9cc" size="14" @click.stop="orgAlertClosed = true" />
      </div>
      <div v-if="sysAlert && !alertClosed" class="m-card alert-banner sys" @click="router.push({ path: '/notices', query: { tab: 'system', open: sysAlert.id } })">
        <van-icon name="volume-o" color="#1989fa" size="18" />
        <span class="ab-tag sys">系统公告</span>
        <div class="ab-text">{{ sysAlert.content }}</div>
        <span v-if="sysAlert.attachments?.length" class="ab-att">📎{{ sysAlert.attachments.length }}</span>
        <van-icon name="cross" color="#c8c9cc" size="14" @click.stop="alertClosed = true" />
      </div>

      <!-- 我的概要（成员视角） -->
      <div v-if="summary" class="m-card stats">
        <div class="stat">
          <div class="stat-num">{{ summary.member.balance }}</div>
          <div class="stat-label">当前余额</div>
        </div>
        <div class="stat">
          <div class="stat-num warn">{{ summary.member.pendingSchedules }}</div>
          <div class="stat-label">待处理日程</div>
        </div>
        <div class="stat">
          <div class="stat-num">{{ summary.member.logCount }}</div>
          <div class="stat-label">累计流水</div>
        </div>
      </div>
      <!-- 概要加载骨架：网络慢时明显占位，避免卡片闪现 -->
      <div v-else-if="loading" class="m-card stats" aria-hidden="true">
        <div v-for="n in 3" :key="n" class="stat">
          <div class="sk-block" style="width: 56px; height: 30px; margin: 0 auto" />
          <div class="sk-block" style="width: 44px; height: 11px; margin: 8px auto 0" />
        </div>
      </div>

      <!-- 基础入口 -->
      <div class="m-card">
        <van-grid :column-num="4" :border="false">
          <van-grid-item v-for="item in basicItems" :key="item.text" @click="onTap(item)">
            <van-icon :name="item.icon" size="26" color="#1989fa" />
            <span class="grid-text">{{ item.text }}</span>
          </van-grid-item>
        </van-grid>
      </div>

      <!-- 管理入口（按权限） -->
      <template v-if="manageItems.length">
        <div class="sec-title">管理功能</div>
        <div class="m-card">
          <van-grid :column-num="4" :border="false">
            <van-grid-item v-for="item in manageItems" :key="item.text" @click="onTap(item)">
              <van-icon :name="item.icon" size="26" color="#1989fa" />
              <span class="grid-text">{{ item.text }}</span>
            </van-grid-item>
          </van-grid>
        </div>
      </template>

      <div class="foot-hint">功能与桌面端一致 · 移动端持续完善中</div>
    </van-pull-refresh>

    <!-- 未读弹窗公告（系统/组织，头部徽标明显区分） -->
    <AlertPopup />
  </div>
</template>

<style scoped>
.home-page {
  padding-top: calc(12px + env(safe-area-inset-top, 0px));
}
.hero {
  background: linear-gradient(135deg, #1989fa, #3ea6ff);
  color: #fff;
}
.hero-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.hello {
  font-size: 20px;
  font-weight: 600;
}
.org-name {
  margin-top: 6px;
  font-size: 13px;
  opacity: 0.92;
  display: flex;
  align-items: center;
  gap: 4px;
}
.stats {
  display: flex;
  justify-content: space-around;
  padding: 18px 8px;
}
.stat {
  text-align: center;
}
.stat-num {
  font-size: 26px;
  font-weight: 700;
  color: #1989fa;
}
.stat-num.warn {
  color: #ee9c01;
}
.stat-label {
  font-size: 12px;
  color: #969799;
  margin-top: 4px;
}
.sec-title {
  font-size: 13px;
  color: #969799;
  padding: 14px 20px 6px;
}
.alert-banner { display: flex; align-items: center; gap: 7px; padding: 10px 12px; }
.alert-banner.org { border-left: 3px solid #07c160; }
.alert-banner.sys { border-left: 3px solid #1989fa; }
.ab-tag { flex: none; font-size: 10px; color: #fff; border-radius: 4px; padding: 2px 5px; }
.ab-tag.org { background: #07c160; }
.ab-tag.sys { background: #1989fa; }
.ab-text { flex: 1; font-size: 13px; color: #646566; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ab-att { font-size: 12px; color: #1989fa; flex: none; }
.grid-text {
  font-size: 12px;
  margin-top: 6px;
  color: #323233;
}
.foot-hint {
  text-align: center;
  font-size: 12px;
  color: #c8c9cc;
  padding: 16px 0;
}
</style>
