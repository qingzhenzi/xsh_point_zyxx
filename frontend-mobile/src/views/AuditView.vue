<script setup lang="ts">
/** 操作审计（org.audit.view）：日志/操作环境双视图 + 操作环境过滤 + CSV 导出（对齐桌面 OrgAudit） */
import { onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showToast } from "vant";
import { auditApi, type AuditLog, type AuditActorSummary } from "@/api";
import { formatAuditDetailZh, formatAuditRaw } from "@/api/auditdict";
import { useOrgCtx } from "@app/stores/orgctx";
import { useSafeBack } from "@app/composables/navigation";
import { useLatest, withRefresh } from "@app/composables/latest";

const onBack = useSafeBack();

const router = useRouter();
const ctx = useOrgCtx();
/** 竞态守卫：快速切 tab/筛选时旧响应丢弃 */
const L = useLatest();

const mode = ref<"logs" | "actors">("logs");
const items = ref<AuditLog[]>([]);
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const loading = ref(false);
const finished = ref(false);
const refreshing = ref(false);
const q = ref("");
/** 选中的操作环境（点击 actors 列表项后过滤日志） */
const actorFilter = ref<AuditActorSummary | null>(null);

const OPERATOR_TEXT: Record<string, string> = { user: "用户", system: "系统" };
const SCOPE_TEXT: Record<string, string> = {
  org: "组织",
  orgUser: "组织成员",
  point: "积分发放",
  pointLog: "积分流水",
  pointTemplate: "积分模板",
  work: "工作模板",
  timeSlot: "时段",
  group: "组",
  groupMember: "组成员",
  schedule: "日程",
  scheduleRequest: "日程申请",
  task: "定时任务",
  alert: "公告",
  user: "用户管理",
  systemCfg: "系统配置",
};
const ACTION_TEXT: Record<string, string> = {
  create: "创建",
  update: "修改",
  archive: "归档",
  restore: "恢复",
  delete: "删除",
  exec: "发放",
  review: "审核",
  submit: "提交申请",
  submitProxy: "代提交申请（代打卡）",
  run: "手动执行",
  "system-run": "自动触发",
  "password-reset": "重置密码",
  reconcile: "每日对账",
  alert: "异常告警",
};

/** 筛选：scope / operatorType / 日期范围 */
const scope = ref("");
const operatorType = ref("");
const startDate = ref("");
const endDate = ref("");
const showCal = ref(false);
const calMin = new Date(new Date().getFullYear() - 2, 0, 1);
const calMax = new Date(new Date().getFullYear() + 1, 11, 31);

/** 详情展开状态：默认中文摘要，点击展开原始 JSON（技术版） */
const rawOpen = ref<Record<string, boolean>>({});
function toggleRaw(id: string) {
  rawOpen.value = { ...rawOpen.value, [id]: !rawOpen.value[id] };
}
function fmtDate(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function onCalConfirm(dates: [Date, Date]) {
  startDate.value = fmtDate(dates[0]);
  endDate.value = fmtDate(dates[1]);
  showCal.value = false;
  loadPage(true);
}
function clearDate() {
  startDate.value = "";
  endDate.value = "";
  loadPage(true);
}
const scopeOptions = [
  { text: "全部范围", value: "" },
  ...Object.entries(SCOPE_TEXT).map(([value, text]) => ({ text, value })),
];
const operatorOptions = [
  { text: "全部操作人", value: "" },
  { text: "用户", value: "user" },
  { text: "系统", value: "system" },
];

const listParams = () => ({
  orgId: ctx.orgId,
  q: q.value || undefined,
  ...(actorFilter.value && { operatorActorId: actorFilter.value.id }),
  ...(scope.value && { scope: scope.value }),
  ...(operatorType.value && { operatorType: operatorType.value }),
  ...(startDate.value && { startDate: startDate.value }),
  ...(endDate.value && { endDate: endDate.value }),
});

async function loadPage(reset = false) {
  if (!ctx.orgId) return;
  const s = L.begin();
  if (reset) {
    page.value = 1;
    finished.value = false;
  }
  loading.value = true;
  try {
    const data = await auditApi.list({ ...listParams(), page: page.value, pageSize });
    if (!L.is(s)) return; // 快速切筛选/操作人时旧响应丢弃
    total.value = data.total;
    items.value = reset ? data.list : [...items.value, ...data.list];
    if (items.value.length >= data.total || data.list.length < pageSize) finished.value = true;
    else page.value += 1;
  } catch (e) {
    if (L.is(s)) {
      showToast(e instanceof Error ? e.message : "加载失败");
      finished.value = true;
    }
  } finally {
    if (L.is(s)) {
      loading.value = false;
      refreshing.value = false;
    }
  }
}

/* ---------- 操作环境 ---------- */
const actors = ref<AuditActorSummary[]>([]);
const actorsLoading = ref(false);
async function loadActors() {
  if (!ctx.orgId) return;
  const s = L.begin();
  actorsLoading.value = true;
  try {
    const d = await auditApi.actors({ orgId: ctx.orgId });
    if (!L.is(s)) return;
    actors.value = d.list ?? [];
  } catch (e) {
    if (L.is(s)) showToast(e instanceof Error ? e.message : "加载失败");
  } finally {
    if (L.is(s)) actorsLoading.value = false;
  }
}

function pickActor(a: AuditActorSummary) {
  actorFilter.value = a;
  mode.value = "logs";
  loadPage(true);
}
function clearActor() {
  actorFilter.value = null;
  loadPage(true);
}

function switchMode(m: string | number) {
  mode.value = m as "logs" | "actors";
  if (mode.value === "actors") loadActors();
}

/* ---------- 搜索 / 导出 ---------- */
let searchTimer: ReturnType<typeof setTimeout> | undefined;
function onSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadPage(true), 350);
}
function onRefresh() {
  navigator.vibrate?.(10);
  void withRefresh(refreshing, () => loadPage(true));
}

