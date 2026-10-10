<script setup lang="ts">
/**
 * 上班打卡（移动端）
 * - 双模式：固定班次（workdays/workStart/workEnd）或时间段（按组织 TimeSlot 逐段打卡）
 * - 打卡弹窗：原因（按配置必填）+ 附件（先传后提）+ 代打卡补登日期
 * - 审核流（org.attendance.review）：标记完成（下班必选模板发分）/ 未完成（可选模板发分，可扣分），可重复审核
 * - 事件流：打卡/补登/审核全动作留痕（含附件），随时查看
 * - 考勤管理（org.attendance.manage）：模式/班次/时段/阈值配置 + 全员记录（审核过滤）
 */
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { showConfirmDialog, showToast } from "vant";
import { useOrgCtx } from "@app/stores/orgctx";
import { useSafeBack, usePopupBack } from "@app/composables/navigation";
import {
  attendanceApi,
  systemApi,
  uploadAttachment,
  deleteStagingAttachment,
  type AttendanceRecord,
  type AttendanceSetting,
  type AttendanceSlot,
  type AttendanceEvent,
} from "@/api";
import DayGroups from "@app/components/DayGroups.vue";
import ArchiveReasonDialog from "@app/components/ArchiveReasonDialog.vue";

const onBack = useSafeBack("/home");
const ctx = useOrgCtx();

const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
const STATUS_TEXT: Record<string, string> = { normal: "正常", late: "迟到", early: "早退", late_early: "迟到+早退" };
const STATUS_TAG: Record<string, string> = { normal: "success", late: "warning", early: "warning", late_early: "danger", absent: "default" };
const REVIEW_TEXT: Record<string, string> = { pending: "待审核", done: "完成", questioned: "未完成" };
const REVIEW_TAG: Record<string, string> = { pending: "warning", done: "success", questioned: "danger" };
const EVENT_TEXT: Record<string, string> = { clock_in: "上班打卡", clock_out: "下班打卡", review_done: "审核完成", review_questioned: "审核未完成", archive: "归档", restore: "恢复" };

const setting = ref<AttendanceSetting | null>(null);
const today = ref("");
const todayRecords = ref<AttendanceRecord[]>([]);
const month = ref("");
const records = ref<AttendanceRecord[]>([]);
const slots = ref<AttendanceSlot[]>([]);
const loading = ref(false);
const clocking = ref(false);
const loadError = ref(false);
/** 打卡邮件验证要求（me 下发：required=需验证码；cooldownSec=发送冷却秒） */
const meVerify = ref<{ required: boolean; cooldownSec: number } | null>(null);

/** 是否管理者（配置 + 全员记录） */
const canManage = computed(() => ctx.perm("org.attendance.manage"));
/** 是否可代打卡 */
/** 代打卡资格：上班代打卡（成员级）或考勤管理（组织级）；owner/superadmin 由 ctx.perm 直接放行 */
const canProxy = computed(() => ctx.perm("member.attendance.proxy") || ctx.perm("org.attendance.manage"));
/** 是否可审核 */
const canReview = computed(() => ctx.attendReview);
const enabled = computed(() => !!setting.value?.enabled);
const isSlotMode = computed(() => !!setting.value?.useTimeSlots);

/** 今日固定班次记录（时段模式无 "-" 记录） */
const todayFixed = computed(() => todayRecords.value.find((r) => r.slotKey === "-") ?? null);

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
/** 某时段今日记录 */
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
    meVerify.value = data.verify ?? null;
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

/* ---------- 打卡弹窗（本人 / 代打卡共用） ---------- */
const showClock = ref(false);
usePopupBack(showClock);
/** 打卡目标：null = 本人 */
const clockTarget = ref<{ id: string; name: string } | null>(null);
const clockAction = ref<"in" | "out">("in");
const clockSlot = ref<AttendanceSlot | null>(null);
const clockDate = ref("");
const clockNote = ref("");
const clockFiles = ref<{ file?: File; status?: "uploading" | "done" | "failed"; message?: string }[]>([]);
/** 已上传的暂存附件：item -> staging id（选中即传，提交时引用） */
const uploadedIds = new Map<object, string>();
const upLimits = { maxSizeMb: 5, maxCount: 5 };
/** 可补登日期下限（今天起往前 retroDays 天；仅代打卡显示） */
const clockRetroMin = computed(() => {
  const n = setting.value?.retroDays ?? 0;
  const d = new Date(today.value + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
});
/** 常规补登下限（retroDays；默认 1 = 昨天）；管理权限在日历上可越过此限（超期补卡） */
const retroLimit = computed(() => {
  const n = setting.value?.retroDays ?? 0;
  const d = new Date(today.value + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
});
/** 超期补卡：所选补登日早于常规范围（仅管理权限可选到） */
const isOverdue = computed(() => !!clockTarget.value && clockDate.value < retroLimit.value);
const clockActionText = computed(() => (clockAction.value === "in" ? "上班打卡" : "下班打卡"));
const clockTitle = computed(() => (clockTarget.value ? `为 ${clockTarget.value.name}打卡` : clockActionText.value));
const clockDateReadonly = computed(() => !clockTarget.value); // 本人打卡仅今天；代打卡可选补登日

/** 打卡目标当前记录（本人=本地今日记录；代打卡=按日期拉取 targetState） */
const targetState = ref<AttendanceRecord | null>(null);
const targetRecord = computed<AttendanceRecord | null>(() => {
  if (!clockTarget.value) return isSlotMode.value ? (clockSlot.value ? slotToday(clockSlot.value.id) : null) : todayFixed.value;
  return targetState.value;
});
/** 动作锁定：上一轮未打下班前禁选上班（闭合轮允许再次上班=新一轮，需不同备注） */
const inDisabled = computed(() => !!targetRecord.value?.clockInAt && !targetRecord.value?.clockOutAt);
const outDisabled = computed(() => !targetRecord.value?.clockInAt || !!targetRecord.value?.clockOutAt);
const bothClocked = computed(() => !!targetRecord.value?.clockInAt && !!targetRecord.value?.clockOutAt);
/** 打卡目标今日已有轮数（本人=本地今日记录；代打卡=拉取时统计） */
const targetRoundCount = ref(0);
const targetRounds = computed(() => {
  if (clockTarget.value) return targetRoundCount.value;
  const key = isSlotMode.value ? clockSlot.value?.id || "-" : "-";
  return todayRecords.value.filter((r) => r.slotKey === key).length;
});
// 禁用态变化时自动切到仍可用的动作（如打完上班后弹窗内自动切为下班）
watch([inDisabled, outDisabled], () => {
  if (clockAction.value === "in" && inDisabled.value && !outDisabled.value) clockAction.value = "out";
  else if (clockAction.value === "out" && outDisabled.value && !inDisabled.value) clockAction.value = "in";
});

/** 拉取代打卡目标的当日记录（状态条 + 动作锁定；本人无需拉取） */
async function loadTargetState() {
  if (!clockTarget.value || !ctx.orgId) {
    targetState.value = null;
    return;
  }
  try {
    const d = await attendanceApi.records(ctx.orgId, { date: clockDate.value, orgMemberIds: clockTarget.value.id });
    const key = isSlotMode.value ? clockSlot.value?.id || "-" : "-";
    const mine = d.records.filter((r) => r.orgMemberId === clockTarget.value!.id && r.slotKey === key);
    targetRoundCount.value = mine.length;
    targetState.value = mine[0] ?? null; // 最新轮在前（接口按创建时间倒序）
  } catch {
    targetState.value = null; // 拉不到时不锁定动作，提交由后端状态校验兑底
  }
}

/* ---------- 打卡邮件验证码（me.verify.required 时显示；发送冷却 2 分钟） ---------- */
const clockCode = ref("");
const codeCountdown = ref(0);
const codeSending = ref(false);
const needVerify = computed(() => !!meVerify.value?.required);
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
onUnmounted(stopCodeTimer);
async function sendClockCode() {
  if (!ctx.orgId || codeSending.value || codeCountdown.value > 0) return;
  codeSending.value = true;
  try {
    const r = await attendanceApi.sendClockCode(ctx.orgId);
    startCodeTimer(r.cooldownSec || 120);
    showToast({ type: "success", message: "验证码已发送至登录邮箱" });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "发送失败";
    // 冷却中的 429 也重置本地倒计时，避免连点
    const m = msg.match(/(\d+)\s*秒/);
    if (m) startCodeTimer(Math.min(Number(m[1]), 180));
    showToast(msg);
  } finally {
    codeSending.value = false;
  }
}

/* ---------- 日期选择（代打卡补登 / 批量 / 全员记录范围，共用 van-calendar） ---------- */
const showCal = ref(false);
usePopupBack(showCal);
const calMode = ref<"clock" | "batch" | "allRange">("clock");
const calMin = ref(new Date());
const calMax = ref(new Date());
/** 打开时默认选中：打卡弹窗=已选补登日，批量=已选日期，全员=当前范围首日 */
const calDefault = computed(() => {
  const ds = calMode.value === "clock" ? clockDate.value : calMode.value === "batch" ? batchDate.value : allRange.value[0];
  return ds ? new Date(ds + "T00:00:00") : undefined;
});
const CAL_TITLE: Record<typeof calMode.value, string> = { clock: "选择补登日期", batch: "选择打卡日期", allRange: "选择日期范围" };
function fmtLocal(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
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
/** 日期所在周（周一~周日） */
function weekRange(dateStr: string): [string, string] {
  const d = new Date(dateStr + "T00:00:00");
  const dow = (d.getDay() + 6) % 7;
  const mon = new Date(d);
  mon.setDate(d.getDate() - dow);
  const sun = new Date(mon);
  sun.setDate(mon.getDate() + 6);
  return [fmtLocal(mon), fmtLocal(sun)];
}
function onCalConfirm(d: Date | Date[]) {
  if (calMode.value === "clock") {
    clockDate.value = fmtLocal(d as Date);
    if (clockTarget.value) void loadTargetState(); // 补登日期变化 → 重拉目标当日状态
  } else if (calMode.value === "batch") batchDate.value = fmtLocal(d as Date);
  else {
    const [s, e] = d as Date[];
    allPreset.value = "custom";
    allRange.value = [fmtLocal(s), fmtLocal(e ?? s)];
    loadAllRecords();
  }
  showCal.value = false;
}

function openClock(opts: { target: { id: string; name: string } | null; action: "in" | "out"; slot?: AttendanceSlot | null; date?: string }) {
  clockTarget.value = opts.target;
  clockAction.value = opts.action;
  clockSlot.value = opts.slot ?? null;
  clockDate.value = opts.date || today.value;
  clockNote.value = "";
  clockCode.value = "";
  clockFiles.value = [];
  uploadedIds.clear();
  targetState.value = null;
  showClock.value = true;
  if (clockTarget.value) void loadTargetState();
}
/** 今日大按钮入口（固定模式） */
function clickClock(action: "in" | "out") {
  const rec = todayFixed.value;
  if (action === "in" && rec?.clockInAt) return;
  if (action === "out" && (!rec?.clockInAt || rec?.clockOutAt)) return;
  openClock({ target: null, action, date: today.value });
}
/** 时段模式：某时段某动作 */
function clickSlotClock(slot: AttendanceSlot, action: "in" | "out") {
  const rec = slotToday(slot.id);
  if (action === "in" && rec?.clockInAt) return;
  if (action === "out" && (!rec?.clockInAt || rec?.clockOutAt)) return;
  openClock({ target: null, action, slot, date: today.value });
}

/* 附件：SHA-256 秒传 + 选中即传 */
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
  const box = it as { status?: string; message?: string };
  const kb = (n: number) => (n / 1024).toFixed(n < 1024 * 1024 ? 0 : 1);
  box.status = "uploading";
  box.message = "准备上传…";
  try {
    const hash = await fileHash(f);
    const r = await uploadAttachment(ctx.orgId!, f, (loaded, total) => {
      box.message = `${kb(loaded)}KB / ${kb(total)}KB`;
    }, hash ?? undefined);
    uploadedIds.set(it, r.id);
    box.status = "done";
    box.message = "";
  } catch (e) {
    box.status = "failed";
    box.message = "重试";
    showToast(e instanceof Error ? e.message : "附件上传失败");
  }
}
async function afterRead(items: { file?: File } | { file?: File }[]) {
  const arr = Array.isArray(items) ? items : [items];
  for (const it of arr) {
    const f = it.file;
    if (!f || !ctx.orgId) continue;
    await uploadItem(it, f);
  }
}
function onClickPreview(item: { file?: File; status?: string }) {
  if (item.status === "failed" && item.file) uploadItem(item, item.file);
}
function onItemDelete(item: { file?: File }) {
  const id = uploadedIds.get(item);
  if (id) {
    uploadedIds.delete(item);
    deleteStagingAttachment(id).catch(() => {});
  }
}
function onOversize() {
  showToast(`单个附件不能超过 ${upLimits.maxSizeMb}MB`);
}

/** 提交打卡（本人/代打卡共用；附件先传后提 attachmentIds） */
async function submitClock() {
  if (!ctx.orgId || clocking.value) return;
  const note = clockNote.value.trim();
  if (setting.value?.requireNote && !note) return showToast("请填写打卡原因");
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
  const isRetro = clockDate.value !== today.value;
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
          : `打卡成功${STATUS_TEXT[r.status] ? `（${STATUS_TEXT[r.status]}）` : ""}`,
    });
    showClock.value = false;
    loadAll();
  } catch (e) {
    const msg = e instanceof Error ? e.message : "打卡失败";
    // 后端要求验证码而本地未显示时（规则变更兑底）：展开验证码行
    if (msg.includes("验证码") && !needVerify.value) meVerify.value = { required: true, cooldownSec: 120 };
    showToast(msg);
  } finally {
    clocking.value = false;
  }
}

