<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import { useOrgCtx } from "@app/stores/orgctx";
import { useSafeBack, usePopupBack } from "@app/composables/navigation";
import { withRefresh } from "@app/composables/latest";
import { attendanceApi, type AttendanceRecord, type AttendanceSlot, type AttendanceSetting } from "@/api";
import ClockDialog from "@app/components/attendance/ClockDialog.vue";
import ProxySheet from "@app/components/attendance/ProxySheet.vue";
import AllRecordsSheet from "@app/components/attendance/AllRecordsSheet.vue";
import LogSheet from "@app/components/attendance/LogSheet.vue";
import CfgDialog from "@app/components/attendance/CfgDialog.vue";
import ReviewDialog from "@app/components/attendance/ReviewDialog.vue";
import EventsDialog from "@app/components/attendance/EventsDialog.vue";
import { dateLabel, hm, WEEKDAYS, STATUS_TAG, STATUS_TEXT, REVIEW_TAG, REVIEW_TEXT } from "@app/components/attendance/shared";

/** 考勤主页：今日状态 / 时段行 / 入口。打卡、批量、流水、审核、配置等弹层已拆分为独立组件 */
const onBack = useSafeBack("/home");
const ctx = useOrgCtx();

const setting = ref<AttendanceSetting | null>(null);
const today = ref("");
const todayRecords = ref<AttendanceRecord[]>([]);
const month = ref("");
const records = ref<AttendanceRecord[]>([]);
const slots = ref<AttendanceSlot[]>([]);
const loading = ref(false);
const loadError = ref(false);
/** 打卡邮件验证码需求（ClockDialog / ProxySheet 批量共享，任一处触发同步两者） */
const verify = ref<{ required: boolean; cooldownSec: number } | null>(null);

const canManage = computed(() => ctx.perm("org.attendance.manage"));
const canProxy = computed(() => ctx.perm("member.attendance.proxy") || ctx.perm("org.attendance.manage"));
const canReview = computed(() => ctx.attendReview);
/** 流水详情里能否看到补卡标注（与管理员/审核员一致） */
const canSeeMakeup = computed(() => canManage.value || canReview.value);
const enabled = computed(() => !!setting.value?.enabled);
const isSlotMode = computed(() => !!setting.value?.useTimeSlots);

const todayFixed = computed(() => todayRecords.value.find((r) => r.slotKey === "-") ?? null);

function isWorkday(date: string): boolean {
  if (!setting.value) return true;
  const csv = (setting.value.workdays || "1,2,3,4,5").split(",").map((s) => s.trim());
  return csv.includes(String(new Date(date + "T00:00:00Z").getUTCDay()));
}
function slotToday(slotId: string): AttendanceRecord | null {
  return todayRecords.value.find((r) => r.slotKey === slotId) ?? null;
}