const exporting = ref(false);
async function exportCsv() {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const blob = await auditApi.exportCsv(listParams());
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `audit-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    showToast({ type: "success", message: "已导出" });
  } catch (e) {
    showToast(e instanceof Error ? e.message : "导出失败");
  } finally {
    exporting.value = false;
  }
}

onMounted(() => loadPage(true));

function fmt(iso: string) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
</script>

<template>
  <div>
    <van-nav-bar title="操作审计" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack">
      <template #right>
        <van-loading v-if="exporting" size="16" />
        <van-icon v-else name="description" size="18" @click="exportCsv" />
      </template>
    </van-nav-bar>

    <van-tabs v-model:active="mode" @change="switchMode">
      <van-tab title="日志" name="logs" />
      <van-tab title="操作环境" name="actors" />
    </van-tabs>

    <!-- 环境过滤提示条 -->
    <div v-if="actorFilter" class="actor-filter">
      <van-tag closeable type="primary" size="large" @close="clearActor">
        {{ actorFilter.browser || "未知环境" }}{{ actorFilter.os ? ` · ${actorFilter.os}` : "" }}
      </van-tag>
    </div>

    <template v-if="mode === 'logs'">
      <van-search v-model="q" placeholder="搜索操作/对象/操作人" @update:model-value="onSearch" />
      <van-dropdown-menu>
        <van-dropdown-item v-model="scope" :options="scopeOptions" @change="() => loadPage(true)" />
        <van-dropdown-item v-model="operatorType" :options="operatorOptions" @change="() => loadPage(true)" />
        <van-dropdown-item :title="startDate ? `${startDate} ~ ${endDate || '今天'}` : '全部时间'">
          <div class="date-panel">
            <van-cell title="开始日期" :value="startDate || '不限'" is-link @click="showCal = true" />
            <van-cell v-if="startDate" title="清除日期" is-link @click="clearDate" />
            <div class="date-hint">选择起止日期后自动筛选</div>
          </div>
        </van-dropdown-item>
      </van-dropdown-menu>
      <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
        <van-list v-model:loading="loading" :finished="finished" finished-text="没有更多了" @update:loading="(v: boolean) => v && !refreshing && loadPage()">
          <div v-for="a in items" :key="a.id" class="m-card audit-row">
            <div class="audit-head">
              <van-tag :type="a.operatorType === 'system' ? 'default' : 'primary'">{{ OPERATOR_TEXT[a.operatorType] ?? a.operatorType }}</van-tag>
              <span class="audit-operator">{{ a.operatorName ?? "—" }}</span>
              <span class="audit-time">{{ fmt(a.createdAt) }}</span>
            </div>
            <div class="audit-action">{{ ACTION_TEXT[a.action] ?? a.action }} · {{ SCOPE_TEXT[a.scope] ?? a.scope }}</div>
            <div v-if="a.targetLabel" class="audit-target">{{ a.targetLabel }}</div>
            <div
              v-if="a.detail && Object.keys(a.detail).length"
              class="audit-detail"
              @click="toggleRaw(a.id)"
            >
              <span>{{ formatAuditDetailZh(a.detail) || "查看原始数据" }}</span>
              <span v-if="!rawOpen[a.id]" class="ad-hint">原始数据</span>
              <pre v-else class="ad-raw">{{ formatAuditRaw(a.detail) }}</pre>
            </div>
            <div v-if="a.operatorActor" class="audit-env">
              <template v-if="a.operatorActor.ip">{{ a.operatorActor.ip }}</template>
              <template v-if="a.operatorActor.browser || a.operatorActor.os">{{ a.operatorActor.browser }} / {{ a.operatorActor.os }}</template>
            </div>
          </div>
          <van-empty v-if="finished && !items.length" :description="q ? '没有匹配的记录' : '暂无审计记录'" />
        </van-list>
      </van-pull-refresh>
    </template>

    <template v-else>
      <van-pull-refresh v-model="refreshing" @refresh="() => { navigator.vibrate?.(10); void withRefresh(refreshing, () => loadActors()); }">
        <van-loading v-if="actorsLoading" class="pg-pad" vertical>加载中…</van-loading>
        <div v-for="a in actors" :key="a.id" class="m-card actor-row" @click="pickActor(a)">
          <div class="actor-top">
            <van-icon name="desktop-o" class="actor-icon" />
            <div class="actor-main">
              <div class="actor-name">{{ a.browser || "未知浏览器" }}<template v-if="a.os"> · {{ a.os }}</template></div>
              <div class="actor-sub">{{ a.ip || "IP 未知" }}</div>
            </div>
            <span class="actor-count">{{ a.logCount }} 次</span>
          </div>
          <div class="actor-meta">
            <span>{{ a.userCount }} 个用户</span>
            <span v-if="a.lastLogAt">最近 {{ fmt(a.lastLogAt) }}</span>
          </div>
        </div>
        <van-empty v-if="!actorsLoading && !actors.length" description="暂无操作环境记录" />
      </van-pull-refresh>
    </template>

    <!-- 日期范围日历 -->
    <van-calendar :show="showCal" type="range" :min-date="calMin" :max-date="calMax" allow-same-day title="选择操作时间范围" color="#1989fa" @confirm="onCalConfirm" @update:show="(v: boolean) => (showCal = v)" />
  </div>
</template>

<style scoped>
.actor-filter { padding: 8px 12px 0; }
.date-panel { padding: 4px 0 8px; }
.date-hint { font-size: 11px; color: #c8c9cc; text-align: center; padding-top: 4px; }
.audit-row { display: flex; flex-direction: column; gap: 5px; }
.audit-head { display: flex; align-items: center; gap: 8px; }
.audit-operator { font-size: 14px; font-weight: 600; color: #323233; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.audit-time { font-size: 11px; color: #c8c9cc; flex-shrink: 0; }
.audit-action { font-size: 13px; color: #1989fa; }
.audit-target { font-size: 13px; color: #646566; }
.audit-detail { margin-top: 4px; font-size: 12px; color: #969799; line-height: 1.6; cursor: pointer; }
.audit-detail .ad-hint { margin-left: 6px; color: #c8c9cc; }
.audit-detail .ad-raw { margin: 4px 0 0; font-family: monospace; font-size: 11px; color: #c8c9cc; white-space: pre-wrap; word-break: break-all; }
.audit-env { font-size: 11px; color: #c8c9cc; display: flex; gap: 10px; }
.actor-row { display: flex; flex-direction: column; gap: 6px; }
.actor-top { display: flex; align-items: center; gap: 10px; }
.actor-icon { font-size: 20px; color: #1989fa; }
.actor-main { flex: 1; min-width: 0; }
.actor-name { font-size: 14px; font-weight: 600; color: #323233; }
.actor-sub { font-size: 11px; color: #969799; }
.actor-count { font-size: 13px; font-weight: 600; color: #1989fa; }
.actor-meta { display: flex; justify-content: space-between; font-size: 11px; color: #c8c9cc; }
</style>
