<script setup lang="ts">
import { computed, ref } from "vue";
import { useOrgCtx } from "@app/stores/orgctx";
import { attendanceApi, type AttendanceRecord, type AttendanceSlot, type AttendanceSetting } from "@/api";
import { matchKeywords } from "@app/utils/search";
import { showConfirmDialog, showToast } from "vant";
import HighlightText from "@app/components/HighlightText.vue";
import { dateLabel, type MemberLite } from "./shared";

/** 代打卡面板：成员列表（点行单打 / 批量勾选）+ 批量提交弹窗 + 结果明细弹窗 */
const props = defineProps<{
  setting: AttendanceSetting | null;
  slots: AttendanceSlot[];
  today: string;
}>();
const emit = defineEmits<{
  /** 拉到最新时段列表时同步给 view（入口区渲染用） */
  loaded: [slots: AttendanceSlot[]];
  /** 点选单个成员 → view 打开 ClockDialog */
  pick: [member: MemberLite, action: "in" | "out"];
  success: [];
}>();
const verify = defineModel<{ required: boolean; cooldownSec: number } | null>("verify", { default: null });

const ctx = useOrgCtx();
const isSlotMode = computed(() => !!props.setting?.useTimeSlots);

/* ---------- 成员列表（普通/批量双模式） ---------- */
const show = ref(false);
const proxyRecords = ref<AttendanceRecord[]>([]);
const proxyMembers = ref<MemberLite[]>([]);
const proxyQ = ref("");
const proxyMembersFiltered = computed(() => {
  const q = proxyQ.value.trim();
  return q ? proxyMembers.value.filter((m) => matchKeywords(q, [m.name])) : proxyMembers.value;
});
const proxyLoading = ref(false);
function memberTodayStatus(memberId: string): AttendanceRecord | undefined {
  return proxyRecords.value.find((r) => r.orgMemberId === memberId);
}
function memberTodayTimes(memberId: string): number {
  return proxyRecords.value.filter((r) => r.orgMemberId === memberId && r.clockInAt).length;
}
/** 成员今日打卡进度：应打 = 启用时段数（固定班次为 1）；已打 = 有上班卡的记录数 */
function memberTodayProgress(memberId: string): { done: number; todo: number } {
  const useSlots = !!props.setting?.useTimeSlots;
  const white = props.setting?.slotIds ? (JSON.parse(props.setting.slotIds) as string[]) : [];
  const total = useSlots ? (white.length ? white.length : props.slots.length) : 1;
  const done = memberTodayTimes(memberId);
  return { done, todo: Math.max(0, total - done) };
}
function memberTodayText(memberId: string): { text: string; full: boolean } {
  const { done, todo } = memberTodayProgress(memberId);
  if (!done && todo) return { text: `今日未打卡 · 还应打 ${todo} 次`, full: false };
  if (todo) return { text: `已打 ${done} 次 · 未打 ${todo} 次`, full: false };
  return { text: `已打 ${done} 次 · 全部完成`, full: true };
}

/* ---------- 批量勾选 ---------- */
const proxyBatchMode = ref(false);
const batchSelected = ref<string[]>([]);
const batchSelectedMap = ref(new Map<string, { id: string; name: string }>());
const batchSelectedMembers = computed(() =>
  batchSelected.value.map((id) => batchSelectedMap.value.get(id)).filter((m): m is { id: string; name: string } => !!m)
);
const batchAll = computed(
  () => proxyMembersFiltered.value.length > 0 && proxyMembersFiltered.value.every((m) => batchSelected.value.includes(m.id))
);
function toggleProxyBatch() {
  proxyBatchMode.value = !proxyBatchMode.value;
  batchSelected.value = [];
  batchSelectedMap.value = new Map();
  navigator.vibrate?.(8);
}
function closeProxy() {
  show.value = false;
  proxyBatchMode.value = false;
  batchSelected.value = [];
  batchSelectedMap.value = new Map();
  proxyQ.value = "";
}
function toggleBatchAll() {
  if (batchAll.value) {
    batchSelected.value = [];
    batchSelectedMap.value = new Map();
  } else {
    batchSelected.value = proxyMembersFiltered.value.map((m) => m.id);
    batchSelectedMap.value = new Map(proxyMembersFiltered.value.map((m) => [m.id, m] as const));
  }
  navigator.vibrate?.(8);
}
function toggleBatchMember(id: string) {
  const i = batchSelected.value.indexOf(id);
  if (i >= 0) {
    batchSelected.value.splice(i, 1);
    batchSelectedMap.value.delete(id);
  } else {
    batchSelected.value.push(id);
    const m = proxyMembers.value.find((x) => x.id === id);
    if (m) batchSelectedMap.value.set(id, m);
  }
  navigator.vibrate?.(8);
}