/* ---------- 数据加载 ---------- */
let loadSeq = 0;
async function loadAll() {
  const orgId = ctx.orgId;
  if (!orgId) return;
  const seq = ++loadSeq;
  loading.value = true;
  try {
    if (!ctx.attendLoaded) void ctx.loadAttendance();
    if (seq !== loadSeq) return;
    setting.value = ctx.attendSetting;
    const data = await attendanceApi.me(orgId, month.value || undefined);
    if (seq !== loadSeq) return;
    today.value = data.today;
    todayRecords.value = data.todayRecords ?? [];
    month.value = data.month;
    records.value = data.records;
    slots.value = data.slots ?? [];
    verify.value = data.verify ?? null;
    loadError.value = false;
  } catch (e) {
    if (seq === loadSeq) {
      loadError.value = true;
      const msg = e instanceof Error ? e.message : "加载失败";
      if (msg !== "Failed to fetch") showToast(msg);
    }
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}
function switchMonth(delta: number) {
  if (!month.value) return;
  const [y, m] = month.value.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  month.value = d.toISOString().slice(0, 7);
  loadAll();
}

/* ---------- 组件实例 ---------- */
const clockRef = ref<InstanceType<typeof ClockDialog> | null>(null);
const proxyRef = ref<InstanceType<typeof ProxySheet> | null>(null);
const allRef = ref<InstanceType<typeof AllRecordsSheet> | null>(null);
const logRef = ref<InstanceType<typeof LogSheet> | null>(null);
const cfgRef = ref<InstanceType<typeof CfgDialog> | null>(null);
const reviewRef = ref<InstanceType<typeof ReviewDialog> | null>(null);
const eventsRef = ref<InstanceType<typeof EventsDialog> | null>(null);

/** 今日大按钮入口（固定模式） */
function clickClock(action: "in" | "out") {
  const rec = todayFixed.value;
  if (action === "in" && rec?.clockInAt) return;
  if (action === "out" && (!rec?.clockInAt || rec?.clockOutAt)) return;
  clockRef.value?.open({ target: null, action, date: today.value });
}
/** 时段模式：某时段某动作 */
function clickSlotClock(slot: AttendanceSlot, action: "in" | "out") {
  const rec = slotToday(slot.id);
  if (action === "in" && rec?.clockInAt) return;
  if (action === "out" && (!rec?.clockInAt || rec?.clockOutAt)) return;
  clockRef.value?.open({ target: null, action, slot, date: today.value });
}
/** 代打卡成员点选（默认动作按该成员今日状态：未打上班→上班，已上未下→下班） */
function pickMember(m: { id: string; name: string }, action: "in" | "out") {
  clockRef.value?.open({ target: m, action, slot: slots.value[0] ?? null, date: today.value });
}

/* ---------- 日期选择（补登 / 批量 / 全员记录范围，共用日历；确认后分发给对应组件） ---------- */
const showCal = ref(false);
usePopupBack(showCal);
const calMode = ref<"clock" | "batch" | "allRange">("clock");
const calMin = ref(new Date());
const calMax = ref(new Date());
const CAL_TITLE: Record<typeof calMode.value, string> = { clock: "选择补登日期", batch: "选择打卡日期", allRange: "选择日期范围" };
function openCalendar(mode: typeof calMode.value) {
  calMode.value = mode;
  const now = new Date();
  if (mode === "clock" || mode === "batch") {
    // 默认仅最近 retroDays 天（默认 1 = 昨天）；管理权限可超期补卡（回溯 180 天，须详细备注）
    const retro = canManage.value ? 180 : setting.value?.retroDays ?? 0;
    calMin.value = new Date(now.getFullYear(), now.getMonth(), now.getDate() - retro);
    calMax.value = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  } else {
    calMin.value = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 365);
    calMax.value = now;
  }
  showCal.value = true;
}
function fmtLocal(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function onCalConfirm(d: Date | Date[]) {
  if (calMode.value === "clock") clockRef.value?.setClockDate(fmtLocal(d as Date));
  else if (calMode.value === "batch") proxyRef.value?.setBatchDate(fmtLocal(d as Date));
  else {
    const [s, e] = d as Date[];
    allRef.value?.setRange([fmtLocal(s), fmtLocal(e ?? s)]);
  }
  showCal.value = false;
}

onMounted(loadAll);
watch(
  () => ctx.orgId,
  () => {
    month.value = "";
    setting.value = null;
    loadAll();
  }
);
</script>

<template>
  <div class="page">
    <van-nav-bar title="上班打卡" left-arrow fixed placeholder @click-left="onBack">
      <template #right>
        <span v-if="canManage" class="nav-act" @click="cfgRef?.open(setting, slots)"><van-icon name="setting-o" /> 配置</span>
      </template>
    </van-nav-bar>

    <van-pull-refresh v-model="loading" @refresh="() => withRefresh(loading, loadAll)">
      <!-- 加载失败（网络/服务异常）：与「未启用」区分，避免异常空响应被误报成未启用 -->
      <van-empty v-if="loadError && !loading" image="network" description="加载失败，请检查网络后重试">
        <van-button round type="primary" size="small" @click="loadAll">重新加载</van-button>
      </van-empty>

      <!-- 未启用 -->
      <van-empty v-else-if="!enabled && !loading" image="search" description="本组织未启用上班打卡">
        <van-button v-if="canManage" round type="primary" size="small" @click="cfgRef?.open(setting, slots)">去配置</van-button>
      </van-empty>

      <template v-else-if="setting">
        <!-- 固定班次：今日状态卡 -->
        <div v-if="!isSlotMode" class="today-card">
          <div class="today-head">
            <span class="today-date">{{ dateLabel(today) }}</span>
            <van-tag v-if="!isWorkday(today)" plain type="warning">非工作日</van-tag>
            <van-tag v-else-if="todayFixed?.status" :type="(STATUS_TAG[todayFixed.status] as 'success')" plain>
              {{ STATUS_TEXT[todayFixed.status] }}
            </van-tag>
          </div>
          <div class="clock-show">
            <div class="clock-item">
              <span class="clock-label">上班</span>
              <span class="clock-time" :class="{ done: !!todayFixed?.clockInAt }">{{ hm(todayFixed?.clockInAt) }}</span>
            </div>
            <div class="clock-divider" />
            <div class="clock-item">
              <span class="clock-label">下班</span>
              <span class="clock-time" :class="{ done: !!todayFixed?.clockOutAt }">{{ hm(todayFixed?.clockOutAt) }}</span>
            </div>
          </div>
          <div v-if="todayFixed?.clockInBy && todayFixed.clockInBy.id !== todayFixed.orgMemberId" class="proxy-note">
            上班由 {{ todayFixed.clockInBy.name }} 代打卡
          </div>
          <div class="clock-actions">
            <van-button round block type="primary" :disabled="!!todayFixed?.clockInAt || !isWorkday(today)" @click="clickClock('in')">
              {{ todayFixed?.clockInAt ? "已打上班卡" : "上班打卡" }}
            </van-button>
            <van-button round block plain type="success" :disabled="!todayFixed?.clockInAt || !!todayFixed?.clockOutAt || !isWorkday(today)" @click="clickClock('out')">
              {{ todayFixed?.clockOutAt ? "已打下班卡" : "下班打卡" }}
            </van-button>
          </div>
          <div class="cfg-hint">
            工作日 {{ (setting.workdays || "").split(",").map((n) => WEEKDAYS[Number(n)]).join("") }} ·
            {{ setting.workStart }} 前打卡 · {{ setting.workEnd }} 后可下班
          </div>
        </div>

        <!-- 时段模式：每时段一行 -->
        <div v-else class="slot-panel">
          <div class="slot-panel-head">
            <span class="today-date">{{ dateLabel(today) }}</span>
            <span class="slot-hint">按时间段打卡</span>
          </div>
          <div v-if="!slots.length" class="no-records">组织暂无启用中的时间段，请联系管理员在日程设置中添加</div>
          <div v-for="s in slots" :key="s.id" class="slot-row">
            <div class="slot-info">
              <b>{{ s.name }}</b>
              <span class="slot-time">{{ s.startTime ?? "--:--" }} ~ {{ s.endTime ?? "--:--" }}</span>
            </div>
            <div class="slot-state">
              <i :class="{ on: slotToday(s.id)?.clockInAt }">上</i>
              <i :class="{ on: slotToday(s.id)?.clockOutAt }">下</i>
              <van-tag v-if="slotToday(s.id)?.status" :type="(STATUS_TAG[slotToday(s.id)!.status] as 'success')" plain>
                {{ STATUS_TEXT[slotToday(s.id)!.status] }}
              </van-tag>
            </div>
            <div class="slot-actions">
              <van-button size="small" round type="primary" :disabled="!!slotToday(s.id)?.clockInAt" @click="clickSlotClock(s, 'in')">
                {{ slotToday(s.id)?.clockInAt ? hm(slotToday(s.id)!.clockInAt) : "上班" }}
              </van-button>
              <van-button size="small" round plain type="success" :disabled="!slotToday(s.id)?.clockInAt || !!slotToday(s.id)?.clockOutAt" @click="clickSlotClock(s, 'out')">
                {{ slotToday(s.id)?.clockOutAt ? hm(slotToday(s.id)!.clockOutAt) : "下班" }}
              </van-button>
            </div>
          </div>
        </div>

        <!-- 代打卡入口 -->
        <div v-if="canProxy" class="proxy-entry" @click="proxyRef?.open()">
          <van-icon name="friends-o" class="proxy-icon" />
          <div class="proxy-text">
            <b>为其他成员打卡</b>
            <span>其他成员没手机时由你代打（可补登最近 {{ setting.retroDays }} 天）</span>
          </div>
          <van-icon name="arrow" class="proxy-arrow" />
        </div>

        <!-- 全员记录入口（管理） -->
        <div v-if="canManage || canReview" class="proxy-entry" @click="allRef?.open()">
          <van-icon name="apps-o" class="proxy-icon" style="color: #07c160" />
          <div class="proxy-text">
            <b>全员考勤</b>
            <span>{{ canReview ? "审核待处理记录，按模板发分" : "查看全员打卡与审核状态" }}</span>
          </div>
          <van-icon name="arrow" class="proxy-arrow" />
        </div>

        <!-- 打卡流水入口：代打卡者看自己代打历史；管理者看全员流水与分析 -->
        <div v-if="canProxy || canManage || canReview" class="proxy-entry" @click="logRef?.open()">
          <van-icon name="notes-o" class="proxy-icon" style="color: #ee9a24" />
          <div class="proxy-text">
            <b>打卡流水</b>
            <span>{{ canManage || canReview ? "全员打卡流水与成员分析" : "你代打过的每一条记录都在这里" }}</span>
          </div>
          <van-icon name="arrow" class="proxy-arrow" />
        </div>

        <!-- 本月记录 -->
        <div class="sec-bar">
          <van-icon name="arrow-left" @click="switchMonth(-1)" />
          <span class="sec-month">{{ month }}</span>
          <van-icon name="arrow" @click="switchMonth(1)" />
        </div>
        <!-- 本月记录：切月 fade 过渡（loadAll 已有 seq 守卫，快速切月不闪错数据） -->
        <Transition name="fade" mode="out-in">
          <div :key="month">
            <div v-if="!records.length" class="no-records">本月暂无考勤记录</div>
            <div v-for="r in records" :key="r.id ?? r.date" class="rec-row" :class="{ absent: r.absent }" @click="r.id && eventsRef?.open(r)">
              <div class="rec-main">
                <div class="rec-date">
                  {{ dateLabel(r.date) }}
                  <span v-if="r.slotName" class="rec-slot">{{ r.slotName }}</span>
                  <van-tag v-if="!r.absent && r.clockInAt && !r.clockOutAt" color="#fdf3e7" text-color="#b45309">上班中</van-tag>
                </div>
                <div class="rec-times">
                  <span :class="{ dim: !r.clockInAt }">{{ hm(r.clockInAt) }}</span>
                  <span class="rec-sep">~</span>
                  <span :class="{ dim: !r.clockOutAt }">{{ r.absent ? "—" : hm(r.clockOutAt) }}</span>
                </div>
              </div>
              <div class="rec-right" @click.stop>
                <van-tag v-if="r.absent" type="default" plain>缺卡</van-tag>
                <template v-else>
                  <van-tag :type="(STATUS_TAG[r.status] as 'success')" plain>{{ STATUS_TEXT[r.status] }}</van-tag>
                  <van-tag v-if="r.reviewStatus && r.reviewStatus !== 'pending'" :type="(REVIEW_TAG[r.reviewStatus] as 'success')" plain>
                    {{ REVIEW_TEXT[r.reviewStatus] }}
                  </van-tag>
                  <span v-if="canReview && r.id && r.reviewStatus === 'pending'" class="rec-review" @click="reviewRef?.open(r)">
                    {{ r.clockInAt && !r.clockOutAt ? "直接下班" : "审核" }}
                  </span>
                  <span v-else-if="canReview && r.id" class="rec-review dim2" @click="reviewRef?.open(r)">复审</span>
                </template>
                <span v-if="r.clockInBy && r.clockInBy.id !== r.orgMemberId" class="rec-proxy">{{ r.clockInBy.name }}代</span>
              </div>
            </div>
            <div v-if="!records.length && loadError" class="no-records">加载失败，下拉重试</div>
            <div class="rec-tip">点记录可查看打卡/审核流水</div>
          </div>
        </Transition>
      </template>
    </van-pull-refresh>

    <!-- 打卡弹窗（本人/代打卡共用） -->
    <ClockDialog
      ref="clockRef"
      v-model:verify="verify"
      :setting="setting"
      :slots="slots"
      :today-records="todayRecords"
      :today="today"
      @pick-date="openCalendar('clock')"
      @success="loadAll"
    />

    <!-- 代打卡面板（成员选择 + 批量 + 结果明细） -->
    <ProxySheet
      ref="proxyRef"
      v-model:verify="verify"
      :setting="setting"
      :slots="slots"
      :today="today"
      @pick-date="openCalendar('batch')"
      @loaded="(s) => (slots = s)"
      @pick="pickMember"
      @success="loadAll"
    />

    <!-- 全员考勤（审核/归档/恢复） -->
    <AllRecordsSheet ref="allRef" :today="today" @pick-date="openCalendar('allRange')" @changed="loadAll" />

    <!-- 打卡流水 -->
    <LogSheet ref="logRef" :today="today" />

    <!-- 考勤配置（管理） -->
    <CfgDialog ref="cfgRef" @saved="(s) => { setting = s; ctx.attendSetting = s; loadAll(); }" />

    <!-- 审核（本月记录行入口） -->
    <ReviewDialog ref="reviewRef" :setting="setting" :today="today" @success="loadAll" />

    <!-- 记录流水详情（本月记录点行） -->
    <EventsDialog ref="eventsRef" v-model:can-see-makeup="canSeeMakeup" />

    <!-- 日期选择（补登/批量/全员记录） -->
    <van-calendar
      :show="showCal"
      :title="CAL_TITLE[calMode]"
      :min-date="calMin"
      :max-date="calMax"
      :type="calMode === 'allRange' ? 'range' : 'single'"
      :allow-same-day="calMode === 'allRange'"
      color="#1989fa"
      @confirm="onCalConfirm"
      @update:show="(v: boolean) => !v && (showCal = false)"
    />
  </div>
</template>

<style scoped>
.page { min-height: 100vh; padding-bottom: 32px; }
.nav-act { color: #1989fa; }
.today-card { margin: 12px 16px; padding: 18px 16px; border-radius: 14px; background: linear-gradient(135deg, #1989fa, #36d399); color: #fff; }
.today-head { display: flex; align-items: center; justify-content: space-between; }
.today-date { font-size: 15px; font-weight: 600; }
.clock-show { display: flex; align-items: center; justify-content: space-around; margin: 20px 0 8px; }
.clock-item { text-align: center; }
.clock-label { display: block; font-size: 12px; opacity: 0.85; }
.clock-time { font-size: 30px; font-weight: 700; font-variant-numeric: tabular-nums; opacity: 0.55; }
.clock-time.done { opacity: 1; }
.clock-divider { width: 1px; height: 40px; background: rgba(255, 255, 255, 0.35); }
.proxy-note { text-align: center; font-size: 12px; opacity: 0.9; margin-bottom: 6px; }
.clock-actions { display: flex; gap: 12px; margin-top: 12px; }
.clock-actions .van-button { flex: 1; }
.cfg-hint { margin-top: 12px; text-align: center; font-size: 12px; opacity: 0.85; }
/* 时段模式 */
.slot-panel { margin: 12px 16px; padding: 14px 16px; border-radius: 14px; background: linear-gradient(135deg, #1989fa, #36d399); color: #fff; }
.slot-panel-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
.slot-hint { font-size: 12px; opacity: 0.85; }
.slot-row { display: flex; align-items: center; gap: 8px; padding: 10px 0; border-bottom: 1px solid rgba(255, 255, 255, 0.2); }
.slot-row:last-child { border-bottom: none; }
.slot-info { flex: 1; display: flex; flex-direction: column; gap: 2px; }
.slot-info b { font-size: 14px; }
.slot-time { font-size: 12px; opacity: 0.85; font-variant-numeric: tabular-nums; }
.slot-state { display: flex; align-items: center; gap: 4px; }
.slot-state i { font-style: normal; width: 20px; height: 20px; line-height: 20px; border-radius: 50%; background: rgba(255, 255, 255, 0.25); color: rgba(255, 255, 255, 0.7); font-size: 11px; text-align: center; }
.slot-state i.on { background: #fff; color: #1989fa; }
.slot-actions { display: flex; gap: 6px; }
.proxy-entry { display: flex; align-items: center; gap: 12px; margin: 12px 16px; padding: 14px; border-radius: 12px; background: #fff; cursor: pointer; }
.proxy-icon { font-size: 22px; color: #1989fa; }
.proxy-text { flex: 1; display: flex; flex-direction: column; gap: 2px; }
.proxy-text b { font-size: 14px; }
.proxy-text span { font-size: 12px; color: #969799; }
.proxy-arrow { color: #c8c9cc; }
.sec-bar { display: flex; align-items: center; gap: 12px; padding: 14px 16px 8px; font-size: 16px; color: #646566; }
.sec-month { font-weight: 600; color: #323233; }
.no-records { text-align: center; color: #969799; font-size: 13px; padding: 24px 0; }
.rec-row { display: flex; align-items: center; gap: 10px; padding: 11px 16px; background: #fff; border-bottom: 1px solid #f7f8fa; cursor: pointer; }
.rec-row.absent { color: #c8c9cc; }
.rec-main { flex: 1; min-width: 0; }
.rec-date { font-size: 13px; font-weight: 500; display: flex; align-items: center; gap: 6px; }
.rec-slot { font-size: 11px; color: #1989fa; background: #eef4ff; padding: 1px 6px; border-radius: 4px; font-weight: 400; }
.rec-times { font-variant-numeric: tabular-nums; font-size: 14px; display: flex; gap: 6px; margin-top: 2px; }
.rec-times .dim { opacity: 0.4; }
.rec-sep { opacity: 0.4; }
.rec-right { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
.rec-proxy { font-size: 11px; color: #1989fa; }
.rec-review { font-size: 12px; color: #ee0a24; font-weight: 600; padding: 2px 6px; }
.rec-review.dim2 { color: #969799; font-weight: 400; }
.rec-tip { text-align: center; color: #c8c9cc; font-size: 11px; padding: 12px 0 4px; }
/* 本月记录切月过渡 */
.fade-enter-active, .fade-leave-active { transition: opacity .16s ease; }
.fade-enter-from, .fade-leave-to { opacity: 0; }
</style>
