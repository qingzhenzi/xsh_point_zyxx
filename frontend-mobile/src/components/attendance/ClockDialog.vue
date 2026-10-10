<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useOrgCtx } from "@app/stores/orgctx";
import { attendanceApi, type AttendanceRecord, type AttendanceSlot, type AttendanceSetting } from "@/api";
import { showConfirmDialog, showToast } from "vant";
import { dateLabel, hm, STATUS_TEXT } from "./shared";

/** 单人打卡弹窗（本人/代打卡共用）：验证码、附件、多轮上班提示、超期补卡 */
const props = defineProps<{
  setting: AttendanceSetting | null;
  slots: AttendanceSlot[];
  /** 本人今日记录（代打卡时组件内部自拉） */
  todayRecords: AttendanceRecord[];
  today: string;
}>();
const emit = defineEmits<{ success: [] }>();
/** 验证码需求状态（与批量打卡共享：任一处触发 required 都同步） */
const verify = defineModel<{ required: boolean; cooldownSec: number } | null>("verify", { default: null });

const ctx = useOrgCtx();
const isSlotMode = computed(() => !!props.setting?.useTimeSlots);

const show = ref(false);
const clockTarget = ref<{ id: string; name: string } | null>(null);
const clockAction = ref<"in" | "out">("in");
const clockSlot = ref<AttendanceSlot | null>(null);
const clockDate = ref("");
const clockNote = ref("");
const clockFiles = ref<{ file?: File; status?: "uploading" | "done" | "failed"; message?: string }[]>([]);
const clocking = ref(false);
const uploadedIds = new Map<object, string>();
const upLimits = { maxSizeMb: 5, maxCount: 5 };

const retroLimit = computed(() => {
  const days = props.setting?.retroDays ?? 1;
  const d = new Date(props.today + "T00:00:00");
  d.setDate(d.getDate() - days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
});
const isOverdue = computed(() => !!clockTarget.value && clockDate.value < retroLimit.value);
const clockActionText = computed(() => (clockAction.value === "in" ? "上班打卡" : "下班打卡"));
const clockTitle = computed(() => (clockTarget.value ? `为 ${clockTarget.value.name}打卡` : clockActionText.value));
const clockDateReadonly = computed(() => !clockTarget.value); // 本人打卡仅今天；代打卡可选补登日

/** 打卡目标当前记录（本人=本地今日记录最新轮；代打卡=按日期拉取 targetState） */
const targetState = ref<AttendanceRecord | null>(null);
const targetRecord = computed<AttendanceRecord | null>(() => {
  if (!clockTarget.value) return isSlotMode.value ? (clockSlot.value ? slotToday(clockSlot.value.id) : null) : todayFixed.value;
  return targetState.value;
});
/** 打卡目标今日已有轮数（本人=本地今日记录；代打卡=拉取时统计） */
const targetRoundCount = ref(0);
const targetRounds = computed(() => {
  if (clockTarget.value) return targetRoundCount.value;
  const key = isSlotMode.value ? clockSlot.value?.id || "-" : "-";
  return props.todayRecords.filter((r) => r.slotKey === key).length;
});

const todayFixed = computed(() => props.todayRecords.find((r) => r.slotKey === "-") ?? null);
function slotToday(slotId: string): AttendanceRecord | null {
  return props.todayRecords.find((r) => r.slotKey === slotId) ?? null;
}

/** 动作锁定：上一轮未打下班前禁选上班（闭合轮允许再次上班=新一轮，需不同备注） */
const inDisabled = computed(() => !!targetRecord.value?.clockInAt && !targetRecord.value?.clockOutAt);
const outDisabled = computed(() => !targetRecord.value?.clockInAt || !!targetRecord.value?.clockOutAt);
const bothClocked = computed(() => !!targetRecord.value?.clockInAt && !!targetRecord.value?.clockOutAt);
watch([inDisabled, outDisabled], () => {
  if (clockAction.value === "in" && inDisabled.value && !outDisabled.value) clockAction.value = "out";
  else if (clockAction.value === "out" && outDisabled.value && !inDisabled.value) clockAction.value = "in";
});

/** 拉取代打卡目标的当日记录（状态条 + 动作锁定 + 轮数；本人无需拉取）；序号守卫防快速切时段/日期时旧响应覆盖新状态 */
let targetSeq = 0;
async function loadTargetState() {
  const seq = ++targetSeq;
  if (!clockTarget.value || !ctx.orgId) {
    targetState.value = null;
    targetRoundCount.value = 0;
    return;
  }
  try {
    const d = await attendanceApi.records(ctx.orgId, { date: clockDate.value, orgMemberIds: clockTarget.value.id });
    if (seq !== targetSeq) return; // 已切到其它时段/日期，丢弃旧响应
    const key = isSlotMode.value ? clockSlot.value?.id || "-" : "-";
    const mine = d.records.filter((r) => r.orgMemberId === clockTarget.value!.id && r.slotKey === key);
    targetRoundCount.value = mine.length;
    targetState.value = mine[0] ?? null; // 最新轮在前（接口按创建时间倒序）
  } catch {
    if (seq === targetSeq) {
      targetState.value = null; // 拉不到时不锁定动作，提交由后端状态校验兑底
    }
  }
}

/** 弹窗内切换时段（代打卡需重拉目标状态以刷新动作锁定） */
function chooseClockSlot(s: AttendanceSlot) {
  if (clockSlot.value?.id === s.id) return;
  clockSlot.value = s;
  if (clockTarget.value) void loadTargetState();
}

/* ---------- 打卡邮件验证码（verify.required 时显示；发送冷却 2 分钟） ---------- */
const clockCode = ref("");
const codeCountdown = ref(0);
const codeSending = ref(false);
const needVerify = computed(() => !!verify.value?.required);
let codeTimer: ReturnType<typeof setInterval> | null = null;
function startCodeTimer(sec: number) {
  stopCodeTimer();
  codeCountdown.value = sec;
  codeTimer = setInterval(() => {
    codeCountdown.value -= 1;
    if (codeCountdown.value <= 0) stopCodeTimer();
  }, 1000);
}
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
    startCodeTimer(r.cooldownSec || 120);
    showToast({ type: "success", message: "验证码已发送至登录邮箱" });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "发送失败";
    const m = msg.match(/(\d+)\s*秒/);
    if (m) startCodeTimer(Math.min(Number(m[1]), 180));
    showToast(msg);
  } finally {
    codeSending.value = false;
  }
}