/* ---------- 代打卡（成员选择 + 批量） ---------- */
const showProxy = ref(false);
usePopupBack(showProxy);
const proxyRecords = ref<AttendanceRecord[]>([]);
const proxyMembers = ref<{ id: string; name: string; userId: string | null }[]>([]);
const proxyQ = ref("");
const proxyMembersFiltered = computed(() => {
  const q = proxyQ.value.trim();
  return q ? proxyMembers.value.filter((m) => m.name.includes(q)) : proxyMembers.value;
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
  const useSlots = !!setting.value?.useTimeSlots;
  const white = setting.value?.slotIds ? (JSON.parse(setting.value.slotIds) as string[]) : [];
  const total = useSlots ? (white.length ? white.length : slots.value.length) : 1;
  const done = memberTodayTimes(memberId);
  return { done, todo: Math.max(0, total - done) };
}
/** 成员卡片进度文案：未打/进行中/全部完成三态 */
function memberTodayText(memberId: string): { text: string; full: boolean } {
  const { done, todo } = memberTodayProgress(memberId);
  if (!done && todo) return { text: `今日未打卡 · 还应打 ${todo} 次`, full: false };
  if (todo) return { text: `已打 ${done} 次 · 未打 ${todo} 次`, full: false };
  return { text: `已打 ${done} 次 · 全部完成`, full: true };
}
async function openProxy() {
  showProxy.value = true;
  proxyLoading.value = true;
  proxyBatchMode.value = false;
  batchSelected.value = [];
  try {
    const data = await attendanceApi.records(ctx.orgId!, { date: today.value });
    proxyRecords.value = data.records;
    proxyMembers.value = data.members;
    slots.value = data.slots ?? slots.value;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载成员失败");
  } finally {
    proxyLoading.value = false;
  }
}
/** 选定成员 → 打卡弹窗（默认动作按该成员今日状态：未打上班→上班，已上未下→下班） */
function pickMember(m: { id: string; name: string }) {
  showProxy.value = false;
  const key = isSlotMode.value ? slots.value[0]?.id || "-" : "-";
  const rec = proxyRecords.value.find((r) => r.orgMemberId === m.id && r.slotKey === key);
  const action = rec?.clockInAt && !rec?.clockOutAt ? "out" : "in";
  openClock({ target: m, action, slot: slots.value[0] ?? null, date: today.value });
}
/** 弹窗内切换时段（代打卡需重拉目标状态以刷新动作锁定） */
function chooseClockSlot(s: AttendanceSlot) {
  if (clockSlot.value?.id === s.id) return;
  clockSlot.value = s;
  if (clockTarget.value) void loadTargetState();
}

/* ---------- 批量代打卡（复刻成员管理：普通/批量双模式 + 快照已选条） ---------- */
const showBatch = ref(false);
usePopupBack(showBatch);
const batchSelected = ref<string[]>([]);
/** 勾选时的成员快照：搜索过滤后「已选」条仍能显示全部已选姓名 */
const batchSelectedMap = ref(new Map<string, { id: string; name: string }>());
const proxyBatchMode = ref(false);
const batchSelectedMembers = computed(() =>
  batchSelected.value.map((id) => batchSelectedMap.value.get(id)).filter((m): m is { id: string; name: string } => !!m)
);
const batchAction = ref<"in" | "out">("in");
const batchSlotId = ref("");
const batchDate = ref("");
const batchNote = ref("");
const batchSaving = ref(false);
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
  showProxy.value = false;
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
const batchSlot = computed(() => slots.value.find((s) => s.id === batchSlotId.value) ?? null);
const batchDateText = computed(() =>
  batchDate.value === today.value ? `今天（${dateLabel(batchDate.value)}）` : dateLabel(batchDate.value)
);
function openBatch() {
  if (!batchSelected.value.length) return showToast("先勾选要打卡的成员");
  batchAction.value = "in";
  batchSlotId.value = slots.value[0]?.id ?? "";
  batchDate.value = today.value;
  batchNote.value = "";
  clockCode.value = "";
  showProxy.value = false;
  showBatch.value = true;
}
async function submitBatch() {
  if (!ctx.orgId || batchSaving.value) return;
  const note = batchNote.value.trim();
  if (setting.value?.requireNote && !note) return showToast("请填写打卡原因");
  const parts = [`为 ${batchSelected.value.length} 名成员${batchAction.value === "in" ? "上班" : "下班"}打卡`, batchDateText.value];
  if (batchDate.value !== today.value) parts.push("补登");
  if (isSlotMode.value && batchSlot.value) parts.push(batchSlot.value.name);
  if (needVerify.value && !/^\d{6}$/.test(clockCode.value.trim())) return showToast("请输入 6 位邮件验证码");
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
      date: batchDate.value !== today.value ? batchDate.value : undefined,
      timeSlotId: isSlotMode.value ? batchSlotId.value || undefined : undefined,
      note: note || undefined,
      code: needVerify.value ? clockCode.value.trim() : undefined,
    });
    const failed = r.results.filter((x) => !x.ok);
    if (!failed.length) {
      showToast({ type: "success", message: `已为 ${r.created} 名成员打卡` });
      showBatch.value = false;
      batchSelectedMap.value = new Map();
      proxyBatchMode.value = false; // 全部成功退出批量模式
    } else {
      showToast({ type: "fail", message: `成功 ${r.created} 人，失败 ${failed.length} 人：${failed[0].error ?? ""}` });
      const keep = new Map<string, { id: string; name: string }>();
      for (const x of failed) {
        const name = proxyMembers.value.find((m) => m.id === x.memberId)?.name;
        if (name) keep.set(x.memberId, { id: x.memberId, name });
      }
      batchSelectedMap.value = keep; // 保留失败的，可改后重试
    }
    loadAll();
    // 刷新代打卡列表状态
    attendanceApi
      .records(ctx.orgId, { date: today.value })
      .then((d) => (proxyRecords.value = d.records))
      .catch(() => {});
  } catch (e) {
    const msg = e instanceof Error ? e.message : "批量打卡失败";
    if (msg.includes("验证码") && !needVerify.value) meVerify.value = { required: true, cooldownSec: 120 };
    showToast(msg);
  } finally {
    batchSaving.value = false;
  }
}

/* ---------- 审核弹窗 ---------- */
const showReview = ref(false);
usePopupBack(showReview);
const reviewRecord = ref<AttendanceRecord | null>(null);
/** 批量模式：reviewRecord 为空，勾选的待审核记录 id 列表 */
const reviewBatchIds = ref<string[] | null>(null);
const reviewBatchCount = computed(() => reviewBatchIds.value?.length ?? 0);
const reviewTargetType = ref<"done" | "questioned">("done");
/** 审核针对的打卡：in 上班 / out 下班；默认下班（发分场景） */
const reviewTarget = ref<"in" | "out">("out");
const reviewTemplateId = ref("");
const reviewPoint = ref<number>();
const reviewContent = ref("");
const reviewSaving = ref(false);
const templates = ref<{ id: string; name: string; point: number; minPoint: number | null; maxPoint: number | null }[]>([]);
const showTplPicker = ref(false);
/** 模板列：加分在前扣分在后，前缀标注方便找扣分模板 */
const tplColumns = computed(() => {
  const isDeduct = (t: { point: number; maxPoint: number | null }) => t.maxPoint != null ? t.maxPoint < 0 : t.point < 0;
  const mk = (t: { id: string; name: string; point: number; minPoint: number | null; maxPoint: number | null }) => ({
    text: `${isDeduct(t) ? "【扣分】" : "【加分】"}${t.name}（${t.point}分${t.minPoint != null || t.maxPoint != null ? "可调" : ""}）`,
    value: t.id,
  });
  return [...templates.value.filter((t) => !isDeduct(t)).map(mk), ...templates.value.filter(isDeduct).map(mk)];
});
const currentTemplate = computed(() => templates.value.find((t) => t.id === reviewTemplateId.value) ?? null);
/** 范围分模板（min/max 任一非空）允许覆盖分值；固定分模板按模板分 */
const allowOverride = computed(() => {
  const t = currentTemplate.value;
  return !!t && (t.minPoint != null || t.maxPoint != null);
});
const tplPickerIndex = computed(() => Math.max(0, tplColumns.value.findIndex((c) => c.value === reviewTemplateId.value)));
/** 发分规则：上班审核仅标记状态永不发分；其余（含未完成）选了模板就发——下班「完成」必选模板，
 *  「未完成」可选（可配扣分模板）；批量审核为整条记录（无 target），同样按是否选了模板发分 */