/* ---------- 批量提交弹窗 ---------- */
const showBatch = ref(false);
const batchAction = ref<"in" | "out">("in");
const batchSlotId = ref("");
const batchDate = ref("");
const batchNote = ref("");
const batchCode = ref("");
const batchSaving = ref(false);
const batchSlot = computed(() => props.slots.find((s) => s.id === batchSlotId.value) ?? null);
const batchDateText = computed(() => (batchDate.value === props.today ? `今天（${dateLabel(batchDate.value)}）` : dateLabel(batchDate.value)));
const codeCountdown = ref(0);
const codeSending = ref(false);
const needVerify = computed(() => !!verify.value?.required);
let codeTimer: ReturnType<typeof setInterval> | null = null;
function stopCodeTimer() {
  if (codeTimer) {
    clearInterval(codeTimer);
    codeTimer = null;
  }
}
async function sendClockCode() {
  if (!ctx.orgId || codeSending.value || codeCountdown.value > 0) return;
  codeSending.value = true;
  try {
    const r = await attendanceApi.sendClockCode(ctx.orgId);
    stopCodeTimer();
    codeCountdown.value = r.cooldownSec || 120;
    codeTimer = setInterval(() => {
      codeCountdown.value -= 1;
      if (codeCountdown.value <= 0) stopCodeTimer();
    }, 1000);
    showToast({ type: "success", message: "验证码已发送至登录邮箱" });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "发送失败";
    const m = msg.match(/(\d+)\s*秒/);
    if (m) {
      stopCodeTimer();
      codeCountdown.value = Math.min(Number(m[1]), 180);
      codeTimer = setInterval(() => {
        codeCountdown.value -= 1;
        if (codeCountdown.value <= 0) stopCodeTimer();
      }, 1000);
    }
    showToast(msg);
  } finally {
    codeSending.value = false;
  }
}

/** 批量结果明细（统一在结果弹窗展示：处理数量/完成数量/失败名单与原因） */
type BatchResult = {
  action: "in" | "out";
  total: number;
  okList: { name: string; round?: number }[];
  failList: { name: string; error?: string }[];
};
const batchResult = ref<BatchResult | null>(null);

function openBatch() {
  if (!batchSelected.value.length) return showToast("先勾选要打卡的成员");
  batchAction.value = "in";
  batchSlotId.value = props.slots[0]?.id ?? "";
  batchDate.value = props.today;
  batchNote.value = "";
  batchCode.value = "";
  show.value = false; // 关成员列表，开批量弹窗
  showBatch.value = true;
}
async function submitBatch() {
  if (!ctx.orgId || batchSaving.value) return;
  const note = batchNote.value.trim();
  if (props.setting?.requireNote && !note) return showToast("请填写打卡原因");
  const parts = [`为 ${batchSelected.value.length} 名成员${batchAction.value === "in" ? "上班" : "下班"}打卡`, batchDateText.value];
  if (batchDate.value !== props.today) parts.push("补登");
  if (isSlotMode.value && batchSlot.value) parts.push(batchSlot.value.name);
  if (needVerify.value && !/^\d{6}$/.test(batchCode.value.trim())) return showToast("请输入 6 位邮件验证码");
  try {
    await showConfirmDialog({ title: "确认批量打卡", message: parts.filter(Boolean).join(" · ") });
  } catch {
    return;
  }
  batchSaving.value = true;
  try {
    const r = await attendanceApi.clockBatch({
      orgId: ctx.orgId,
      memberIds: [...batchSelected.value],
      action: batchAction.value,
      date: batchDate.value !== props.today ? batchDate.value : undefined,
      timeSlotId: isSlotMode.value ? batchSlotId.value || undefined : undefined,
      note: note || undefined,
      code: needVerify.value ? batchCode.value.trim() : undefined,
    });
    const okList = r.results
      .filter((x) => x.ok)
      .map((x) => ({ name: x.name, ...(x.round && x.round > 1 ? { round: x.round } : {}) }));
    const failed = r.results.filter((x) => !x.ok);
    const failList = failed.map((x) => ({ name: x.name, error: x.error }));
    batchResult.value = { action: batchAction.value, total: r.results.length, okList, failList };
    // 失败成员保留勾选，可改时段/备注后重试
    const keep = new Map<string, { id: string; name: string }>();
    for (const x of failed) {
      const m = proxyMembers.value.find((y) => y.id === x.memberId);
      if (m) keep.set(m.id, { id: m.id, name: m.name });
    }
    batchSelectedMap.value = keep;
    batchSelected.value = [...keep.keys()];
    if (!failList.length) {
      showBatch.value = false;
      proxyBatchMode.value = false;
      batchSelectedMap.value = new Map();
      batchSelected.value = [];
    }
    emit("success");
    // 刷新成员今日进度
    attendanceApi
      .records(ctx.orgId, { date: props.today })
      .then((d) => (proxyRecords.value = d.records))
      .catch(() => {});
  } catch (e) {
    const msg = e instanceof Error ? e.message : "批量打卡失败";
    if (msg.includes("验证码") && !needVerify.value) verify.value = { required: true, cooldownSec: 120 };
    showToast(msg);
  } finally {
    batchSaving.value = false;
  }
}
/** 结果弹窗按钮：关闭并回到批量弹窗（失败成员仍勾选，可调整后重试） */
function retryFailed() {
  batchResult.value = null;
  if (batchSelected.value.length) showBatch.value = true;
  else proxyBatchMode.value = false;
}
/** 结果弹窗按钮：全部完成，关闭所有 */
function finishBatch() {
  batchResult.value = null;
  showBatch.value = false;
  show.value = false;
  proxyBatchMode.value = false;
  batchSelected.value = [];
  batchSelectedMap.value = new Map();
}

