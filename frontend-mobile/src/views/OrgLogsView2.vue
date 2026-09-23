<script setup lang="ts">
/** 组织积分流水（全组织）：多维度筛选 + 快照详情 + 附件预览下载 + 归档/恢复 + CSV 导出（权限 org.point.log，对齐桌面 OrgPointLogs） */
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { orgApi, type PointLog, type PointTemplate, type TimeSlot, type OrgMember } from "@/api";
import { useOrgCtx } from "@app/stores/orgctx";
import PointAttaches from "@app/components/PointAttaches.vue";

const router = useRouter();
const ctx = useOrgCtx();

const list = ref<PointLog[]>([]);
const page = ref(1);
const total = ref(0);
const loading = ref(false);
const finished = ref(false);
const refreshing = ref(false);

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
const dateFrom = ref("");
const dateTo = ref("");
const showDate = ref(false);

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
  { text: "全部变动", value: "" },
  { text: "仅加分", value: "plus" },
  { text: "仅扣分", value: "minus" },
];
const typeOptions = [
  { text: "全部状态", value: "" },
  { text: "计入中", value: "active" },
  { text: "已归档", value: "archive" },
];
const slotOptions = computed(() => [
  { text: "全部时段", value: "" },
  ...slots.value.map((s) => ({ text: s.name, value: s.id })),
]);
const tplOptions = computed(() => [
  { text: "全部模板", value: "" },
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
function onMemberSearch() {
  clearTimeout(mTimer);
  mTimer = setTimeout(async () => {
    const d = await orgApi.listUsers(ctx.orgId!, { page: 1, pageSize: 20, q: memberKw.value || undefined }).catch(() => null);
    memberOpts.value = d?.list ?? [];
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

function query() {
  return {
    ...(qMemberId.value && { orgMemberId: qMemberId.value }),
    ...(qSlotId.value && { timeSlotId: qSlotId.value }),
    ...(qTplId.value && { templateId: qTplId.value }),
    ...(qDirection.value && { direction: qDirection.value }),
    ...(qType.value && { type: qType.value }),
    ...(dateFrom.value && { startDate: dateFrom.value }),
    ...(dateTo.value && { endDate: dateTo.value }),
  };
}

async function loadPage() {
  if (!ctx.orgId) return;
  loading.value = true;
  try {
    const d = await orgApi.listPointLogs(ctx.orgId!, { ...query(), page: page.value, pageSize: 20 });
    list.value = page.value === 1 ? d.list : [...list.value, ...d.list];
    total.value = d.total;
    if (list.value.length >= d.total || d.list.length < 20) finished.value = true;
    else page.value += 1;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
    finished.value = true;
  } finally {
    loading.value = false;
  }
}

function reload() {
  page.value = 1;
  finished.value = false;
  list.value = [];
  loadPage();
}

function onRefresh() {
  refreshing.value = true;
  reload();
  refreshing.value = false;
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

/* ---------- 归档/恢复 ---------- */
async function toggleArchive(l: PointLog) {
  const archiving = l.active;
  let reason = "";
  if (archiving) {
    try {
      const res = await showConfirmDialog({
        title: "归档流水",
        message: `归档「${l.orgMember?.name ?? ""}」的 ${l.point > 0 ? "+" : ""}${l.point} 分记录？归档后不计入余额。`,
      });
      reason = String(res ?? "").trim() || "手动归档";
    } catch {
      return;
    }
  }
  try {
    await orgApi.archivePointLog(l.id, !l.active, archiving ? reason : undefined);
    showToast({ type: "success", message: archiving ? "已归档" : "已恢复" });
    if (detail.value?.id === l.id) detail.value = { ...detail.value, active: !l.active, archiveReason: archiving ? reason : null };
    reload();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}

function goMember(l: PointLog) {
  if (!l.orgMemberId) return;
  router.push(`/members/${l.orgMemberId}`);
}

onMounted(async () => {
  await ctx.load().catch(() => {});
  loadOpts();
  reload();
});
</script>

<template>
  <div>
    <van-nav-bar title="积分流水" left-arrow fixed placeholder @click-left="router.back()">
      <template #right>
        <van-icon name="description" size="18" @click="exportCsv" />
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
      </van-dropdown-menu>
      <div class="f-row" @click="showDate = true">
        <van-icon name="calendar-o" />
        <span :class="{ dim: !dateFrom && !dateTo }">{{ dateFrom || dateTo ? `${dateFrom || "…"} ~ ${dateTo || "…"}` : "全部时间" }}</span>
        <van-icon v-if="dateFrom || dateTo" name="close" class="f-clear" @click.stop="clearDate" />
      </div>
    </div>

    <!-- 列表 -->
    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <van-list v-model:loading="loading" :finished="finished" finished-text="没有更多了" @update:loading="(v: boolean) => v && loadPage()">
        <van-swipe-cell v-for="l in list" :key="l.id">
          <div class="m-card log-row" @click="openDetail(l)">
            <span class="log-point" :class="{ minus: l.point < 0 }">{{ l.point > 0 ? "+" : "" }}{{ l.point }}</span>
            <div class="log-mid">
              <div class="log-name">
                {{ l.orgMember?.name ?? l.snapshot?.memberName ?? "未知成员" }}
                <van-tag v-if="!l.active" plain type="warning" class="arch-tag">已归档</van-tag>
              </div>
              <div class="log-sub">
                {{ l.note || l.snapshot?.templateName || l.pointTemplate?.name || "积分变动" }}
                <span v-if="l.attachments?.length" class="att-count">📎{{ l.attachments.length }}</span>
              </div>
            </div>
            <span class="log-time">{{ new Date(l.createdAt).toLocaleDateString() }}</span>
          </div>
          <template #right>
            <van-button square :type="l.active ? 'danger' : 'success'" :text="l.active ? '归档' : '恢复'" class="sq" @click="toggleArchive(l)" />
          </template>
        </van-swipe-cell>
        <van-empty v-if="finished && !list.length" description="没有符合条件的流水" :image-size="70" />
      </van-list>
    </van-pull-refresh>

    <!-- 成员选择 -->
    <van-popup :show="showMemberPick" position="bottom" round :style="{ height: '60vh' }" @update:show="(v: boolean) => !v && (showMemberPick = false)">
      <div class="popup-title">选择成员</div>
      <van-search v-model="memberKw" placeholder="搜索成员" @update:model-value="onMemberSearch" />
      <div class="pick-list">
        <div class="pick-item" @click="pickMember(null)"><span class="dim">全部成员</span></div>
        <div v-for="m in memberOpts" :key="m.id" class="pick-item" :class="{ on: m.id === qMemberId }" @click="pickMember(m)">
          <span>{{ m.name }}</span>
          <van-icon v-if="m.id === qMemberId" name="success" color="#1989fa" />
        </div>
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

    <!-- 详情 -->
    <van-popup :show="showDetail" position="bottom" round :style="{ height: '72vh' }" @update:show="(v: boolean) => !v && (showDetail = false)">
      <template v-if="detail">
        <div class="popup-title">流水详情</div>
        <div class="dt-point" :class="{ minus: detail.point < 0 }">{{ detail.point > 0 ? "+" : "" }}{{ detail.point }} 分</div>
        <van-cell-group inset>
          <van-cell title="成员" :value="detail.orgMember?.name ?? detail.snapshot?.memberName" is-link @click="goMember(detail)" />
          <van-cell title="发生时间" :value="new Date(detail.createdAt).toLocaleString()" />
          <van-cell title="备注" :value="detail.note || '—'" />
          <van-cell title="积分模板" :value="detail.snapshot?.templateName ?? detail.pointTemplate?.name ?? '—'" />
          <van-cell title="时段" :value="detail.snapshot?.timeSlotName ?? detail.timeSlot?.name ?? '—'" />
          <van-cell v-if="detail.snapshot?.groups?.length" title="当时分组" :value="detail.snapshot.groups.map((g) => (g.work ? `${g.name}·${g.work}` : g.name)).join('、')" />
          <van-cell v-if="detail.snapshot" title="变动前余额" :value="String(detail.snapshot.balanceBefore)" />
          <van-cell v-if="detail.snapshot" title="变动后余额" :value="String(detail.snapshot.balanceAfter)" />
          <van-cell v-if="detail.snapshot?.operator" title="操作人" :value="detail.snapshot.operator.name ?? '系统'" />
          <van-cell v-if="!detail.active" title="归档原因" :value="detail.archiveReason || '—'" />
        </van-cell-group>
        <template v-if="detail.attachments?.length">
          <div class="form-sec">附件（{{ detail.attachments.length }}）</div>
          <van-cell-group inset>
            <PointAttaches :attachments="detail.attachments" />
          </van-cell-group>
        </template>
        <div class="popup-foot safe-bottom">
          <van-button block round :type="detail.active ? 'danger' : 'success'" @click="toggleArchive(detail)">
            {{ detail.active ? "归档此流水" : "恢复此流水" }}
          </van-button>
        </div>
      </template>
    </van-popup>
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
.log-row { display: flex; align-items: center; gap: 12px; }
.log-point { font-size: 17px; font-weight: 700; color: #07c160; min-width: 46px; }
.log-point.minus { color: #ee0a24; }
.log-mid { flex: 1; min-width: 0; }
.log-name { font-size: 15px; color: #323233; display: flex; align-items: center; gap: 6px; }
.arch-tag { transform: scale(0.85); }
.log-sub { font-size: 12px; color: #969799; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.log-sub .att-count { color: #1989fa; }
.log-time { font-size: 11px; color: #c8c9cc; }
.sq { height: 100%; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + var(--safe-bottom)); }
.form-sec { font-size: 13px; font-weight: 600; color: #646566; padding: 14px 18px 8px; }
.pick-list { max-height: 40vh; overflow-y: auto; padding-bottom: 12px; }
.pick-item { display: flex; justify-content: space-between; align-items: center; padding: 12px 20px; font-size: 14px; color: #323233; }
.pick-item:active { background: #f2f3f5; }
.pick-item.on { color: #1989fa; }
.pick-item .dim { color: #969799; }
.dt-point { text-align: center; font-size: 28px; font-weight: 700; color: #07c160; padding: 4px 0 12px; }
.dt-point.minus { color: #ee0a24; }
</style>