const reviewWillIssue = computed(() => !!reviewTemplateId.value && !(reviewTarget.value === "in" && !reviewBatchIds.value));
/** 切换审核对象/结论时自动填入对应默认模板（完成→默认下班模板；未完成→默认未完成模板） */
watch([reviewTarget, reviewTargetType], () => {
  if (reviewBatchIds.value) return;
  const want = reviewTargetType.value === "done" ? setting.value?.outTemplateId : setting.value?.outQuestionedTemplateId;
  reviewTemplateId.value = want && templates.value.some((t) => t.id === want) ? want : "";
  reviewPoint.value = undefined;
});
/** 审核针对打卡的标签（颜色区分：上班蓝 / 下班绿） */
const REVIEW_TARGET_TAG: Record<string, { type: "primary" | "success"; text: string }> = {
  in: { type: "primary", text: "上班打卡" },
  out: { type: "success", text: "下班打卡" },
};

async function ensureTemplates() {
  if (templates.value.length || !ctx.orgId) return;
  try {
    const data = await attendanceApi.records(ctx.orgId, { date: today.value });
    templates.value = data.pointTemplates ?? [];
  } catch {
    /* 无权限或失败：审核时提示 */
  }
}
async function openReview(r: AttendanceRecord) {
  if (!canReview.value) return;
  if (!r.id) return;
  reviewRecord.value = r;
  reviewBatchIds.value = null;
  reviewTargetType.value = "done";
  reviewTarget.value = "out";
  reviewContent.value = "";
  reviewPoint.value = undefined;
  showReview.value = true;
  await ensureTemplates();
  // 模板默认取配置的「默认下班积分模板」；未配置则留空由审核人选择
  const defTpl = templates.value.find((t) => t.id === setting.value?.outTemplateId);
  reviewTemplateId.value = defTpl ? defTpl.id : "";
  reviewPoint.value = undefined;
}
/** 批量审核（全员记录批量模式）：同一结论/模板应用到所有勾选的待审核记录 */
async function openReviewBatch() {
  if (!canReview.value) return;
  const ids = allSel.value.filter((id) => allSelMap.value.get(id)?.reviewStatus === "pending");
  if (!ids.length) return showToast("请先勾选待审核记录");
  reviewRecord.value = null;
  reviewBatchIds.value = ids;
  reviewTargetType.value = "done";
  reviewContent.value = "";
  reviewPoint.value = undefined;
  reviewTemplateId.value = "";
  showReview.value = true;
  await ensureTemplates();
  if (templates.value.length) {
    reviewTemplateId.value = templates.value[0].id;
    reviewPoint.value = undefined;
  }
}
function onTplConfirm({ selectedOptions }: { selectedOptions: { value: string | number }[] }) {
  reviewTemplateId.value = String(selectedOptions[0]?.value ?? "");
  reviewPoint.value = undefined;
  showTplPicker.value = false;
}
async function submitReview() {
  const batch = reviewBatchIds.value;
  const r = reviewRecord.value;
  if ((!batch && !r?.id) || !ctx.orgId || reviewSaving.value) return;
  // 下班/整条的「完成」必选模板；未完成可选（不选则不发分）；上班无需模板
  const needTpl = !!(batch || reviewTarget.value === "out") && reviewTargetType.value === "done";
  if (needTpl && !reviewTemplateId.value) return showToast(batch ? "标记完成需选择积分模板" : "下班审核标记完成需选择积分模板");
  const t = currentTemplate.value;
  const scopeText = batch ? "" : ` · ${REVIEW_TARGET_TAG[reviewTarget.value]?.text ?? ""}`;
  const pointText = reviewWillIssue.value
    ? `（${t?.name ?? ""}${reviewPoint.value != null ? ` ${reviewPoint.value}分` : ""}）`
    : "（不发分）";
  try {
    await showConfirmDialog({
      title: batch ? `确认批量审核（${batch!.length} 条）` : "确认审核",
      message: batch
        ? `将按同一结论批量审核 ${batch!.length} 条记录\n标记「${REVIEW_TEXT[reviewTargetType.value]}」${pointText}\n单条失败不影响其余`
        : `标记「${REVIEW_TEXT[reviewTargetType.value]}」${scopeText}${pointText}${reviewWillIssue.value ? "\n发放积分并写入流水" : "\n不产生积分流水"}`,
    });
  } catch {
    return;
  }
  reviewSaving.value = true;
  try {
    if (batch) {
      const data = await attendanceApi.reviewBatch({
        orgId: ctx.orgId,
        recordIds: batch,
        targetType: reviewTargetType.value,
        ...(reviewWillIssue.value && reviewTemplateId.value && { pointTemplateId: reviewTemplateId.value }),
        ...(reviewWillIssue.value && reviewPoint.value != null && { point: reviewPoint.value }),
        ...(reviewContent.value.trim() && { content: reviewContent.value.trim() }),
      });
      showToast({
        type: data.failCount ? "warning" : "success",
        message: data.failCount ? `成功 ${data.okCount} · 失败 ${data.failCount}` : `已批量审核 ${data.okCount} 条`,
      });
    } else {
      await attendanceApi.review({
        orgId: ctx.orgId,
        recordId: r!.id!,
        targetType: reviewTargetType.value,
        target: reviewTarget.value,
        ...(reviewWillIssue.value && reviewTemplateId.value && { pointTemplateId: reviewTemplateId.value }),
        ...(reviewWillIssue.value && reviewPoint.value != null && { point: reviewPoint.value }),
        ...(reviewContent.value.trim() && { content: reviewContent.value.trim() }),
      });
      showToast({ type: "success", message: "审核已提交" });
    }
    showReview.value = false;
    loadAll();
    if (showAll.value) loadAllRecords();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "审核失败");
  } finally {
    reviewSaving.value = false;
  }
}

/* ---------- 归档/恢复（单条走批量端点；归档同步归档关联积分流水，恢复原因写入流水备注） ---------- */
const archDlg = ref<{ show: boolean; active: boolean; ids: string[] }>({ show: false, active: false, ids: [] });
const archMsg = computed(() =>
  archDlg.value.active
    ? `恢复后记录回显，其关联积分流水同步恢复（备注=恢复原因）。`
    : `归档后记录从列表隐藏，其关联积分流水同步归档、余额重算。`
);
function openArchive(ids: string[], active: boolean) {
  if (!ids.length) return showToast(active ? "请先勾选已归档记录" : "请先勾选可归档的记录");
  archDlg.value = { show: true, active, ids };
}
async function confirmArchive(reason: string) {
  if (!ctx.orgId || archSaving.value) return;
  archSaving.value = true;
  try {
    const data = await attendanceApi.recordBatch({
      orgId: ctx.orgId,
      recordIds: archDlg.value.ids,
      active: archDlg.value.active,
      reason,
    });
    showToast({
      type: data.failCount ? "warning" : "success",
      message: data.failCount ? `成功 ${data.okCount} · 失败 ${data.failCount}` : archDlg.value.active ? "已恢复" : "已归档",
    });
    archDlg.value.show = false;
    loadAll();
    if (showAll.value) loadAllRecords();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  } finally {
    archSaving.value = false;
  }
}
const archSaving = ref(false);