/* ---------- 生命周期 ---------- */
async function open() {
  show.value = true;
  proxyLoading.value = true;
  proxyBatchMode.value = false;
  batchSelected.value = [];
  batchSelectedMap.value = new Map();
  try {
    const data = await attendanceApi.records(ctx.orgId!, { date: props.today });
    proxyRecords.value = data.records;
    proxyMembers.value = data.members;
    if (data.slots?.length) emit("loaded", data.slots);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载成员失败");
  } finally {
    proxyLoading.value = false;
  }
}
/** 日历确认回调（批量打卡日期，日历实例留在 view） */
function setBatchDate(d: string) {
  batchDate.value = d;
}
defineExpose({ open, setBatchDate });
</script>

<template>
  <!-- 代打卡成员列表（点行直接打卡；右上「批量」进入多选，交互对齐成员管理） -->
  <van-popup :show="show" position="bottom" round :style="{ height: '76vh' }" @update:show="(v: boolean) => !v && closeProxy()">
    <div class="popup-title proxy-title">
      <span>为其他成员打卡（{{ dateLabel(today) }}）</span>
      <span class="proxy-batch-toggle" @click="toggleProxyBatch">{{ proxyBatchMode ? "取消" : "批量" }}</span>
    </div>
    <div class="popup-body">
      <van-search v-model="proxyQ" placeholder="搜索成员姓名" />
      <div v-if="proxyBatchMode && batchSelected.length" class="psel-strip">
        <span class="psel-label">已选 {{ batchSelected.length }}</span>
        <div class="psel-chips">
          <span v-for="m in batchSelectedMembers" :key="m.id" class="psel-chip" @click="toggleBatchMember(m.id)">
            {{ m.name }}<van-icon name="cross" size="10" />
          </span>
        </div>
      </div>
      <div class="batch-tip">{{ proxyBatchMode ? "点成员勾选/取消，选好后点底部「批量打卡」" : "点成员直接打卡（可附照片）；多人一起打点右上「批量」" }}</div>
      <div class="pt-list" :class="{ 'has-bar': proxyBatchMode }">
        <div v-for="m in proxyMembersFiltered" :key="m.id" class="pt-row" @click="proxyBatchMode ? toggleBatchMember(m.id) : emit('pick', m, memberTodayStatus(m.id)?.clockInAt && !memberTodayStatus(m.id)?.clockOutAt ? 'out' : 'in')">
          <span v-if="proxyBatchMode" class="batch-check row" @click.stop="toggleBatchMember(m.id)">
            <van-icon :name="batchSelected.includes(m.id) ? 'checked' : 'circle'" :class="{ on: batchSelected.includes(m.id) }" />
          </span>
          <div class="pt-avatar">{{ m.name.slice(0, 1) }}</div>
          <div class="pt-info">
            <div class="pt-name-line">
              <span class="pt-name"><HighlightText :text="m.name" :query="proxyQ" /></span>
              <van-tag v-if="!m.userId" plain type="warning">未绑定账号</van-tag>
            </div>
            <div v-if="m.userId" class="pt-sub" :class="{ full: memberTodayText(m.id).full }">{{ memberTodayText(m.id).text }}</div>
          </div>
          <template v-if="m.userId">
            <span class="pt-state">
              <i :class="{ on: memberTodayStatus(m.id)?.clockInAt }">上</i>
              <i :class="{ on: memberTodayStatus(m.id)?.clockOutAt }">下</i>
            </span>
          </template>
          <van-icon name="arrow" class="pt-arrow" />
        </div>
        <van-empty v-if="!proxyLoading && !proxyMembersFiltered.length" :description="proxyMembers.length ? '无匹配成员' : '组织暂无成员'" />
      </div>
    </div>
    <!-- 批量模式底部悬浮操作条 -->
    <div v-if="proxyBatchMode" class="pbatch-bar">
      <div class="pbatch-left" @click="toggleBatchAll">
        <van-icon :name="batchAll ? 'checked' : 'circle'" :class="{ on: batchAll }" />
        <span>全选（{{ batchSelected.length }}）</span>
      </div>
      <van-button size="small" round type="primary" :disabled="!batchSelected.length" @click="openBatch">批量打卡</van-button>
    </div>
  </van-popup>

  <!-- 批量代打卡弹窗 -->
  <van-popup :show="showBatch" position="bottom" round :style="{ height: '76vh' }" @update:show="(v: boolean) => !v && (showBatch = false)">
    <div class="popup-title">批量打卡（已选 {{ batchSelected.length }} 人）</div>
    <div class="popup-body">
      <van-cell-group inset>
        <van-cell title="打卡动作">
          <van-radio-group v-model="batchAction" direction="horizontal">
            <van-radio name="in">上班打卡</van-radio>
            <van-radio name="out">下班打卡</van-radio>
          </van-radio-group>
          <template #label>
            <span class="lock-hint">成员状态不一：未打上班的成员下班会失败（逐人报错）；已打完一轮的成员再打上班算新一轮，需备注</span>
          </template>
        </van-cell>
        <van-cell is-link title="打卡日期" :value="batchDate === today ? `今天 ${batchDateText}` : batchDateText" @click="$emit('pick-date')" />
        <van-cell v-if="isSlotMode && slots.length" title="打卡时段">
          <template #label>
            <div class="day-chips">
              <span v-for="s in slots" :key="s.id" class="chip" :class="{ on: batchSlotId === s.id }" @click="batchSlotId = s.id">{{ s.name }}</span>
            </div>
          </template>
        </van-cell>
        <van-field
          v-model="batchNote"
          :label="setting?.requireNote ? '打卡原因' : '原因（选填）'"
          type="textarea"
          rows="2"
          autosize
          maxlength="200"
          show-word-limit
          placeholder="应用于所有勾选成员，如：集体活动统一代打"
        />
        <!-- 打卡邮件验证码（批量操作人通常持代打权限已豁免；规则收紧时此处兜底） -->
        <van-field v-if="needVerify" v-model="batchCode" type="digit" maxlength="6" placeholder="6 位邮箱验证码">
          <template #label>
            <span>验证码</span>
            <span class="code-hint">（发送至登录邮箱，2 分钟内仅可发送一次）</span>
          </template>
          <template #button>
            <van-button size="small" plain type="primary" :disabled="codeCountdown > 0" :loading="codeSending" @click="sendClockCode">
              {{ codeCountdown > 0 ? `${codeCountdown}s 后重发` : "发送验证码" }}
            </van-button>
          </template>
        </van-field>
      </van-cell-group>
      <div class="batch-tip" style="margin-top: 10px">批量打卡不携带附件；需附照片请用单个成员打卡</div>
      <div style="height: 16px" />
      <van-button round block type="primary" :loading="batchSaving" @click="submitBatch">确认批量打卡</van-button>
    </div>
  </van-popup>

  <!-- 批量结果明细弹窗：处理数量 / 完成数量 / 失败名单与原因 -->
  <van-popup v-if="batchResult" :show="!!batchResult" round style="width: 86vw" @update:show="(v: boolean) => !v && (batchResult = null)">
    <div class="popup-title">批量打卡结果</div>
    <div class="popup-body br-body">
      <div class="br-summary">
        <span>处理 {{ batchResult.total }} 人</span>
        <span class="br-ok">完成 {{ batchResult.okList.length }}</span>
        <span v-if="batchResult.failList.length" class="br-fail">失败 {{ batchResult.failList.length }}</span>
      </div>
      <div v-if="batchResult.okList.length" class="br-list ok">
        <div v-for="(x, i) in batchResult.okList" :key="i" class="br-row">
          <van-icon name="passed" class="br-ic ok" />
          <span class="br-name">{{ x.name }}</span>
          <span class="br-note">{{ batchResult.action === "in" ? "已打上班" : "已打下班" }}<template v-if="x.round">（第 {{ x.round }} 次上班）</template></span>
        </div>
      </div>
      <div v-if="batchResult.failList.length" class="br-list fail">
        <div v-for="(x, i) in batchResult.failList" :key="i" class="br-row">
          <van-icon name="close" class="br-ic fail" />
          <span class="br-name">{{ x.name }}</span>
          <span class="br-note">{{ x.error ?? "打卡失败" }}</span>
        </div>
      </div>
      <div style="height: 12px" />
      <div class="br-btns">
        <van-button v-if="batchResult.failList.length" round plain type="primary" @click="retryFailed">重试失败成员</van-button>
        <van-button round type="primary" @click="finishBatch">完成</van-button>
      </div>
    </div>
  </van-popup>
</template>

<style src="./dialogs.css"></style>