/* ---------- 附件（staging 直传，打卡成功后转正） ---------- */
async function fileHash(f: File): Promise<string | null> {
  try {
    const buf = await f.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}
async function uploadItem(it: { file?: File }, f: File) {
  it.status = "uploading";
  try {
    const hash = await fileHash(f);
    const r = await attendanceApi.stageAttachment({
      orgId: ctx.orgId!,
      fileName: f.name,
      fileSize: f.size,
      mimeType: f.type || "application/octet-stream",
      ...(hash && { sha256: hash }),
    });
    await fetch(r.uploadUrl, { method: r.method || "PUT", body: f, headers: r.headers });
    it.status = "done";
    uploadedIds.set(it, r.id);
  } catch (e) {
    it.status = "failed";
    it.message = e instanceof Error ? e.message : "上传失败";
  }
}
async function afterRead(items: { file?: File } | { file?: File }[]) {
  for (const it of Array.isArray(items) ? items : [items]) {
    if (it.file) void uploadItem(it, it.file);
  }
}
function onClickPreview(item: { file?: File; status?: string }) {
  if (item.file) window.URL.createObjectURL(item.file);
}
function onItemDelete(item: { file?: File }) {
  const id = uploadedIds.get(item);
  if (id) {
    void attendanceApi.deleteAttachment(ctx.orgId!, id).catch(() => {});
    uploadedIds.delete(item);
  }
}
function onOversize() {
  showToast(`单个附件不能超过 ${upLimits.maxSizeMb}MB`);
}

/* ---------- 提交 ---------- */
async function submitClock() {
  if (!ctx.orgId || clocking.value) return;
  const note = clockNote.value.trim();
  if (props.setting?.requireNote && !note) return showToast("请填写打卡原因");
  if (clockFiles.value.some((f) => f.status === "uploading")) return showToast("附件上传中，请稍候");
  if (clockFiles.value.some((f) => f.status === "failed")) return showToast("有附件上传失败，请删除或重试");
  // 动作状态守卫（与弹窗禁用态一致，后端也会校验）
  if (clockAction.value === "in" && inDisabled.value) return showToast("已打过上班卡，请先打下班卡");
  if (clockAction.value === "out" && outDisabled.value)
    return showToast(targetRecord.value?.clockOutAt ? "已打过下班卡，请勿重复打卡" : "请先打上班卡");
  // 再次上班（新轮次）：备注必填（后端还会校验不得与此前轮次重复）
  const isNewRound = clockAction.value === "in" && bothClocked.value;
  if (isNewRound && !note) return showToast("再次打卡需填写备注说明额外打卡原因");
  if (needVerify.value && !/^\d{6}$/.test(clockCode.value.trim())) return showToast("请输入 6 位邮件验证码");
  const isProxy = !!clockTarget.value;
  const isRetro = clockDate.value !== props.today;
  if (isProxy && isRetro && clockAction.value === "out" && !isSlotMode.value) {
    return showToast("过去日期请先补登上班打卡");
  }
  if (isOverdue.value && note.length < 4) return showToast("超期补卡必须填写详细备注说明补卡原因");
  const parts = [`${clockTarget.value ? `为 ${clockTarget.value.name}` : ""}${clockActionText.value}`];
  if (isNewRound) parts.push(`第 ${targetRounds.value + 1} 次上班`);
  if (isRetro) parts.push(isOverdue.value ? `超期补卡 ${dateLabel(clockDate.value)}` : `补登 ${dateLabel(clockDate.value)}`);
  try {
    await showConfirmDialog({ title: "确认打卡", message: parts.filter(Boolean).join(" · ") });
  } catch {
    return;
  }
  clocking.value = true;
  try {
    const payload = {
      orgId: ctx.orgId,
      action: clockAction.value,
      date: isRetro ? clockDate.value : undefined,
      timeSlotId: isSlotMode.value ? clockSlot.value?.id || undefined : undefined,
      note: note || undefined,
      code: needVerify.value ? clockCode.value.trim() : undefined,
      attachmentIds: [...uploadedIds.values()],
    };
    const r = isProxy
      ? await attendanceApi.clockFor({ ...payload, orgMemberId: clockTarget.value!.id })
      : await attendanceApi.clock(payload);
    showToast({
      type: "success",
      message:
        clockAction.value === "in" && r.round > 1
          ? `第 ${r.round} 次上班打卡成功${STATUS_TEXT[r.status] ? `（${STATUS_TEXT[r.status]}）` : ""}`
          : `打卡成功`,
    });
    show.value = false;
    emit("success");
  } catch (e) {
    const msg = e instanceof Error ? e.message : "打卡失败";
    // 后端要求验证码而本地未显示时（规则变更兑底）：展开验证码行
    if (msg.includes("验证码") && !needVerify.value) verify.value = { required: true, cooldownSec: 120 };
    showToast(msg);
  } finally {
    clocking.value = false;
  }
}

/** 入口：view 的按钮/时段行/代打卡成员选择统一调用 */
function open(opts: { target: { id: string; name: string } | null; action: "in" | "out"; slot?: AttendanceSlot | null; date?: string }) {
  clockTarget.value = opts.target;
  clockAction.value = opts.action;
  clockSlot.value = opts.slot ?? null;
  clockDate.value = opts.date || props.today;
  clockNote.value = "";
  clockCode.value = "";
  clockFiles.value = [];
  uploadedIds.clear();
  targetState.value = null;
  targetRoundCount.value = 0;
  show.value = true;
  if (clockTarget.value) void loadTargetState();
}
/** 日历确认回调（代打卡补登日期，日历实例留在 view） */
function setClockDate(d: string) {
  clockDate.value = d;
  if (clockTarget.value) void loadTargetState();
}
defineExpose({ open, setClockDate });
</script>

<template>
  <van-popup :show="show" position="bottom" round :style="{ height: '72vh' }" @update:show="(v: boolean) => !v && (show = false)">
    <div class="popup-title">{{ clockTitle }}</div>
    <div class="popup-body">
      <van-cell-group inset>
        <!-- 目标当前状态：动作可选范围由此决定（已打过的卡禁选） -->
        <van-cell title="当前状态" :label="clockTarget ? clockTarget.name : `本人 · ${dateLabel(clockDate)}`">
          <template #value>
            <span class="clock-state" :class="{ dim: !targetRecord?.clockInAt }">上班 {{ hm(targetRecord?.clockInAt) }}</span>
            <span class="clock-state sep">·</span>
            <span class="clock-state" :class="{ dim: !targetRecord?.clockOutAt }">下班 {{ hm(targetRecord?.clockOutAt) }}</span>
          </template>
        </van-cell>
        <!-- 打卡动作（本人从按钮进入已定位；代打卡可切换；已打过的动作禁选） -->
        <van-cell title="打卡动作">
          <van-radio-group v-model="clockAction" direction="horizontal">
            <van-radio name="in" :disabled="inDisabled">上班打卡</van-radio>
            <van-radio name="out" :disabled="outDisabled">下班打卡</van-radio>
          </van-radio-group>
          <template #label>
            <span v-if="clockAction === 'in' && bothClocked" class="round-hint">本时段今日已有 {{ targetRounds }} 轮打卡，本次为第 {{ targetRounds + 1 }} 次上班，请填写与此前不同的备注说明额外打卡原因</span>
            <span v-else-if="clockAction === 'in' && inDisabled" class="lock-hint">已打过上班卡，请先打下班卡</span>
            <span v-else-if="clockAction === 'out' && bothClocked" class="lock-hint">最新一轮已闭合，无需再打下班</span>
            <span v-else-if="outDisabled" class="lock-hint">尚未打上班卡，先打上班</span>
          </template>
        </van-cell>
        <!-- 代打卡：可补登日期（日历选择） -->
        <van-cell
          v-if="!clockDateReadonly"
          is-link
          title="归属日期"
          :value="clockDate === today ? `今天 ${dateLabel(clockDate)}` : `${dateLabel(clockDate)}（补登）`"
          @click="$emit('pick-date')"
        />
        <!-- 时段模式：本人从时段行进入已锁定；代打卡可选时段 -->
        <van-cell v-if="isSlotMode && clockSlot" :title="clockAction === 'in' ? '上班时段' : '下班时段'" :value="`${clockSlot.name} ${clockSlot.startTime ?? ''}~${clockSlot.endTime ?? ''}`" />
        <van-cell v-if="isSlotMode && clockTarget && slots.length" title="选择时段">
          <template #label>
            <div class="day-chips">
              <span v-for="s in slots" :key="s.id" class="chip" :class="{ on: clockSlot?.id === s.id }" @click="chooseClockSlot(s)">{{ s.name }}</span>
            </div>
          </template>
        </van-cell>
        <!-- 打卡邮件验证码：verify.required 时显示（发送冷却 2 分钟） -->
        <van-field v-if="needVerify" v-model="clockCode" type="digit" maxlength="6" placeholder="6 位邮箱验证码">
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
        <van-field
          v-model="clockNote"
          :label="isOverdue ? '补卡备注（必填）' : setting?.requireNote ? '打卡原因' : '原因（选填）'"
          :placeholder="isOverdue ? '请详细说明补卡原因，如：10月8日参加校运会值班，忘记打卡' : undefined"
          :required="isOverdue"
          type="textarea"
          rows="2"
          autosize
          maxlength="200"
          show-word-limit
          placeholder="如：现场值班 / 忘带手机由组长代打"
        />
      </van-cell-group>
      <div class="field-label">附件（选填，最多 {{ upLimits.maxCount }} 个，单个 ≤{{ upLimits.maxSizeMb }}MB）</div>
      <div class="uploader-wrap">
        <van-uploader
          v-model="clockFiles"
          :max-count="upLimits.maxCount"
          :max-size="upLimits.maxSizeMb * 1024 * 1024"
          accept=""
          deletable
          delete-icon="clear"
          :after-read="afterRead"
          @delete="onItemDelete"
          @click-preview="onClickPreview"
          @oversize="onOversize"
        />
      </div>
      <div style="height: 16px" />
      <van-button round block type="primary" :loading="clocking" @click="submitClock">
        确认{{ clockAction === "in" ? "上班" : "下班" }}打卡
      </van-button>
    </div>
  </van-popup>
</template>

<style src="./dialogs.css"></style>
