<script setup lang="ts">
/**
 * 上班打卡（移动端）
 * - 今日状态卡：上下班大按钮打卡、迟到/早退标记、代打卡留痕
 * - 本月记录：按日倒序，缺卡灰点（过往工作日无记录）
 * - 代打卡（成员级 member.attendance.proxy）：为组员打卡/补登，组员没手机时使用
 * - 考勤管理（org.attendance.manage）：配置上下班时间/工作日/阈值 + 全员记录
 */
import { computed, onMounted, ref, watch } from "vue";
import { showConfirmDialog, showToast } from "vant";
import { useOrgCtx } from "@app/stores/orgctx";
import { useSafeBack, usePopupBack } from "@app/composables/navigation";
import { attendanceApi, type AttendanceRecord, type AttendanceSetting } from "@/api";

const onBack = useSafeBack("/home");
const ctx = useOrgCtx();

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
const STATUS_TEXT: Record<string, string> = { normal: "正常", late: "迟到", early: "早退", late_early: "迟到+早退" };
const STATUS_TAG: Record<string, string> = { normal: "success", late: "warning", early: "warning", late_early: "danger", absent: "default" };

const setting = ref<AttendanceSetting | null>(null);
const today = ref("");
const todayRecord = ref<AttendanceRecord | null>(null);
const month = ref("");
const records = ref<AttendanceRecord[]>([]);
const loading = ref(false);
const clocking = ref(false);
const loadError = ref(false);

/** 是否管理者（配置 + 全员记录） */
const canManage = computed(() => ctx.perm("org.attendance.manage"));
/** 是否可代打卡 */
const canProxy = computed(() => ctx.perm("member.attendance.proxy"));
const enabled = computed(() => !!setting.value?.enabled);