/* ---------- 事件流弹窗 ---------- */
const showEvents = ref(false);
usePopupBack(showEvents);
const eventsRecord = ref<AttendanceRecord | null>(null);
const events = ref<AttendanceEvent[]>([]);
const eventsLoading = ref(false);
async function openEvents(r: AttendanceRecord) {
  if (!r.id) return;
  eventsRecord.value = r;
  showEvents.value = true;
  eventsLoading.value = true;
  events.value = [];
  try {
    const data = await attendanceApi.events(ctx.orgId!, r.id);
    events.value = data.events;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载事件失败");
  } finally {
    eventsLoading.value = false;
  }
}
function eventTime(v: string): string {
  const d = new Date(v);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${hm(v)}`;
}

/* ---------- 配置弹窗 ---------- */
const showCfg = ref(false);
usePopupBack(showCfg);
const cfgForm = ref({
  enabled: false,
  useTimeSlots: false,
  workdays: [1, 2, 3, 4, 5] as number[],
  workStart: "08:00",
  workEnd: "17:00",
  lateAfterMin: 10,
  earlyLeaveMin: 10,
  retroDays: 1,
  slotIds: [] as string[],
  requireNote: true,
  outTemplateId: "",
  outQuestionedTemplateId: "",
});
const cfgSaving = ref(false);
/** 配置默认模板的弹层（out = 下班完成；q = 未完成） */
const showCfgTplPicker = ref(false);
const cfgTplMode = ref<"out" | "q">("out");
const cfgTplColumns = computed(() => [
  { text: cfgTplMode.value === "out" ? "不设置（审核时手动选择）" : "不设置（不发放积分）", value: "" },
  ...tplColumns.value,
]);
function cfgTplTextOf(field: "outTemplateId" | "outQuestionedTemplateId") {
  const t = templates.value.find((x) => x.id === cfgForm.value[field]);
  return t ? `${t.name}（${t.point}分）` : "未设置";
}
function onCfgTplConfirm({ selectedOptions }: { selectedOptions: { value: string | number }[] }) {
  const v = String(selectedOptions[0]?.value ?? "");
  if (cfgTplMode.value === "out") cfgForm.value.outTemplateId = v;
  else cfgForm.value.outQuestionedTemplateId = v;
  showCfgTplPicker.value = false;
}
const DAY_CHIPS = [
  { v: 1, t: "一" }, { v: 2, t: "二" }, { v: 3, t: "三" }, { v: 4, t: "四" },
  { v: 5, t: "五" }, { v: 6, t: "六" }, { v: 0, t: "日" },
];
/** 配置用的时段（打开时若未加载，从全员记录接口补拉——管理者必有权） */
async function ensureCfgSlots() {
  if (slots.value.length || !ctx.orgId) return;
  try {
    const data = await attendanceApi.records(ctx.orgId, { date: today.value });
    slots.value = data.slots ?? [];
  } catch {
    /* 时段列表拉取失败不阻断配置 */
  }
}
async function openCfg() {
  const s = setting.value;
  cfgForm.value = {
    enabled: !!s?.enabled,
    useTimeSlots: !!s?.useTimeSlots,
    workdays: s ? (s.workdays || "1,2,3,4,5").split(",").map(Number).filter((n) => n >= 0 && n <= 6) : [1, 2, 3, 4, 5],
    workStart: s?.workStart ?? "08:00",
    workEnd: s?.workEnd ?? "17:00",
    lateAfterMin: s?.lateAfterMin ?? 10,
    earlyLeaveMin: s?.earlyLeaveMin ?? 10,
    retroDays: s?.retroDays ?? 1,
    slotIds: s?.slotIds ? (JSON.parse(s.slotIds) as string[]) : [],
    requireNote: s?.requireNote ?? true,
    outTemplateId: s?.outTemplateId ?? "",
    outQuestionedTemplateId: s?.outQuestionedTemplateId ?? "",
  };
  showCfg.value = true;
  await ensureCfgSlots();
  await ensureTemplates();
}
function toggleSlot(id: string) {
  const i = cfgForm.value.slotIds.indexOf(id);
  if (i >= 0) cfgForm.value.slotIds.splice(i, 1);
  else cfgForm.value.slotIds.push(id);
}
async function saveCfg() {
  if (cfgForm.value.enabled && !cfgForm.value.useTimeSlots && !cfgForm.value.workdays.length) return showToast("至少选择一个工作日");
  if (cfgForm.value.enabled && cfgForm.value.useTimeSlots && slots.value.length) {
    // 全选语义：不选 = 全部时段
  }
  if (!cfgForm.value.useTimeSlots && cfgForm.value.workStart >= cfgForm.value.workEnd) return showToast("下班时间需晚于上班时间");
  cfgSaving.value = true;
  try {
    const s = await attendanceApi.saveSetting({
      orgId: ctx.orgId!,
      enabled: cfgForm.value.enabled,
      useTimeSlots: cfgForm.value.useTimeSlots,
      workdays: [...cfgForm.value.workdays].sort().join(","),
      workStart: cfgForm.value.workStart,
      workEnd: cfgForm.value.workEnd,
      lateAfterMin: cfgForm.value.lateAfterMin,
      earlyLeaveMin: cfgForm.value.earlyLeaveMin,
      retroDays: cfgForm.value.retroDays,
      slotIds: cfgForm.value.slotIds,
      requireNote: cfgForm.value.requireNote,
      outTemplateId: cfgForm.value.outTemplateId || null,
      outQuestionedTemplateId: cfgForm.value.outQuestionedTemplateId || null,
    });
    setting.value = s;
    ctx.attendSetting = s;
    showToast({ type: "success", message: "配置已保存" });
    showCfg.value = false;
    loadAll();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    cfgSaving.value = false;
  }
}

/* ---------- 全员记录弹窗（时间快捷段 + 成员/审核过滤，参考积分流水页筛选；列表按天折叠） ---------- */
const showAll = ref(false);
usePopupBack(showAll);
const allRecords = ref<AttendanceRecord[]>([]);
const allLoading = ref(false);
const allGroupsActive = ref<string[]>([]);
const allMemberList = ref<{ id: string; name: string; userId: string | null }[]>([]);
const allReview = ref("all");
/** 时间：快捷段（默认今天）+ 可选自定义范围，不强制选日期 */
type AllPreset = "today" | "yesterday" | "week" | "month" | "custom";
const allPreset = ref<AllPreset>("today");
const allRange = ref<[string, string]>([today.value, today.value]);
const TIME_PRESETS: { v: Exclude<AllPreset, "custom">; t: string }[] = [
  { v: "today", t: "今天" },
  { v: "yesterday", t: "昨天" },
  { v: "week", t: "本周" },
  { v: "month", t: "本月" },
];
function presetRange(v: Exclude<AllPreset, "custom">): [string, string] {
  const n = new Date();
  if (v === "today") return [fmtLocal(n), fmtLocal(n)];
  if (v === "yesterday") {
    const y = new Date(n);
    y.setDate(y.getDate() - 1);
    return [fmtLocal(y), fmtLocal(y)];
  }
  if (v === "week") return weekRange(fmtLocal(n));
  return [fmtLocal(new Date(n.getFullYear(), n.getMonth(), 1)), fmtLocal(n)];
}
function setAllPreset(v: Exclude<AllPreset, "custom">) {
  allPreset.value = v;
  allRange.value = presetRange(v);
  loadAllRecords();
}
const allRangeLabel = computed(() =>
  allRange.value[0] === allRange.value[1] ? dateLabel(allRange.value[0]) : `${dateLabel(allRange.value[0])} ~ ${dateLabel(allRange.value[1])}`
);
/** 成员过滤（空 = 全部）；选项来自 records 接口返回的组织成员 */
const allMemberIds = ref<string[]>([]);
const showAllMemberPick = ref(false);
usePopupBack(showAllMemberPick);
const allMemberQ = ref("");
const allMembersFiltered = computed(() => {
  const q = allMemberQ.value.trim();
  return q ? allMemberList.value.filter((m) => m.name.includes(q)) : allMemberList.value;
});
const allMemberLabel = computed(() =>
  allMemberIds.value.length === 0
    ? "全部成员"
    : allMemberIds.value.length === 1
      ? allMemberList.value.find((m) => m.id === allMemberIds.value[0])?.name ?? "1 名成员"
      : `${allMemberIds.value.length} 名成员`
);
function pickAllMember(id: string | null) {
  allMemberIds.value = id ? [id] : [];
  showAllMemberPick.value = false;
  loadAllRecords();
}
const REVIEW_FILTERS = [
  { v: "all", t: "全部" },
  { v: "pending", t: "待审核" },
  { v: "done", t: "完成" },
  { v: "questioned", t: "未完成" },
  { v: "archived", t: "已归档" },
];
async function openAll() {
  showAll.value = true;
  allPreset.value = "today";
  allRange.value = [today.value, today.value];
  allBatch.value = false;
  allSel.value = [];
  allSelMap.value = new Map();
  await loadAllRecords();
  await ensureTemplates();
}
async function loadAllRecords() {
  allLoading.value = true;
  try {
    /** 已归档视图：archived=1（仅看 active=false 的记录）；常规视图 active=true + 可选审核状态过滤 */
    const archivedView = allReview.value === "archived";
    const data = await attendanceApi.records(ctx.orgId!, {
      start: allRange.value[0],
      end: allRange.value[1],
      ...(archivedView ? { archived: true } : allReview.value !== "all" ? { reviewStatus: allReview.value } : {}),
      ...(allMemberIds.value.length ? { orgMemberIds: allMemberIds.value.join(",") } : {}),
    });
    allRecords.value = data.records;
    allNotes.value = data.notes ?? {};
    if (data.members?.length) allMemberList.value = data.members;
    // 选中集随列表重置，避免残留失效 id
    allSel.value = [];
    allSelMap.value = new Map();
    // ≤3 天全展开，更长范围默认折叠
    const days = [...new Set(data.records.map((r) => r.date))];
    allGroupsActive.value = days.length > 0 && days.length <= 3 ? days : [];
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  } finally {
    allLoading.value = false;
  }
}
/** 记录映射为 DayGroups 项（业务日=打卡日） */
const allLogs = computed(() => allRecords.value.map((r) => ({ ...r, createdAt: `${r.date}T00:00:00` })));
/** 每条记录的最新打卡备注（key = recordId） */
const allNotes = ref<Record<string, { in?: string; out?: string }>>({});
/** 卡片展示的打卡备注：优先上班原因，否则下班原因 */
function noteOf(r: AttendanceRecord): string {
  const n = r.id ? allNotes.value[r.id] : undefined;
  return n?.in || n?.out || "";
}
/** 备注按长度分档自适应字号/行数，绝不超出卡片 */
function noteClass(s: string): string {
  return s.length <= 24 ? "n1" : s.length <= 60 ? "n2" : "n3";
}
/** 打卡时刻的北京（UTC+8）日期与时分 */
function cnParts(iso: string): { date: string; time: string } {
  const d = new Date(new Date(iso).getTime() + 8 * 3600e3);
  return { date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) };
}
/** 补卡判定（仅管理可见）：打卡时刻的北京日期晚于归属日 = 非当时打的卡。
 *  下班卡在次日凌晨 00:00~05:59 打的视为跨零点正常下班，不算补卡 */
function makeupAt(r: AttendanceRecord): string | null {
  const cin = r.clockInAt ? cnParts(r.clockInAt) : null;
  if (cin && cin.date > r.date) return r.clockInAt!;
  const cout = r.clockOutAt ? cnParts(r.clockOutAt) : null;
  if (cout && cout.date > r.date && cout.time >= "06:00") return r.clockOutAt!;
  return null;
}
/** 补卡自动备注：何时补打（+原因由 note 区展示） */
function makeupText(r: AttendanceRecord): string {
  const t = makeupAt(r);
  if (!t) return "";
  const p = cnParts(t);
  return `补卡于 ${Number(p.date.slice(5, 7))}月${Number(p.date.slice(8, 10))}日 ${p.time}`;
}
/** 补卡标注可见性：仅考勤管理/审核权限 */
const canSeeMakeup = computed(() => canManage.value || canReview.value);

/* ---------- 全员记录批量操作（批量审核/归档/恢复，交互对齐积分流水批量） ---------- */
const allBatch = ref(false);
const allSel = ref<string[]>([]);
/** 勾选行快照（行内标签/分类计数用） */
const allSelMap = ref<Map<string, AttendanceRecord>>(new Map());
const allSelCount = computed(() => allSel.value.length);
const allBatchAll = computed(() => allRecords.value.length > 0 && allSel.value.length === allRecords.value.length);
const allSelPending = computed(() => allSel.value.filter((id) => allSelMap.value.get(id)?.reviewStatus === "pending").length);
const allSelActiveIds = computed(() => allSel.value.filter((id) => allSelMap.value.get(id)?.active !== false));
const allSelArchivedIds = computed(() => allSel.value.filter((id) => allSelMap.value.get(id)?.active === false));
function toggleAllBatch() {
  allBatch.value = !allBatch.value;
  if (!allBatch.value) {
    allSel.value = [];
    allSelMap.value = new Map();
  }
}
function allToggleRow(r: AttendanceRecord) {
  if (!r.id) return;
  const i = allSel.value.indexOf(r.id);
  if (i >= 0) allSel.value.splice(i, 1);
  else allSel.value.push(r.id);
  allSelMap.value = new Map(allRecords.value.filter((x) => x.id && allSel.value.includes(x.id)).map((x) => [x.id!, x]));
}
function allToggleSelAll() {
  if (allBatchAll.value) {
    allSel.value = [];
    allSelMap.value = new Map();
  } else {
    allSel.value = allRecords.value.filter((r) => r.id).map((r) => r.id!);
    allSelMap.value = new Map(allRecords.value.filter((r) => r.id).map((r) => [r.id!, r]));
  }
}
function allIsSel(r: AttendanceRecord) {
  return !!r.id && allSel.value.includes(r.id);
}

/* ---------- 打卡流水（代打者看自己代打历史；管理看全员流水 + 成员分析） ---------- */
const showLog = ref(false);
usePopupBack(showLog);
type LogEvent = { id: string; action: "in" | "out"; note: string; proxy: boolean; operatorName: string; at: string; batch: boolean; recordId: string; memberId: string; memberName: string; date: string; status: string; slotName: string };
const logScope = ref<"mine" | "all">("mine");
/** 有代打资格看「我代打的」，有管理/审核看「全员流水」；双权限用 tab 切换，默认全员 */
const logTabAll = computed(() => canManage.value || canReview.value);
const logTabMine = computed(() => canProxy.value);
const logPreset = ref("month");
const logRange = ref<[string, string]>(["", ""]);
const logMemberId = ref("");
const logMemberName = ref("");
const logAction = ref<"" | "in" | "out">("");
const logEvents = ref<LogEvent[]>([]);
const logStats = ref<any>(null);
const logTotal = ref(0);
const logPage = ref(1);
const logLoading = ref(false);
const logFinished = computed(() => logEvents.value.length >= logTotal.value);
const LOG_PRESETS: { v: string; t: string }[] = [
  { v: "today", t: "今天" },
  { v: "week", t: "本周" },
  { v: "month", t: "本月" },
];
function logRangeOf(p: string): [string, string] {
  const today = today.value;
  if (p === "today") return [today, today];
  if (p === "week") return weekRange(today);
  const [y, m] = today.split("-");
  const last = new Date(Date.UTC(Number(y), Number(m), 0)).toISOString().slice(0, 10);
  return [`${y}-${m}-01`, last];
}
function setLogPreset(p: string) {
  logPreset.value = p;
  logRange.value = logRangeOf(p);
  void loadLog();
}
async function loadLog(append = false) {
  if (!ctx.orgId || logLoading.value) return;
  logLoading.value = true;
  if (!append) logPage.value = 1;
  try {
    const r = await attendanceApi.eventLog(ctx.orgId, {
      scope: logScope.value,
      start: logRange.value[0],
      end: logRange.value[1],
      orgMemberId: logMemberId.value || undefined,
      action: logAction.value || undefined,
      page: logPage.value,
      pageSize: 20,
    });
    logEvents.value = append ? [...logEvents.value, ...(r.events as LogEvent[])] : (r.events as LogEvent[]);
    logStats.value = r.stats;
    logTotal.value = r.total;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载打卡流水失败");
  } finally {
    logLoading.value = false;
  }
}
function loadMoreLog() {
  logPage.value++;
  void loadLog(true);
}
function switchLogScope(s: "mine" | "all") {
  if (logScope.value === s) return;
  logScope.value = s;
  logMemberId.value = "";
  logMemberName.value = "";
  logAction.value = "";
  void loadLog();
}
/** 点统计卡 = 只看该成员流水（再点取消） */
function pickLogMember(id: string, name: string) {
  if (logMemberId.value === id) {
    logMemberId.value = "";
    logMemberName.value = "";
  } else {
    logMemberId.value = id;
    logMemberName.value = name;
  }
  void loadLog();
}
function openLog() {
  logScope.value = logTabAll.value ? "all" : "mine";
  logMemberId.value = "";
  logMemberName.value = "";
  logAction.value = "";
  logPreset.value = "month";
  logRange.value = logRangeOf("month");
  showLog.value = true;
  void loadLog();
}

onMounted(loadAll);
watch(
  () => ctx.orgId,
  () => {
    month.value = "";
    setting.value = null;
    templates.value = [];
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
      <!-- 加载失败（网络/服务异常）：与「未启用」区分，避免 304 空响应等异常被误报成未启用 -->
      <van-empty v-if="loadError && !loading" image="network" description="加载失败，请检查网络后重试">
        <van-button round type="primary" size="small" @click="loadAll">重新加载</van-button>
      </van-empty>

      <!-- 未启用 -->
      <van-empty v-else-if="!enabled && !loading" image="search" description="本组织未启用上班打卡">
        <van-button v-if="canManage" round type="primary" size="small" @click="openCfg">去配置</van-button>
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
            <van-button round block type="primary" :loading="clocking" :disabled="!!todayFixed?.clockInAt || !isWorkday(today)" @click="clickClock('in')">
              {{ todayFixed?.clockInAt ? "已打上班卡" : "上班打卡" }}
            </van-button>
            <van-button round block plain type="success" :loading="clocking" :disabled="!todayFixed?.clockInAt || !!todayFixed?.clockOutAt || !isWorkday(today)" @click="clickClock('out')">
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
        <div v-if="canProxy" class="proxy-entry" @click="openProxy">
          <van-icon name="friends-o" class="proxy-icon" />
          <div class="proxy-text">
            <b>为其他成员打卡</b>
            <span>其他成员没手机时由你代打（可补登最近 {{ setting.retroDays }} 天）</span>
          </div>
          <van-icon name="arrow" class="proxy-arrow" />
        </div>

        <!-- 全员记录入口（管理） -->
        <div v-if="canManage || canReview" class="proxy-entry" @click="openAll">
          <van-icon name="apps-o" class="proxy-icon" style="color: #07c160" />
          <div class="proxy-text">
            <b>全员考勤</b>
            <span>{{ canReview ? "审核待处理记录，按模板发分" : "查看全员打卡与审核状态" }}</span>
          </div>
          <van-icon name="arrow" class="proxy-arrow" />
        </div>

        <!-- 打卡流水入口：代打卡者看自己代打历史；管理者看全员流水与分析 -->
        <div v-if="canProxy || canManage || canReview" class="proxy-entry" @click="openLog">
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
        <div v-if="!records.length" class="no-records">本月暂无考勤记录</div>
        <div v-for="r in records" :key="r.id ?? r.date" class="rec-row" :class="{ absent: r.absent }" @click="r.id && openEvents(r)">
          <div class="rec-main">
            <div class="rec-date">
              {{ dateLabel(r.date) }}
              <span v-if="r.slotName" class="rec-slot">{{ r.slotName }}</span>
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
              <span v-if="canReview && r.id && r.reviewStatus === 'pending'" class="rec-review" @click="openReview(r)">审核</span>
              <span v-else-if="canReview && r.id" class="rec-review dim2" @click="openReview(r)">复审</span>
            </template>
            <span v-if="r.clockInBy && r.clockInBy.id !== r.orgMemberId" class="rec-proxy">{{ r.clockInBy.name }}代</span>
          </div>
        </div>
        <div v-if="!records.length && loadError" class="no-records">加载失败，下拉重试</div>
        <div class="rec-tip">点记录可查看打卡/审核流水</div>
      </template>
    </van-pull-refresh>

    <!-- 打卡弹窗（本人/代打卡共用） -->
    <van-popup :show="showClock" position="bottom" round :style="{ height: '72vh' }" @update:show="(v: boolean) => !v && (showClock = false)">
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
            @click="openCalendar('clock')"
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
          <!-- 打卡邮件验证码：me.verify.required 时显示（发送冷却 2 分钟） -->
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

    <!-- 代打卡成员列表（点行直接打卡；右上「批量」进入多选，交互对齐成员管理） -->
    <van-popup :show="showProxy" position="bottom" round :style="{ height: '76vh' }" @update:show="(v: boolean) => !v && closeProxy()">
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
          <div v-for="m in proxyMembersFiltered" :key="m.id" class="pt-row" @click="proxyBatchMode ? toggleBatchMember(m.id) : pickMember(m)">
            <span v-if="proxyBatchMode" class="batch-check row" @click.stop="toggleBatchMember(m.id)">
              <van-icon :name="batchSelected.includes(m.id) ? 'checked' : 'circle'" :class="{ on: batchSelected.includes(m.id) }" />
            </span>
            <div class="pt-avatar">{{ m.name.slice(0, 1) }}</div>
            <div class="pt-info">
              <div class="pt-name-line">
                <span class="pt-name">{{ m.name }}</span>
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
              <span class="lock-hint">成员状态不一：未打上班的成员下班打卡会失败（逐人报错）</span>
            </template>
          </van-cell>
          <van-cell is-link title="打卡日期" :value="batchDate === today ? `今天 ${batchDateText}` : batchDateText" @click="openCalendar('batch')" />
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
        </van-cell-group>
        <div class="batch-tip" style="margin-top: 10px">批量打卡不携带附件；需附照片请用单个成员打卡</div>
        <div style="height: 16px" />
        <van-button round block type="primary" :loading="batchSaving" @click="submitBatch">确认批量打卡</van-button>
      </div>
    </van-popup>

    <!-- 日期选择（补登/批量/全员记录） -->
    <van-calendar
      :show="showCal"
      :title="CAL_TITLE[calMode]"
      :min-date="calMin"
      :max-date="calMax"
      :default-date="calDefault"
      :type="calMode === 'allRange' ? 'range' : 'single'"
      :allow-same-day="calMode === 'allRange'"
      color="#1989fa"
      @confirm="onCalConfirm"
      @update:show="(v: boolean) => !v && (showCal = false)"
    />

    <!-- 审核弹窗 -->
    <van-popup :show="showReview" position="bottom" round :style="{ height: '72vh' }" @update:show="(v: boolean) => !v && (showReview = false)">
      <div class="popup-title">{{ reviewBatchCount ? `批量考勤审核（${reviewBatchCount} 条）` : "考勤审核" }}</div>
      <div class="popup-body" v-if="reviewRecord || reviewBatchCount">
        <div class="rv-target" v-if="reviewRecord">
          <b>{{ reviewRecord.orgMember?.name ?? "成员" }}</b>
          <span>{{ dateLabel(reviewRecord.date) }}<template v-if="reviewRecord.slotName"> · {{ reviewRecord.slotName }}</template></span>
          <span>{{ hm(reviewRecord.clockInAt) }} ~ {{ hm(reviewRecord.clockOutAt) }}</span>
          <van-tag :type="(STATUS_TAG[reviewRecord.status] as 'success')" plain>{{ STATUS_TEXT[reviewRecord.status] ?? "—" }}</van-tag>
          <van-tag v-if="makeupAt(reviewRecord)" type="warning" plain>补卡</van-tag>
        </div>
        <div v-if="reviewRecord && makeupAt(reviewRecord)" class="makeup-hint">⚠ 该记录为补卡：{{ makeupText(reviewRecord) }}，请核实实际出勤后再审核</div>
        <div class="rv-target" v-else>
          <b>已选 {{ reviewBatchCount }} 条待审核记录</b>
          <span>按同一结论与模板逐条审核</span>
        </div>
        <van-cell-group inset>
          <van-cell title="审核结论">
            <template #label>
              <van-radio-group v-model="reviewTargetType" direction="horizontal">
                <van-radio name="done">完成</van-radio>
                <van-radio name="questioned">未完成</van-radio>
              </van-radio-group>
            </template>
          </van-cell>
          <van-cell v-if="!reviewBatchCount" title="针对哪次打卡">
            <template #label>
              <van-radio-group v-model="reviewTarget" direction="horizontal">
                <van-radio name="out">下班打卡</van-radio>
                <van-radio name="in">上班打卡</van-radio>
              </van-radio-group>
              <div class="rv-target-hint">下班「完成」必发分，「未完成」可选扣分模板；上班仅标记状态。积分按审核完成时的时间入账，与打卡时间无关</div>
            </template>
          </van-cell>
          <template v-if="reviewBatchCount || reviewTarget === 'out'">
            <van-cell is-link title="积分模板" :value="currentTemplate ? `${currentTemplate.name}（${currentTemplate.point}分）` : reviewTargetType === 'done' ? '请选择（必选）' : '不选则不发放'" :label="reviewTargetType === 'questioned' ? '未完成可选模板发放（可配扣分模板）' : undefined" @click="templates.length && (showTplPicker = true)" />
            <van-cell v-if="currentTemplate && allowOverride" center title="调整分值">
              <template #label>范围 {{ currentTemplate.minPoint ?? "-∞" }} ~ {{ currentTemplate.maxPoint ?? "+∞" }}；留空按模板默认 {{ currentTemplate.point }} 分</template>
              <van-stepper v-model="reviewPoint" :min="currentTemplate.minPoint ?? -999" :max="currentTemplate.maxPoint ?? 999" :default-value="currentTemplate.point ?? undefined" />
            </van-cell>
            <van-cell v-else-if="currentTemplate" center title="分值">
              <template #label>固定分模板，分值不可调整</template>
              <span>{{ currentTemplate.point }} 分</span>
            </van-cell>
          </template>
          <van-cell v-else title="积分">
            <template #label>上班打卡审核仅标记状态，不产生积分流水</template>
            <span class="rv-nopoint">不发分</span>
          </van-cell>
          <van-field v-model="reviewContent" label="审核意见" type="textarea" rows="2" autosize maxlength="200" placeholder="选填，将显示在记录与事件流" />
        </van-cell-group>
        <div style="height: 16px" />
        <van-button round block type="primary" :loading="reviewSaving" @click="submitReview">提交审核</van-button>
      </div>
    </van-popup>
    <!-- 模板选择器 -->
    <van-popup :show="showTplPicker" position="bottom" round>
      <van-picker :columns="tplColumns" :default-index="tplPickerIndex" @confirm="onTplConfirm" @cancel="showTplPicker = false" />
    </van-popup>

    <!-- 配置：默认模板选择器（完成/未完成共用） -->
    <van-popup :show="showCfgTplPicker" position="bottom" round>
      <van-picker
        :columns="cfgTplColumns"
        :default-index="Math.max(0, cfgTplColumns.findIndex((c) => c.value === (cfgTplMode === 'out' ? cfgForm.outTemplateId : cfgForm.outQuestionedTemplateId)))"
        @confirm="onCfgTplConfirm"
        @cancel="showCfgTplPicker = false"
      />
    </van-popup>

    <!-- 事件流弹窗 -->
    <van-popup :show="showEvents" position="bottom" round :style="{ height: '72vh' }" @update:show="(v: boolean) => !v && (showEvents = false)">
      <div class="popup-title">考勤流水</div>
      <div class="popup-body" v-if="eventsRecord">
        <div class="rv-target">
          <b>{{ eventsRecord.orgMember?.name ?? "成员" }}</b>
          <span>{{ dateLabel(eventsRecord.date) }}<template v-if="eventsRecord.slotName"> · {{ eventsRecord.slotName }}</template></span>
          <span>{{ hm(eventsRecord.clockInAt) }} ~ {{ hm(eventsRecord.clockOutAt) }}</span>
          <van-tag :type="(STATUS_TAG[eventsRecord.status] as 'success')" plain>{{ STATUS_TEXT[eventsRecord.status] ?? "—" }}</van-tag>
          <van-tag v-if="eventsRecord.reviewStatus" :type="(REVIEW_TAG[eventsRecord.reviewStatus] as 'success')" plain>
            {{ REVIEW_TEXT[eventsRecord.reviewStatus] }}
          </van-tag>
          <van-tag v-if="eventsRecord.reviewTarget" :type="(REVIEW_TARGET_TAG[eventsRecord.reviewTarget]?.type ?? 'warning') as 'primary'" plain>
            {{ REVIEW_TARGET_TAG[eventsRecord.reviewTarget]?.text ?? "整条记录" }}
          </van-tag>
          <van-tag v-if="canSeeMakeup && makeupAt(eventsRecord)" type="warning" plain>补卡</van-tag>
        </div>
        <div v-if="canSeeMakeup && makeupAt(eventsRecord)" class="makeup-hint">{{ makeupText(eventsRecord) }}<template v-if="noteOf(eventsRecord)"> · 原因：{{ noteOf(eventsRecord) }}</template></div>
        <div v-if="eventsLoading" class="no-records">加载中…</div>
        <div v-else-if="!events.length" class="no-records">暂无事件</div>
        <div v-else class="ev-list">
          <div v-for="ev in events" :key="ev.id" class="ev-row">
            <div class="ev-dot" :class="ev.type" />
            <div class="ev-body">
              <div class="ev-head">
                <span class="ev-type" :class="ev.type">{{ EVENT_TEXT[ev.type] ?? ev.type }}</span>
                <span v-if="ev.issuedPoint != null" class="ev-point">{{ ev.issuedPoint > 0 ? "+" : "" }}{{ ev.issuedPoint }} 分</span>
                <span class="ev-time">{{ eventTime(ev.createdAt) }}</span>
              </div>
              <div v-if="ev.content" class="ev-content">{{ ev.content }}</div>
              <div class="ev-meta">
                {{ ev.operatorName ?? "系统" }}
                <template v-if="ev.proxy"> · 代操作</template>
                <template v-if="ev.attachments.length"> · {{ ev.attachments.length }} 个附件</template>
              </div>
              <div v-if="ev.attachments.length" class="ev-files">
                <a v-for="a in ev.attachments" :key="a.id" class="ev-file" :href="attendanceApi.attachmentUrl(a.id)" target="_blank">
                  <van-icon :name="a.mimeType.startsWith('image/') ? 'photo-o' : 'description-o'" />
                  {{ a.fileName }}
                </a>
              </div>
            </div>
          </div>
        </div>
      </div>
    </van-popup>

    <!-- 配置弹层 -->
    <van-popup :show="showCfg" position="bottom" round :style="{ height: '80vh' }" @update:show="(v: boolean) => !v && (showCfg = false)">
      <div class="popup-title">考勤配置</div>
      <div class="popup-body">
        <van-cell-group inset>
          <van-cell center title="启用上班打卡">
            <template #right-icon><van-switch v-model="cfgForm.enabled" size="22" /></template>
          </van-cell>
          <van-cell center title="打卡模式">
            <template #label>
              <van-radio-group v-model="cfgForm.useTimeSlots" direction="horizontal">
                <van-radio :name="false">固定班次</van-radio>
                <van-radio :name="true">时间段打卡</van-radio>
              </van-radio-group>
            </template>
          </van-cell>
          <!-- 固定班次字段 -->
          <template v-if="!cfgForm.useTimeSlots">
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
          </template>
          <!-- 时段模式字段 -->
          <template v-else>
            <van-cell title="可打卡时段">
              <template #label>
                <div class="day-chips">
                  <span v-if="!slots.length" class="cfg-empty">组织暂无时间段，请先在「日程管理-时间段」中添加</span>
                  <span v-for="s in slots" :key="s.id" class="chip" :class="{ on: !cfgForm.slotIds.length || cfgForm.slotIds.includes(s.id) }" @click="toggleSlot(s.id)">
                    {{ s.name }}<template v-if="s.startTime"> {{ s.startTime }}~{{ s.endTime }}</template>
                  </span>
                  <span class="cfg-empty">不勾选 = 全部时段可打卡</span>
                </div>
              </template>
            </van-cell>
          </template>
          <van-cell center title="迟到阈值">
            <template #label>{{ cfgForm.useTimeSlots ? "时段开始后 N 分钟内算正常" : "上班时间后 N 分钟内算正常" }}</template>
            <van-stepper v-model="cfgForm.lateAfterMin" :min="0" :max="240" />
          </van-cell>
          <van-cell center title="早退阈值">
            <template #label>{{ cfgForm.useTimeSlots ? "时段结束前 N 分钟内算早退" : "下班时间前 N 分钟内算早退" }}</template>
            <van-stepper v-model="cfgForm.earlyLeaveMin" :min="0" :max="240" />
          </van-cell>
          <van-cell center title="补登天数">
            <template #label>允许代打卡补登的过去天数</template>
            <van-stepper v-model="cfgForm.retroDays" :min="0" :max="30" />
          </van-cell>
          <van-cell center title="打卡原因必填">
            <template #label>关闭后成员打卡可不填原因</template>
            <template #right-icon><van-switch v-model="cfgForm.requireNote" size="22" /></template>
          </van-cell>
          <van-cell is-link title="默认下班积分模板" :value="cfgTplTextOf('outTemplateId')" @click="cfgTplMode = 'out'; showCfgTplPicker = true">
            <template #label>下班打卡审核「完成」时按此模板发放积分；上班打卡审核不发分</template>
          </van-cell>
          <van-cell is-link title="默认未完成积分模板" :value="cfgTplTextOf('outQuestionedTemplateId')" @click="cfgTplMode = 'q'; showCfgTplPicker = true">
            <template #label>下班打卡审核「未完成」时按此模板发放，可配扣分模板；不设置则不发放</template>
          </van-cell>
        </van-cell-group>
        <div style="height: 16px" />
        <van-button round block type="primary" :loading="cfgSaving" @click="saveCfg">保存配置</van-button>
      </div>
    </van-popup>

    <!-- 打卡流水弹层：全员流水+成员分析（管理）/ 我代打的（代打卡者） -->
    <van-popup :show="showLog" position="bottom" round :style="{ height: '85vh' }" @update:show="(v: boolean) => !v && (showLog = false)">
      <div class="popup-title">
        打卡流水
        <span v-if="logTabAll && logTabMine" class="log-tabs">
          <span :class="{ on: logScope === 'all' }" @click="switchLogScope('all')">全员流水</span>
          <span :class="{ on: logScope === 'mine' }" @click="switchLogScope('mine')">我代打的</span>
        </span>
      </div>
      <div class="popup-body log-body">
        <!-- 范围 + 动作筛选 -->
        <div class="pt-dates">
          <span v-for="p in LOG_PRESETS" :key="p.v" class="chip" :class="{ on: logPreset === p.v }" @click="setLogPreset(p.v)">{{ p.t }}</span>
          <template v-if="logScope === 'all'">
            <span v-for="a in [{ v: '', t: '全部' }, { v: 'in', t: '上班' }, { v: 'out', t: '下班' }]" :key="a.v || 'all'" class="chip" :class="{ on: logAction === a.v }" @click="() => { logAction = a.v as '' | 'in' | 'out'; void loadLog(); }">{{ a.t }}</span>
          </template>
        </div>
        <!-- 已筛选成员提示 -->
        <div v-if="logMemberId" class="pt-dates">
          <span class="chip on">{{ logMemberName }}<van-icon name="cross" size="10" class="chip-x" @click="pickLogMember(logMemberId, '')" /></span>
        </div>
        <!-- 成员分析（全员流水） -->
        <template v-if="logScope === 'all'">
          <div v-if="logStats?.members?.length" class="log-stats">
            <div v-for="s in logStats.members" :key="s.id" class="stat-card" :class="{ on: logMemberId === s.id }" @click="pickLogMember(s.id, s.name)">
              <b>{{ s.name }}</b>
              <span>出勤 {{ s.attendDays }} 天</span>
              <span v-if="s.proxied">代打 {{ s.proxied }} 次</span>
              <i>{{ s.lastAt ? hm(s.lastAt) : "—" }}</i>
            </div>
          </div>
          <div v-else-if="!logLoading" class="no-records">该范围暂无打卡数据</div>
        </template>
        <!-- 我代打的汇总 -->
        <div v-else-if="logStats && !logLoading && logStats.total" class="log-mine-sum">共代打 {{ logStats.total }} 次 · 涉及 {{ logStats.members }} 人 · 最近 {{ hm(logStats.lastAt) }}</div>
        <!-- 流水列表 -->
        <div class="log-list">
          <div v-for="ev in logEvents" :key="ev.id" class="log-row">
            <i class="log-dot" :class="ev.action">{{ ev.action === "in" ? "上" : "下" }}</i>
            <div class="log-main">
              <div class="log-name">
                {{ ev.memberName }}
                <span v-if="ev.slotName" class="rec-slot">{{ ev.slotName }}</span>
                <van-tag v-if="ev.batch" type="primary" plain>批量</van-tag>
              </div>
              <div class="log-sub">
                {{ dateLabel(ev.date) }} · {{ hm(ev.at) }} 打卡
                <span v-if="ev.proxy && ev.operatorName" class="log-proxy"> · {{ ev.operatorName }}代打</span>
              </div>
              <div v-if="ev.note" class="log-note">原因：{{ ev.note }}</div>
            </div>
            <van-tag :type="(STATUS_TAG[ev.status] as 'success')" plain>{{ STATUS_TEXT[ev.status] ?? "—" }}</van-tag>
          </div>
          <van-empty v-if="!logLoading && !logEvents.length" :description="logScope === 'mine' ? '暂无代打卡记录' : '该范围暂无打卡流水'" />
          <div v-if="logEvents.length && !logFinished" class="log-more" @click="loadMoreLog">加载更多（{{ logEvents.length }}/{{ logTotal }}）</div>
          <div v-else-if="logEvents.length" class="log-more done">共 {{ logTotal }} 条</div>
        </div>
      </div>
    </van-popup>

    <!-- 全员记录弹层 -->
    <van-popup :show="showAll" position="bottom" round :style="{ height: '80vh' }" @update:show="(v: boolean) => !v && (showAll = false)">
      <div class="popup-title">
        全员考勤
        <span class="title-batch" :class="{ on: allBatch }" @click="toggleAllBatch">{{ allBatch ? "取消" : "批量" }}</span>
      </div>
      <div class="popup-body" :class="{ 'has-bar': allBatch }">
        <!-- 时间：快捷段默认今天，自定义可选范围（不强制选日期） -->
        <div class="pt-dates">
          <span v-for="p in TIME_PRESETS" :key="p.v" class="chip" :class="{ on: allPreset === p.v }" @click="setAllPreset(p.v)">{{ p.t }}</span>
          <span class="chip" :class="{ on: allPreset === 'custom' }" @click="openCalendar('allRange')">
            {{ allPreset === 'custom' ? allRangeLabel : '自定义' }}
            <van-icon v-if="allPreset === 'custom'" name="cross" class="chip-x" @click.stop="setAllPreset('today')" />
            <van-icon v-else name="arrow-down" style="margin-left: 4px" />
          </span>
        </div>
        <!-- 成员 + 审核状态 -->
        <div class="pt-dates">
          <span class="chip" :class="{ on: allMemberIds.length > 0 }" @click="showAllMemberPick = true">
            {{ allMemberLabel }}<van-icon name="arrow-down" style="margin-left: 4px" />
          </span>
          <span v-for="f in REVIEW_FILTERS" :key="f.v" class="chip" :class="{ on: allReview === f.v }" @click="() => { allReview = f.v; loadAllRecords(); }">{{ f.t }}</span>
        </div>
        <div v-if="allLoading" class="no-records">加载中…</div>
        <template v-else>
          <div v-if="!allRecords.length" class="no-records">{{ allRangeLabel }} 暂无记录</div>
          <DayGroups v-else v-model:active="allGroupsActive" class="all-recs" :logs="allLogs" :show-meta="false">
            <template #row="{ log }">
              <div class="rec-row" :class="{ archived: log.active === false }" @click="allBatch && log.id ? allToggleRow(log as AttendanceRecord) : openEvents(log as AttendanceRecord)">
                <span v-if="allBatch" class="batch-check" :class="{ on: allIsSel(log as AttendanceRecord) }" @click.stop="allToggleRow(log as AttendanceRecord)"><van-icon v-if="allIsSel(log as AttendanceRecord)" name="success" /></span>
                <div class="rec-main">
                  <div class="rec-date">
                    {{ (log.orgMember as any)?.name ?? "?" }}
                    <span v-if="log.slotName" class="rec-slot">{{ log.slotName }}</span>
                    <van-tag v-if="canSeeMakeup && makeupAt(log as AttendanceRecord)" type="warning" plain>补卡</van-tag>
                  </div>
                  <div class="rec-times">
                    <span class="clock-chip" :class="{ on: !!log.clockInAt }"><i>上</i>{{ hm(log.clockInAt) }}</span>
                    <span class="clock-chip" :class="{ on: !!log.clockOutAt }"><i>下</i>{{ hm(log.clockOutAt) }}</span>
                  </div>
                  <div v-if="canSeeMakeup && makeupAt(log as AttendanceRecord)" class="rec-note makeup">{{ makeupText(log as AttendanceRecord) }}<template v-if="noteOf(log as AttendanceRecord)"> · 原因：{{ noteOf(log as AttendanceRecord) }}</template></div>
                  <div v-else-if="noteOf(log as AttendanceRecord)" class="rec-note" :class="noteClass(noteOf(log as AttendanceRecord))"><i>原因：</i>{{ noteOf(log as AttendanceRecord) }}</div>
                  <div v-if="log.archiveReason" class="rec-arch-reason">归档原因：{{ log.archiveReason }}</div>
                </div>
                <div class="rec-right" @click.stop>
                  <van-tag :type="(STATUS_TAG[log.status] as 'success')" plain>{{ STATUS_TEXT[log.status] }}</van-tag>
                  <van-tag v-if="log.reviewStatus" :type="(REVIEW_TAG[log.reviewStatus] as 'success')" plain>{{ REVIEW_TEXT[log.reviewStatus] }}</van-tag>
                  <van-tag v-if="log.active === false" type="default" plain>已归档</van-tag>
                  <van-tag v-else-if="log.reviewTarget" :type="(REVIEW_TARGET_TAG[log.reviewTarget]?.type ?? 'warning') as 'primary'" plain>{{ REVIEW_TARGET_TAG[log.reviewTarget]?.text ?? "整条记录" }}</van-tag>
                  <span v-if="canReview && log.active !== false && log.reviewStatus === 'pending'" class="rec-review" @click="openReview(log as AttendanceRecord)">审核</span>
                  <span v-if="canReview && log.active !== false && log.reviewStatus && log.reviewStatus !== 'pending'" class="rec-arch" @click="openArchive([log.id as string], false)">归档</span>
                  <span v-if="canReview && log.active === false" class="rec-arch" @click="openArchive([log.id as string], true)">恢复</span>
                  <span v-if="log.clockInBy && log.clockInBy.id !== log.orgMemberId" class="rec-proxy">{{ log.clockInBy.name }}代</span>
                </div>
              </div>
            </template>
          </DayGroups>
          <div v-if="allRecords.length && !allBatch" class="rec-tip">点记录查看流水；审核后可重复审核覆盖结论</div>
        </template>
      </div>
      <!-- 批量操作栏（弹窗内底部） -->
      <div v-if="allBatch" class="batch-bar">
        <div class="batch-left" @click="allToggleSelAll">
          <span class="batch-check" :class="{ on: allBatchAll }"><van-icon v-if="allBatchAll" name="success" /></span>
          全选({{ allSelCount }})
        </div>
        <div class="batch-btns">
          <van-button v-if="allReview !== 'archived'" size="small" type="primary" round :disabled="!allSelPending" @click="openReviewBatch">审核({{ allSelPending }})</van-button>
          <van-button v-if="allReview !== 'archived'" size="small" type="danger" round :disabled="!allSelActiveIds.length" @click="openArchive(allSelActiveIds, false)">归档({{ allSelActiveIds.length }})</van-button>
          <van-button size="small" type="success" round :disabled="!allSelArchivedIds.length" @click="openArchive(allSelArchivedIds, true)">恢复({{ allSelArchivedIds.length }})</van-button>
        </div>
      </div>
    </van-popup>

    <!-- 全员考勤：筛选成员 -->
    <van-popup :show="showAllMemberPick" position="bottom" round :style="{ height: '60vh' }" @update:show="(v: boolean) => !v && (showAllMemberPick = false)">
      <div class="popup-title">筛选成员</div>
      <div class="popup-body">
        <van-search v-model="allMemberQ" placeholder="搜索成员姓名" />
        <div class="pt-list">
          <div class="pt-row" @click="pickAllMember(null)">
            <div class="pt-avatar all"><van-icon name="friends-o" /></div>
            <div class="pt-info">
              <div class="pt-name-line"><span class="pt-name">全部成员</span></div>
            </div>
            <van-icon v-if="!allMemberIds.length" name="success" class="pt-check" />
          </div>
          <div v-for="m in allMembersFiltered" :key="m.id" class="pt-row" @click="pickAllMember(m.id)">
            <div class="pt-avatar">{{ m.name.slice(0, 1) }}</div>
            <div class="pt-info">
              <div class="pt-name-line">
                <span class="pt-name">{{ m.name }}</span>
                <van-tag v-if="!m.userId" plain type="warning">未绑定账号</van-tag>
              </div>
            </div>
            <van-icon v-if="allMemberIds[0] === m.id" name="success" class="pt-check" />
          </div>
          <van-empty v-if="!allMembersFiltered.length" description="无匹配成员" />
        </div>
      </div>
    </van-popup>

    <!-- 考勤归档/恢复原因（必填；恢复原因同时写入关联积分流水备注） -->
    <ArchiveReasonDialog
      v-model:show="archDlg.show"
      :title="archDlg.active ? '恢复考勤记录' : '归档考勤记录'"
      :message="archMsg"
      :confirm-text="archDlg.active ? '确认恢复' : '确认归档'"
      :confirm-type="archDlg.active ? 'primary' : 'danger'"
      :placeholder="archDlg.active ? '请填写恢复原因（必填，将记入该记录关联积分流水的备注）' : '请填写归档原因（必填，将记入归档记录）'"
      @confirm="confirmArchive"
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
/* 打卡流水弹层 */
.log-tabs { display: inline-flex; margin-left: auto; background: #f2f3f5; border-radius: 8px; padding: 2px; }
.log-tabs span { font-size: 12px; padding: 3px 10px; border-radius: 6px; color: #646566; }
.log-tabs span.on { background: #1989fa; color: #fff; }
.log-body { display: flex; flex-direction: column; overflow: hidden; }
.log-stats { display: flex; gap: 8px; overflow-x: auto; padding: 10px 0 2px; }
.stat-card { flex: 0 0 auto; min-width: 96px; padding: 8px 10px; border-radius: 10px; background: #f7f8fa; display: flex; flex-direction: column; gap: 2px; cursor: pointer; }
.stat-card.on { background: #eef4ff; outline: 1px solid #1989fa; }
.stat-card b { font-size: 13px; }
.stat-card span { font-size: 11px; color: #646566; }
.stat-card i { font-style: normal; font-size: 10px; color: #969799; }
.log-mine-sum { margin: 10px 0 0; padding: 8px 12px; border-radius: 8px; background: #f7f8fa; color: #646566; font-size: 12px; }
.log-list { margin-top: 10px; overflow-y: auto; flex: 1; }
.log-row { display: flex; align-items: flex-start; gap: 10px; padding: 10px 2px; border-bottom: 1px solid #f2f3f5; }
.log-dot { flex: 0 0 auto; width: 22px; height: 22px; border-radius: 6px; font-style: normal; font-size: 12px; display: flex; align-items: center; justify-content: center; margin-top: 2px; }
.log-dot.in { color: #1989fa; background: #eef4ff; }
.log-dot.out { color: #07c160; background: #e8f8f0; }
.log-main { flex: 1; min-width: 0; }
.log-name { display: flex; align-items: center; gap: 6px; font-size: 14px; font-weight: 600; }
.log-sub { font-size: 11.5px; color: #969799; margin-top: 2px; }
.log-proxy { color: #ff976a; }
.log-note { margin-top: 3px; font-size: 11px; color: #646566; background: #f7f8fa; border-radius: 6px; padding: 3px 8px; display: inline-block; }
.log-more { text-align: center; font-size: 12px; color: #1989fa; padding: 10px 0; cursor: pointer; }
.log-more.done { color: #969799; }
.rec-times { font-variant-numeric: tabular-nums; font-size: 14px; display: flex; gap: 6px; margin-top: 2px; }
.rec-times .dim { opacity: 0.4; }
.rec-sep { opacity: 0.4; }
/* 全员卡片：上/下班打卡状态 chip（未打灰色、已打有色） */
.clock-chip { display: inline-flex; align-items: center; gap: 4px; padding: 0 8px; height: 20px; border-radius: 999px; background: #f2f3f5; color: #c8c9cc; font-size: 12px; font-variant-numeric: tabular-nums; }
.clock-chip i { font-style: normal; font-size: 10px; transform: scale(0.9); opacity: 0.85; }
.clock-chip.on { color: #1989fa; background: #e8f1ff; }
.clock-chip.on + .clock-chip.on { color: #0a8f4d; background: #e5f6ec; }
/* 打卡备注：按长度分档自适应字号/行数，clamp 截断不超出卡片 */
.rec-note { color: #4b4d52; margin-top: 3px; line-height: 1.4; word-break: break-all; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; background: #f7f8fa; border-radius: 6px; padding: 3px 8px; }
.rec-note i { font-style: normal; color: #969799; }
.rec-note.makeup { color: #b45309; background: #fdf3e7; }
.makeup-hint { margin: 8px 16px 0; padding: 6px 10px; border-radius: 6px; background: #fdf3e7; color: #b45309; font-size: 12px; line-height: 1.4; }
.rec-note.n1 { font-size: 12px; -webkit-line-clamp: 1; }
.rec-note.n2 { font-size: 11.5px; -webkit-line-clamp: 2; }
.rec-note.n3 { font-size: 11px; color: #969799; -webkit-line-clamp: 3; }
.rec-right { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; justify-content: flex-end; }
.rec-proxy { font-size: 11px; color: #1989fa; }
.rec-review { font-size: 12px; color: #ee0a24; font-weight: 600; padding: 2px 6px; }
.rec-review.dim2 { color: #969799; font-weight: 400; }
.rec-tip { text-align: center; color: #c8c9cc; font-size: 11px; padding: 12px 0 4px; }
.popup-title { padding: 16px; font-size: 16px; font-weight: 600; text-align: center; }
.popup-body { padding: 0 0 24px; height: calc(100% - 56px); overflow-y: auto; }
.field-label { padding: 12px 16px 8px; font-size: 13px; color: #646566; }
.uploader-wrap { padding: 0 16px; }
.pt-dates { display: flex; gap: 8px; padding: 4px 16px 10px; flex-wrap: wrap; align-items: center; }
.chip { padding: 5px 12px; border-radius: 999px; background: #f2f3f5; color: #646566; font-size: 12px; cursor: pointer; }
.chip.on { background: #1989fa; color: #fff; }
.pt-list { padding: 4px 12px 8px; }
.proxy-title { position: relative; display: flex; align-items: center; justify-content: center; }
.proxy-batch-toggle { position: absolute; right: 16px; top: 50%; transform: translateY(-50%); font-size: 14px; color: #1989fa; cursor: pointer; }
.psel-strip { display: flex; align-items: center; gap: 8px; padding: 4px 16px 0; }
.psel-label { flex-shrink: 0; font-size: 12px; color: #969799; }
.psel-chips { display: flex; gap: 8px; overflow-x: auto; -webkit-overflow-scrolling: touch; scrollbar-width: none; }
.psel-chip { flex-shrink: 0; display: inline-flex; align-items: center; gap: 4px; padding: 4px 10px; border-radius: 14px; background: #e8f3ff; color: #1989fa; font-size: 12px; cursor: pointer; }
.pbatch-bar { position: absolute; left: 12px; right: 12px; bottom: calc(10px + var(--safe-bottom, 0px)); display: flex; align-items: center; gap: 8px; background: rgba(255, 255, 255, 0.94); backdrop-filter: blur(6px); border-radius: 24px; padding: 8px 14px; box-shadow: 0 2px 12px rgba(0, 0, 0, 0.12); z-index: 10; }
.pbatch-left { display: flex; align-items: center; gap: 6px; font-size: 13px; color: #323233; flex: 1; cursor: pointer; }
.pbatch-left .van-icon { font-size: 20px; color: #c8c9cc; }
.pbatch-left .van-icon.on { color: #1989fa; }
.pt-list.has-bar { padding-bottom: calc(72px + env(safe-area-inset-bottom, 0px)); }
.batch-check { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; color: #323233; cursor: pointer; }
.batch-check .van-icon { font-size: 18px; color: #c8c9cc; }
.batch-check .van-icon.on { color: #1989fa; }
.batch-check.row { flex: none; }
.batch-tip { padding: 6px 14px 0; font-size: 12px; color: #969799; }
.pt-row { display: flex; align-items: center; gap: 10px; padding: 12px; background: #fff; border-radius: 10px; margin-bottom: 8px; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.04); cursor: pointer; }
.pt-row:active { background: #f2f3f5; }
.pt-avatar { width: 38px; height: 38px; border-radius: 50%; background: #1989fa; color: #fff; font-size: 16px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.pt-avatar.all { background: #e8f3ff; color: #1989fa; }
.pt-check { color: #1989fa; font-size: 18px; flex-shrink: 0; }
.chip-x { margin-left: 4px; vertical-align: -1px; }
/* 全员记录：DayGroups 内容区去内边距，记录行通栏 */
.all-recs :deep(.van-collapse-item__content) { padding: 0; }

/* ---- 全员记录批量操作（对齐积分流水批量样式） ---- */
.title-batch { float: right; font-size: 13px; font-weight: 500; color: #1989fa; padding: 2px 10px; border-radius: 999px; background: #e8f3ff; }
.title-batch.on { color: #969799; background: #f2f3f5; }
.popup-body.has-bar { padding-bottom: calc(96px + env(safe-area-inset-bottom, 0px)); }
.batch-check { width: 18px; height: 18px; border-radius: 50%; border: 1.5px solid #c8c9cc; display: inline-flex; align-items: center; justify-content: center; color: #fff; font-size: 12px; flex-shrink: 0; background: #fff; }
.batch-check.on { background: #1989fa; border-color: #1989fa; }
.batch-bar { position: absolute; left: 0; right: 0; bottom: 0; display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 14px calc(10px + env(safe-area-inset-bottom)); background: rgba(255, 255, 255, 0.92); backdrop-filter: blur(10px); box-shadow: 0 -4px 16px rgba(0, 0, 0, 0.06); }
.batch-left { display: flex; align-items: center; gap: 6px; font-size: 13px; color: #323233; }
.batch-btns { display: flex; gap: 8px; }
.batch-btns .van-button { padding: 0 14px; height: 32px; }
.rec-row.archived { opacity: 0.62; }
.rec-arch-reason { font-size: 11px; color: #969799; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 60vw; }
/* 审核弹窗：不发分提示 + 打卡针对说明 */
.rv-nopoint { font-size: 12px; color: #969799; }
.rv-target-hint { margin-top: 6px; font-size: 11px; color: #969799; }
.rec-arch { font-size: 12px; color: #ee0a24; }

/* 事件流：归档/恢复留痕颜色 */
.ev-dot.archive, .ev-dot.restore { background: #969799; }
.ev-type.archive, .ev-type.restore { color: #969799; }
.pt-info { flex: 1; min-width: 0; }
.pt-name-line { display: flex; align-items: center; gap: 6px; }
.pt-name { font-size: 15px; font-weight: 500; color: #323233; }
.pt-sub { font-size: 11px; color: #969799; margin-top: 2px; }
.pt-sub.full { color: #0a8f4d; }
.pt-state { display: flex; gap: 4px; }
.pt-state i { font-style: normal; width: 22px; height: 22px; line-height: 22px; border-radius: 50%; background: #f2f3f5; color: #c8c9cc; font-size: 12px; text-align: center; }
.pt-state i.on { background: #07c160; color: #fff; }
.pt-arrow { color: #c8c9cc; }
.time-input { border: none; text-align: right; font-size: 14px; color: #323233; background: transparent; }
.day-chips { display: flex; gap: 8px; flex-wrap: wrap; padding-top: 6px; }
.cfg-empty { font-size: 11px; color: #c8c9cc; width: 100%; }
/* 审核 */
.rv-target { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 0 20px 12px; font-size: 14px; }
.rv-target span { color: #969799; font-size: 12px; }
/* 事件流 */
.ev-list { padding: 4px 16px; }
.ev-row { display: flex; gap: 12px; padding: 10px 0; }
.ev-dot { width: 10px; height: 10px; border-radius: 50%; background: #1989fa; margin-top: 5px; flex-shrink: 0; }
.ev-dot.review_done { background: #07c160; }
.ev-dot.review_questioned { background: #ee0a24; }
.ev-dot.clock_out { background: #ff976a; }
.ev-body { flex: 1; min-width: 0; border-bottom: 1px solid #f7f8fa; padding-bottom: 10px; }
.ev-head { display: flex; align-items: center; gap: 8px; }
.ev-type { font-size: 13px; font-weight: 600; color: #1989fa; }
.ev-type.review_done { color: #07c160; }
.ev-type.review_questioned { color: #ee0a24; }
.ev-type.clock_out { color: #ff976a; }
.ev-point { font-size: 12px; color: #07c160; font-weight: 600; }
.ev-time { margin-left: auto; font-size: 11px; color: #c8c9cc; font-variant-numeric: tabular-nums; }
.ev-content { font-size: 13px; color: #323233; margin-top: 4px; white-space: pre-wrap; word-break: break-word; }
.ev-meta { font-size: 11px; color: #969799; margin-top: 4px; }
.ev-files { display: flex; flex-direction: column; gap: 4px; margin-top: 6px; }
.ev-file { font-size: 12px; color: #1989fa; display: flex; align-items: center; gap: 4px; text-decoration: none; }

/* 打卡弹窗：状态条 / 动作锁定提示 / 验证码 */
.clock-state { font-size: 13px; color: #323233; }
.clock-state.dim { color: #c8c9cc; }
.clock-state.sep { margin: 0 6px; color: #c8c9cc; }
.lock-hint { font-size: 11px; color: #ee9c01; }
.round-hint { font-size: 11px; color: #b45309; }
.code-hint { font-size: 10px; color: #969799; }
</style>