function hm(v: string | null | undefined): string {
  if (!v) return "—";
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return "—";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function dateLabel(date: string): string {
  const [, m, d] = date.split("-");
  const wd = WEEKDAYS[new Date(date + "T00:00:00Z").getUTCDay()];
  return `${Number(m)}月${Number(d)}日 周${wd}`;
}
function isWorkday(date: string): boolean {
  if (!setting.value) return true;
  const csv = (setting.value.workdays || "1,2,3,4,5").split(",").map((s) => s.trim());
  return csv.includes(String(new Date(date + "T00:00:00Z").getUTCDay()));
}

/* ---------- 数据加载 ---------- */
let loadSeq = 0;
async function loadAll() {
  const orgId = ctx.orgId;
  if (!orgId) return;
  const seq = ++loadSeq;
  loading.value = true;
  try {
    // 配置（orgctx 已缓存则复用，避免重复请求）
    if (!ctx.attendLoaded) await ctx.loadAttendance();
    if (seq !== loadSeq) return;
    setting.value = ctx.attendSetting;
    const data = await attendanceApi.me(orgId, month.value || undefined);
    if (seq !== loadSeq) return;
    today.value = data.today;
    todayRecord.value = data.todayRecord;
    month.value = data.month;
    records.value = data.records;
    loadError.value = false;
  } catch (e) {
    if (seq === loadSeq) {
      loadError.value = true;
      showToast(e instanceof Error ? e.message : "加载失败");
    }
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}
function switchMonth(delta: number) {
  const [y, m] = month.value.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  month.value = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  loadAll();
}

/* ---------- 打卡 ---------- */
async function doClock(action: "in" | "out") {
  if (clocking.value || !ctx.orgId) return;
  const label = action === "in" ? "上班打卡" : "下班打卡";
  const cfg = setting.value;
  const timeHint = cfg ? (action === "in" ? `上班时间 ${cfg.workStart}` : `下班时间 ${cfg.workEnd}`) : "";
  try {
    await showConfirmDialog({ title: label, message: `确认${label}？${timeHint}` });
  } catch {
    return;
  }
  clocking.value = true;
  try {
    const r = await attendanceApi.clock({ orgId: ctx.orgId, action });
    todayRecord.value = { ...todayRecord.value, ...r, orgMemberId: r.orgMemberId };
    const statusText = STATUS_TEXT[r.status] ?? "";
    showToast({ type: "success", message: `${label}成功${statusText ? `（${statusText}）` : ""}` });
    loadAll(); // 刷新月列表
  } catch (e) {
    showToast(e instanceof Error ? e.message : "打卡失败");
  } finally {
    clocking.value = false;
  }
}

/* ---------- 代打卡 ---------- */
const showProxy = ref(false);
usePopupBack(showProxy);
const proxyRecords = ref<AttendanceRecord[]>([]);
const proxyMembers = ref<{ id: string; name: string; userId: string | null }[]>([]);
const proxyLoading = ref(false);
const proxyDate = ref("");
const proxyNote = ref("");
const proxyTarget = ref<{ id: string; name: string } | null>(null);
/** 可补登日期（今天起往前 retroDays 天） */
const proxyDates = computed(() => {
  const n = setting.value?.retroDays ?? 1;
  const out: string[] = [];
  for (let i = 0; i <= n; i++) {
    const d = new Date(today.value + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() - i);
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
});
/** 成员行显示的今日状态 */
function memberTodayStatus(memberId: string): AttendanceRecord | undefined {
  return proxyRecords.value.find((r) => r.orgMemberId === memberId);
}
async function openProxy() {
  showProxy.value = true;
  proxyTarget.value = null;
  proxyNote.value = "";
  proxyDate.value = today.value;
  proxyLoading.value = true;
  try {
    const data = await attendanceApi.records(ctx.orgId!, { date: today.value });
    proxyRecords.value = data.records;
    proxyMembers.value = data.members;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载成员失败");
  } finally {
    proxyLoading.value = false;
  }
}
function pickMember(m: { id: string; name: string }) {
  proxyTarget.value = { id: m.id, name: m.name };
  proxyNote.value = "";
  proxyDate.value = today.value;
}
async function doProxyClock(action: "in" | "out") {
  if (!proxyTarget.value || !ctx.orgId || clocking.value) return;
  const label = action === "in" ? "上班打卡" : "下班打卡";
  if (proxyDate.value !== today.value && action === "out") return showToast("过去日期仅支持补登上班打卡");
  try {
    await showConfirmDialog({
      title: `为 ${proxyTarget.value.name}${label}`,
      message: proxyDate.value === today.value ? `确认代打卡？` : `补登 ${proxyDate.value} 的上班打卡`,
    });
  } catch {
    return;
  }
  clocking.value = true;
  try {
    await attendanceApi.clockFor({
      orgId: ctx.orgId,
      orgMemberId: proxyTarget.value.id,
      action,
      date: proxyDate.value === today.value ? undefined : proxyDate.value,
      note: proxyNote.value.trim() || undefined,
    });
    showToast({ type: "success", message: `已为 ${proxyTarget.value.name}${label}` });
    proxyTarget.value = null;
    proxyNote.value = "";
    openProxy(); // 刷新成员状态
    loadAll();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "代打卡失败");
  } finally {
    clocking.value = false;
  }
}

/* ---------- 考勤管理（配置 + 全员记录） ---------- */
const showCfg = ref(false);
usePopupBack(showCfg);
const cfgForm = ref({
  enabled: false,
  workdays: [1, 2, 3, 4, 5] as number[],
  workStart: "08:00",
  workEnd: "17:00",
  lateAfterMin: 10,
  earlyLeaveMin: 10,
  retroDays: 1,
});
const cfgSaving = ref(false);
const DAY_CHIPS = [
  { v: 1, t: "一" }, { v: 2, t: "二" }, { v: 3, t: "三" }, { v: 4, t: "四" },
  { v: 5, t: "五" }, { v: 6, t: "六" }, { v: 0, t: "日" },
];
function openCfg() {
  const s = setting.value;
  cfgForm.value = {
    enabled: !!s?.enabled,
    workdays: s ? (s.workdays || "1,2,3,4,5").split(",").map(Number).filter((n) => n >= 0 && n <= 6) : [1, 2, 3, 4, 5],
    workStart: s?.workStart ?? "08:00",
    workEnd: s?.workEnd ?? "17:00",
    lateAfterMin: s?.lateAfterMin ?? 10,
    earlyLeaveMin: s?.earlyLeaveMin ?? 10,
    retroDays: s?.retroDays ?? 1,
  };
  showCfg.value = true;
}
async function saveCfg() {
  if (!cfgForm.value.workdays.length) return showToast("至少选择一个工作日");
  if (cfgForm.value.workStart >= cfgForm.value.workEnd) return showToast("下班时间需晚于上班时间");
  cfgSaving.value = true;
  try {
    const s = await attendanceApi.saveSetting({
      orgId: ctx.orgId!,
      enabled: cfgForm.value.enabled,
      workdays: [...cfgForm.value.workdays].sort().join(","),
      workStart: cfgForm.value.workStart,
      workEnd: cfgForm.value.workEnd,
      lateAfterMin: cfgForm.value.lateAfterMin,
      earlyLeaveMin: cfgForm.value.earlyLeaveMin,
      retroDays: cfgForm.value.retroDays,
    });
    setting.value = s;
    ctx.attendSetting = s;
    showToast({ type: "success", message: "配置已保存" });
    showCfg.value = false;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    cfgSaving.value = false;
  }
}

/* ---------- 全员记录（管理） ---------- */
const showAll = ref(false);
usePopupBack(showAll);
const allRecords = ref<AttendanceRecord[]>([]);
const allLoading = ref(false);
const allDate = ref("");
async function openAll() {
  allDate.value = allDate.value || today.value;
  showAll.value = true;
  await loadAllRecords();
}
async function loadAllRecords() {
  allLoading.value = true;
  try {
    const data = await attendanceApi.records(ctx.orgId!, { date: allDate.value });
    allRecords.value = data.records;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  } finally {
    allLoading.value = false;
  }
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
        <span v-if="canManage" class="nav-act" @click="openCfg"><van-icon name="setting-o" /> 配置</span>
      </template>
    </van-nav-bar>

    <van-pull-refresh v-model="loading" @refresh="loadAll">
      <!-- 未启用 -->
      <van-empty v-if="!enabled && !loading" image="search" description="本组织未启用上班打卡">
        <van-button v-if="canManage" round type="primary" size="small" @click="openCfg">去配置</van-button>
      </van-empty>

      <template v-else-if="setting">
        <!-- 今日状态卡 -->
        <div class="today-card">
          <div class="today-head">
            <span class="today-date">{{ dateLabel(today) }}</span>
            <van-tag v-if="!isWorkday(today)" plain type="warning">非工作日</van-tag>
            <van-tag v-else-if="todayRecord?.status" :type="(STATUS_TAG[todayRecord.status] as 'success')" plain>
              {{ STATUS_TEXT[todayRecord.status] }}
            </van-tag>
          </div>
          <div class="clock-show">
            <div class="clock-item">
              <span class="clock-label">上班</span>
              <span class="clock-time" :class="{ done: !!todayRecord?.clockInAt }">{{ hm(todayRecord?.clockInAt) }}</span>
            </div>
            <div class="clock-divider" />
            <div class="clock-item">
              <span class="clock-label">下班</span>
              <span class="clock-time" :class="{ done: !!todayRecord?.clockOutAt }">{{ hm(todayRecord?.clockOutAt) }}</span>
            </div>
          </div>
          <div v-if="todayRecord?.clockInBy && todayRecord.clockInBy.id !== todayRecord.orgMemberId" class="proxy-note">
            上班由 {{ todayRecord.clockInBy.name }} 代打卡
          </div>
          <div class="clock-actions">
            <van-button round block type="primary" :loading="clocking" :disabled="!!todayRecord?.clockInAt || !isWorkday(today)" @click="doClock('in')">
              {{ todayRecord?.clockInAt ? "已打上班卡" : "上班打卡" }}
            </van-button>
            <van-button round block plain type="success" :loading="clocking" :disabled="!todayRecord?.clockInAt || !!todayRecord?.clockOutAt || !isWorkday(today)" @click="doClock('out')">
              {{ todayRecord?.clockOutAt ? "已打下班卡" : "下班打卡" }}
            </van-button>
          </div>
          <div class="cfg-hint">
            工作日 {{ (setting.workdays || "").split(",").map((n) => WEEKDAYS[Number(n)]).join("") }} ·
            {{ setting.workStart }} 前打卡 · {{ setting.workEnd }} 后可下班
          </div>
        </div>

        <!-- 代打卡 -->
        <div v-if="canProxy" class="proxy-entry" @click="openProxy">
          <van-icon name="friends-o" class="proxy-icon" />
          <div class="proxy-text">
            <b>为组员打卡</b>
            <span>组员没手机时由你代打（可补登最近 {{ setting.retroDays }} 天）</span>
          </div>
          <van-icon name="arrow" class="proxy-arrow" />
        </div>

        <!-- 本月记录 -->
        <div class="sec-bar">
          <van-icon name="arrow-left" @click="switchMonth(-1)" />
          <span class="sec-month">{{ month }}</span>
          <van-icon name="arrow" @click="switchMonth(1)" />
          <van-tag v-if="canManage" plain type="primary" class="all-tag" @click="openAll">全员记录</van-tag>
        </div>
        <div v-if="!records.length" class="no-records">本月暂无考勤记录</div>
        <div v-for="r in records" :key="r.id ?? r.date" class="rec-row" :class="{ absent: r.absent }">
          <div class="rec-date">{{ dateLabel(r.date) }}</div>
          <div class="rec-times">
            <span :class="{ dim: !r.clockInAt }">{{ hm(r.clockInAt) }}</span>
            <span class="rec-sep">~</span>
            <span :class="{ dim: !r.clockOutAt }">{{ r.absent ? "—" : hm(r.clockOutAt) }}</span>
          </div>
          <div class="rec-right">
            <van-tag v-if="r.absent" type="default" plain>缺卡</van-tag>
            <van-tag v-else :type="(STATUS_TAG[r.status] as 'success')" plain>{{ STATUS_TEXT[r.status] }}</van-tag>
            <span v-if="r.clockInBy && r.clockInBy.id !== r.orgMemberId" class="rec-proxy">{{ r.clockInBy.name }}代</span>
          </div>
        </div>
        <div v-if="!records.length && loadError" class="no-records">加载失败，下拉重试</div>
      </template>
    </van-pull-refresh>

    <!-- 代打卡弹层 -->
    <van-popup :show="showProxy" position="bottom" round :style="{ height: '78vh' }" @update:show="(v: boolean) => !v && (showProxy = false)">
      <div class="popup-title">为组员打卡</div>
      <div class="popup-body">
        <!-- 已选成员：操作区 -->
        <template v-if="proxyTarget">
          <div class="pt-head" @click="proxyTarget = null">
            <van-icon name="arrow-left" />
            <b>{{ proxyTarget.name }}</b>
            <span class="pt-tip">返回列表</span>
          </div>
          <div class="pt-dates">
            <span v-for="d in proxyDates" :key="d" class="chip" :class="{ on: proxyDate === d }" @click="proxyDate = d">
              {{ d === today ? "今天" : dateLabel(d) }}
            </span>
          </div>
          <van-field v-model="proxyNote" label="备注" placeholder="选填，如：忘带手机" maxlength="50" />
          <div class="pt-actions">
            <van-button round block type="primary" :loading="clocking" @click="doProxyClock('in')">上班打卡</van-button>
            <van-button round block plain type="success" :loading="clocking" :disabled="proxyDate !== today" @click="doProxyClock('out')">下班打卡</van-button>
          </div>
        </template>
        <!-- 成员列表 -->
        <template v-else>
          <div class="pt-list">
            <div v-for="m in proxyMembers" :key="m.id" class="pt-row" @click="pickMember(m)">
              <span class="pt-name">{{ m.name }}</span>
              <span v-if="!m.userId" class="pt-unbound">未绑定账号</span>
              <template v-else>
                <span class="pt-state">
                  <i :class="{ on: memberTodayStatus(m.id)?.clockInAt }">上</i>
                  <i :class="{ on: memberTodayStatus(m.id)?.clockOutAt }">下</i>
                </span>
              </template>
              <van-icon name="arrow" class="pt-arrow" />
            </div>
            <van-empty v-if="!proxyLoading && !proxyMembers.length" description="组织暂无成员" />
          </div>
        </template>
      </div>
    </van-popup>

    <!-- 配置弹层 -->
    <van-popup :show="showCfg" position="bottom" round :style="{ height: '78vh' }" @update:show="(v: boolean) => !v && (showCfg = false)">
      <div class="popup-title">考勤配置</div>
      <div class="popup-body">
        <van-cell-group inset>
          <van-cell center title="启用上班打卡">
            <template #right-icon><van-switch v-model="cfgForm.enabled" size="22" /></template>
          </van-cell>
          <van-cell title="工作日">
            <template #label>
              <div class="day-chips">
                <span v-for="d in DAY_CHIPS" :key="d.v" class="chip" :class="{ on: cfgForm.workdays.includes(d.v) }" @click="() => { const i = cfgForm.workdays.indexOf(d.v); i >= 0 ? cfgForm.workdays.splice(i, 1) : cfgForm.workdays.push(d.v); }">周{{ d.t }}</span>
              </div>
            </template>
          </van-cell>
          <van-cell center title="上班时间">
            <input v-model="cfgForm.workStart" type="time" class="time-input" />
          </van-cell>
          <van-cell center title="下班时间">
            <input v-model="cfgForm.workEnd" type="time" class="time-input" />
          </van-cell>
          <van-cell center title="迟到阈值">
            <template #label>上班时间后 N 分钟内算正常</template>
            <van-stepper v-model="cfgForm.lateAfterMin" :min="0" :max="240" />
          </van-cell>
          <van-cell center title="早退阈值">
            <template #label>下班时间前 N 分钟内算早退</template>
            <van-stepper v-model="cfgForm.earlyLeaveMin" :min="0" :max="240" />
          </van-cell>
          <van-cell center title="补登天数">
            <template #label>允许代打卡补登的过去天数</template>
            <van-stepper v-model="cfgForm.retroDays" :min="0" :max="30" />
          </van-cell>
        </van-cell-group>
        <div style="height: 16px" />
        <van-button round block type="primary" :loading="cfgSaving" @click="saveCfg">保存配置</van-button>
      </div>
    </van-popup>

    <!-- 全员记录弹层 -->
    <van-popup :show="showAll" position="bottom" round :style="{ height: '78vh' }" @update:show="(v: boolean) => !v && (showAll = false)">
      <div class="popup-title">全员考勤</div>
      <div class="popup-body">
        <div class="pt-dates">
          <span class="chip" :class="{ on: allDate === today }" @click="() => { allDate = today; loadAllRecords(); }">今天</span>
          <input v-model="allDate" type="date" class="time-input" @change="loadAllRecords" />
        </div>
        <div v-if="allLoading" class="no-records">加载中…</div>
        <template v-else>
          <div v-if="!allRecords.length" class="no-records">当日暂无记录</div>
          <div v-for="r in allRecords" :key="r.id" class="rec-row">
            <div class="rec-date">{{ r.orgMember?.name ?? "?" }}</div>
            <div class="rec-times">
              <span :class="{ dim: !r.clockInAt }">{{ hm(r.clockInAt) }}</span>
              <span class="rec-sep">~</span>
              <span :class="{ dim: !r.clockOutAt }">{{ hm(r.clockOutAt) }}</span>
            </div>
            <div class="rec-right">
              <van-tag :type="(STATUS_TAG[r.status] as 'success')" plain>{{ STATUS_TEXT[r.status] }}</van-tag>
              <span v-if="r.clockInBy && r.clockInBy.id !== r.orgMemberId" class="rec-proxy">{{ r.clockInBy.name }}代</span>
            </div>
          </div>
        </template>
      </div>
    </van-popup>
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
.proxy-entry { display: flex; align-items: center; gap: 12px; margin: 12px 16px; padding: 14px; border-radius: 12px; background: #fff; cursor: pointer; }
.proxy-icon { font-size: 22px; color: #1989fa; }
.proxy-text { flex: 1; display: flex; flex-direction: column; gap: 2px; }
.proxy-text b { font-size: 14px; }
.proxy-text span { font-size: 12px; color: #969799; }
.proxy-arrow { color: #c8c9cc; }
.sec-bar { display: flex; align-items: center; gap: 12px; padding: 14px 16px 8px; font-size: 16px; color: #646566; }
.sec-month { font-weight: 600; color: #323233; }
.all-tag { margin-left: auto; }
.no-records { text-align: center; color: #969799; font-size: 13px; padding: 24px 0; }
.rec-row { display: flex; align-items: center; gap: 10px; padding: 11px 16px; background: #fff; border-bottom: 1px solid #f7f8fa; }
.rec-row.absent { color: #c8c9cc; }
.rec-date { width: 92px; font-size: 13px; font-weight: 500; }
.rec-times { flex: 1; font-variant-numeric: tabular-nums; font-size: 14px; display: flex; gap: 6px; }
.rec-times .dim { opacity: 0.4; }
.rec-sep { opacity: 0.4; }
.rec-right { display: flex; align-items: center; gap: 6px; }
.rec-proxy { font-size: 11px; color: #1989fa; }
.popup-title { padding: 16px; font-size: 16px; font-weight: 600; text-align: center; }
.popup-body { padding: 0 0 24px; height: calc(100% - 56px); overflow-y: auto; }
.pt-head { display: flex; align-items: center; gap: 8px; padding: 4px 16px 12px; font-size: 15px; cursor: pointer; }
.pt-tip { margin-left: auto; font-size: 12px; color: #969799; }
.pt-dates { display: flex; gap: 8px; padding: 4px 16px 10px; flex-wrap: wrap; align-items: center; }
.chip { padding: 5px 12px; border-radius: 999px; background: #f2f3f5; color: #646566; font-size: 12px; cursor: pointer; }
.chip.on { background: #1989fa; color: #fff; }
.pt-actions { display: flex; gap: 12px; padding: 12px 16px; }
.pt-actions .van-button { flex: 1; }
.pt-list { padding: 0 8px; }
.pt-row { display: flex; align-items: center; gap: 10px; padding: 13px 12px; border-bottom: 1px solid #f7f8fa; cursor: pointer; }
.pt-row:active { background: #f7f8fa; }
.pt-name { flex: 1; font-size: 14px; }
.pt-unbound { font-size: 11px; color: #c8c9cc; }
.pt-state { display: flex; gap: 4px; }
.pt-state i { font-style: normal; width: 22px; height: 22px; line-height: 22px; border-radius: 50%; background: #f2f3f5; color: #c8c9cc; font-size: 12px; text-align: center; }
.pt-state i.on { background: #07c160; color: #fff; }
.pt-arrow { color: #c8c9cc; }
.time-input { border: none; text-align: right; font-size: 14px; color: #323233; background: transparent; }
.day-chips { display: flex; gap: 8px; flex-wrap: wrap; padding-top: 6px; }
</style>
