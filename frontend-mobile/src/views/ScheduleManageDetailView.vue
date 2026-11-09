<script setup lang="ts">
/**
 * 日程管理详情（管理端独立页面，取代原列表页叠层弹窗）：
 * - 状态卡 + 时段发放状态 + 事件时间线
 * - 申请记录：按事件推导状态（对齐成员端），受理中的申请可直接内联审核（通过/驳回/关闭）
 * - 代提交（代打卡）：组长等日程管理员代替目标成员提交完成/失败申请（后端放宽 submit 权限，事件留痕）
 * - 结评：日程级直接定状态（通过/失败/驳回）+ 归档/恢复
 */
import { computed, onMounted, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { showConfirmDialog, showImagePreview, showToast } from "vant";
import { useSafeBack, usePopupBack } from "@app/composables/navigation";

const onBack = useSafeBack("/schedule-manage");
import {
  orgApi,
  uploadAttachment,
  deleteStagingAttachment,
  type Schedule,
  type ScheduleEvent,
  type ScheduleChangeRequest,
  type ScheduleAttachment,
  type ScheduleSlotInfo,
} from "@/api";
import { scheduleEventChanges, scheduleEventInitial } from "@/utils/scheduleEventDiff";
import { fmtDateTime } from "@app/utils/datetime";
import { useOrgCtx } from "@app/stores/orgctx";
import MemberMultiPicker from "@app/components/MemberMultiPicker.vue";
import PointField from "@app/components/PointField.vue";

const route = useRoute();
const router = useRouter();
const ctx = useOrgCtx();
const scheduleAttachmentUrl = (id: string, download = false) => orgApi.scheduleAttachmentUrl(id, download);

const detail = ref<(Schedule & { events: ScheduleEvent[]; changeRequests: ScheduleChangeRequest[] }) | null>(null);
const loading = ref(true);
const error = ref("");
const saving = ref(false);

async function load() {
  loading.value = true;
  error.value = "";
  try {
    detail.value = await orgApi.schedule.detail(route.params.id as string);
  } catch (e) {
    error.value = e instanceof Error ? e.message : "加载失败";
  } finally {
    loading.value = false;
  }
}
onMounted(load);

/* ---------- 权限与状态 ---------- */
const canReview = computed(() => ctx.perm("org.schedule.manage") || ctx.perm("org.schedule.review"));
const isActive = computed(() => !!detail.value?.active);
const isPending = computed(() => detail.value?.status === "pending");
const STATUS_TEXT: Record<string, string> = { pending: "待完成", done: "已完成", failed: "未完成", error: "异常" };
const EV_STATUS_TEXT: Record<string, string> = { done: "已完成", failed: "未完成", error: "异常", pending: "进行中" };

/* ---------- 时段 ---------- */
const slots = computed<ScheduleSlotInfo[]>(() => detail.value?.slots ?? []);
const slotIssuedText = (s: ScheduleSlotInfo) => {
  const parts: string[] = [];
  if (s.rewardIssuedAt) parts.push("奖励已发");
  if (s.punishIssuedAt) parts.push("负奖励已发");
  return parts.join("、");
};

/* ---------- 申请展示（按事件推导，对齐成员端） ---------- */
/** 所有 open 申请的事件（每时段一条独立申请，可能有多个时段同时审核中） */
const openEvents = computed(() =>
  (detail.value?.changeRequests ?? []).filter((r) => r.status === "open").flatMap((r) => r.events ?? [])
);
const openAwaiting = computed(() => openEvents.value.some((e) => e.getActive == null));
/** 受理中的申请列表（恰好一条时，弹层可提供整单「驳回申请」快捷操作） */
const openRequests = computed(() => (detail.value?.changeRequests ?? []).filter((r) => r.status === "open"));
const pendingEventOf = (cr: ScheduleChangeRequest) => cr.events?.find((e) => e.getActive == null) ?? null;
const crLastSubmit = (cr: ScheduleChangeRequest) => cr.events?.find((e) => e.getActive == null) ?? cr.events?.[cr.events.length - 1] ?? null;
const crTypeText = (cr: ScheduleChangeRequest) => (cr.events?.find((e) => e.putActive)?.putActive === "failed" ? "失败申请" : "完成申请");
const crState = (cr: ScheduleChangeRequest): { text: string; type: "warning" | "danger" | "success" | "default" } => {
  const evs = cr.events ?? [];
  const last = evs.length ? evs[evs.length - 1] : null;
  if (!last || last.getActive == null) return { text: "审核中", type: "warning" };
  if (last.getActive === "failed") return { text: "已驳回", type: "danger" };
  if (last.getActive === "close") return { text: "已关闭", type: "default" };
  return { text: "已通过", type: "success" };
};
const crSlotName = (cr: ScheduleChangeRequest) => cr.events?.find((e) => e.scheduleSlot?.timeSlot?.name)?.scheduleSlot?.timeSlot?.name ?? "";
const crPoint = (cr: ScheduleChangeRequest) => crLastSubmit(cr)?.point ?? null;
/** 代提交标记：提交人 ≠ 日程归属成员 */
const isProxy = (ev: { submitterName?: string | null }) =>
  !!ev.submitterName && !!detail.value?.orgMember?.name && ev.submitterName !== detail.value.orgMember.name;
const attsOf = (cr: ScheduleChangeRequest) => {
  const map = new Map<string, ScheduleAttachment>();
  for (const ev of cr.events ?? []) for (const a of ev.attachments ?? []) if (!map.has(a.id)) map.set(a.id, a);
  return [...map.values()];
};
function previewAtt(att: ScheduleAttachment) {
  const url = scheduleAttachmentUrl(att.id);
  if (att.mimeType.startsWith("image/")) showImagePreview([url]);
  else window.open(url, "_blank");
}
function downloadAtt(att: ScheduleAttachment) {
  window.open(scheduleAttachmentUrl(att.id, true), "_blank");
}

/* ---------- 事件时间线 ---------- */
const EVT_TEXT: Record<string, string> = { create: "创建", edit: "编辑", status: "状态变更", task: "定时触发" };
const eventsDesc = computed(() => [...(detail.value?.events ?? [])].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()));
function prevEventOf(idx: number): ScheduleEvent | undefined {
  for (let i = idx - 1; i >= 0; i--) if (["create", "edit", "task"].includes(eventsDesc.value[i].type)) return eventsDesc.value[i];
  return undefined;
}
const operatorLabel = (ev: ScheduleEvent) => `${ev.operatorName ?? "系统"}${ev.operatorUserId ? " #" + ev.operatorUserId.slice(-4) : ""}`;
const expandedEvents = ref(new Set<string>());
function toggleEv(id: string) {
  const next = new Set(expandedEvents.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedEvents.value = next;
}

/* ---------- 申请审核（per-request） ---------- */
const showCrReview = ref(false);
usePopupBack(showCrReview);
const reviewCr = ref<ScheduleChangeRequest | null>(null);
const crForm = reactive({ result: "done" as "done" | "failed" | "close", point: undefined as number | undefined, content: "" });
/** 业务发生日期（选填；空 = 提交日） */
const crLogDate = ref("");
const reviewLogDate = ref("");
const showCrCal = ref(false);
const showReviewCal = ref(false);
const manageCalMin = new Date(new Date().getFullYear() - 5, 0, 1);
const manageCalMax = new Date(new Date().getFullYear() + 1, 11, 31);
function onManageDateConfirm(target: "cr" | "review", d: Date | Date[]) {
  const x = d as Date;
  const v = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  if (target === "cr") { crLogDate.value = v; showCrCal.value = false; }
  else { reviewLogDate.value = v; showReviewCal.value = false; }
}
function openCrReview(cr: ScheduleChangeRequest) {
  reviewCr.value = cr;
  Object.assign(crForm, { result: "done", point: undefined, content: "" });
  crLogDate.value = "";
  showCrReview.value = true;
}
async function doCrReview() {
  const cr = reviewCr.value;
  if (!cr) return;
  if (crForm.result === "failed" && !crForm.content.trim()) return showToast("驳回需填写原因，方便成员补充材料");
  if (crForm.result === "done" && crForm.point != null) {
    const p = crForm.point;
    if (!Number.isFinite(p) || p === 0) return showToast("发放分值需为非 0 数字，或留空按模板默认分");
  }
  saving.value = true;
  try {
    await orgApi.scheduleRequest.review(cr.id, {
      result: crForm.result,
      ...(crForm.result === "done" && crForm.point != null && { point: crForm.point }),
      ...(crForm.result === "done" && crLogDate.value && { logDate: crLogDate.value }),
      ...(crForm.content.trim() && { content: crForm.content.trim() }),
    });
    navigator.vibrate?.(20);
    showToast({ type: "success", message: crForm.result === "done" ? "已通过并发放" : crForm.result === "failed" ? "已驳回，成员可重新提交" : "已关闭申请" });
    showCrReview.value = false;
    await load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "审核失败");
  } finally {
    saving.value = false;
  }
}

/* ---------- 日程级结评 ---------- */
const showReview = ref(false);
usePopupBack(showReview);
const reviewForm = reactive({
  targetType: "done" as "done" | "failed" | "reject",
  point: undefined as number | undefined,
  content: "",
  slotIds: [] as string[],
});
function openReview() {
  if (!detail.value || !isPending.value) return;
  Object.assign(reviewForm, { targetType: "done", point: undefined, content: "", slotIds: slots.value.map((s) => s.id) });
  reviewLogDate.value = "";
  showReview.value = true;
}
const reviewAllPicked = computed(() => slots.value.length > 0 && reviewForm.slotIds.length === slots.value.length);
function toggleReviewSlot(id: string) {
  reviewForm.slotIds = reviewForm.slotIds.includes(id) ? reviewForm.slotIds.filter((x) => x !== id) : [...reviewForm.slotIds, id];
  navigator.vibrate?.(8);
}
function toggleReviewSlotsAll() {
  reviewForm.slotIds = reviewAllPicked.value ? [] : slots.value.map((s) => s.id);
}
async function doReview() {
  const s = detail.value;
  if (!s) return;
  // 直接完成/标记失败必填原因（驳回走申请流程，保持可空默认「驳回」）
  if (reviewForm.targetType !== "reject" && !reviewForm.content.trim()) return showToast("请填写结评原因");
  if (reviewForm.targetType !== "reject" && reviewForm.point != null) {
    const p = reviewForm.point;
    if (!Number.isFinite(p) || p === 0) return showToast("调整分值需为非 0 数字，或留空按模板默认分");
  }
  // 多时段日程一律按时段结评：每个所选时段各记一条状态记录并独立发分（已发放的自动跳过），
  // 全部时段处理完毕后日程自动完成；整条结评不会标记时段发放，会残留“时段未发放”状态
  const slotMode = reviewForm.targetType !== "reject" && slots.value.length > 1;
  if (slotMode && !reviewForm.slotIds.length) return showToast("请至少勾选一个结评时段");
  saving.value = true;
  try {
    if (reviewForm.targetType === "reject") {
      // 驳回对象：受理中的申请（仅一条时直接驳；多条时不提供该快捷入口，逐条用卡片「审核此申请」）
      const target = openRequests.value[0];
      if (!target || openRequests.value.length > 1) {
        saving.value = false;
        return showToast(openRequests.value.length > 1 ? "多个时段均有受理中申请，请在下方申请记录中逐条驳回" : "该日程没有受理中的申请，无法驳回");
      }
      await orgApi.scheduleRequest.review(target.id, { result: "failed", content: reviewForm.content.trim() || "驳回" });
      showToast({ type: "success", message: "已驳回，申请保持受理中，成员可补充后重新提交" });
    } else {
      const r = await orgApi.schedule.review(s.id, {
        targetType: reviewForm.targetType,
        ...(reviewForm.point != null && { point: reviewForm.point }),
        content: reviewForm.content.trim(),
        ...(reviewLogDate.value && { logDate: reviewLogDate.value }),
        ...(slotMode && { timeSlotIds: reviewForm.slotIds }),
      });
      const skippedN = r.skippedSlotNames?.length ?? 0;
      const parts: string[] = [];
      if (slotMode) parts.push(`已结评 ${Math.max(reviewForm.slotIds.length - skippedN, 0)} 个时段`);
      if (skippedN) parts.push(`跳过已发放 ${skippedN} 个`);
      if (r.autoCompleted) parts.push("全部时段已处理，日程自动完成");
      showToast({ type: "success", message: parts.length ? parts.join("，") : "已结评" });
    }
    navigator.vibrate?.(20);
    showReview.value = false;
    await load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "结评失败");
  } finally {
    saving.value = false;
  }
}

/* ---------- 代提交（代打卡） ---------- */
const showProxy = ref(false);
usePopupBack(showProxy);
const submitting = ref(false);
const proxyForm = ref({
  targetType: "done" as "done" | "failed",
  scheduleSlotId: "",
  title: "",
  content: "",
  point: undefined as number | undefined,
});
const fileList = ref<{ file?: File; content?: string; status?: string; message?: string }[]>([]);
const needSlot = computed(() => slots.value.length > 1);
const activeTpl = computed(() => (proxyForm.value.targetType === "done" ? detail.value?.pointTemplate : detail.value?.failPointTemplate) ?? null);
/** 固定分模板（min/max 均未配置）→ 后端仅接受模板分值或留空，不提供自定义输入 */
const fixedTpl = computed(() => !!activeTpl.value && activeTpl.value.minPoint == null && activeTpl.value.maxPoint == null);
const allowCustomPoint = computed(() => !!activeTpl.value && !fixedTpl.value);
/** 提交弹层时段不可选状态：已发放 / 审核中 */
function slotBlocked(s: ScheduleSlotInfo): string | null {
  if (s.rewardIssuedAt) return "已发奖励";
  if (s.punishIssuedAt) return "已发负奖励";
  const ev = openEvents.value.find((e) => e.getActive == null && e.scheduleSlotId === s.id);
  if (ev) return "审核中";
  return null;
}

function openProxy() {
  proxyForm.value = { targetType: "done", scheduleSlotId: "", title: "", content: "", point: undefined };
  fileList.value = [];
  uploadedIds.clear();
  showProxy.value = true;
}
function switchType(t: "done" | "failed") {
  proxyForm.value.targetType = t;
  proxyForm.value.point = undefined;
}
function pickSlot(id: string) {
  proxyForm.value.scheduleSlotId = proxyForm.value.scheduleSlotId === id ? "" : id;
}

const upLimits = reactive({ maxSizeMb: 5, maxCount: 5 });
const uploadedIds = new Map<object, string>();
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
    box.message = e instanceof Error ? "重试" : "上传失败";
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
function removeFile(index: number) {
  const item = fileList.value[index];
  if (!item) return;
  const id = uploadedIds.get(item);
  if (id) {
    uploadedIds.delete(item);
    deleteStagingAttachment(id).catch(() => {});
  }
  fileList.value.splice(index, 1);
}
function onItemDelete(item: { file?: File }) {
  const id = uploadedIds.get(item);
  if (id) {
    uploadedIds.delete(item);
    deleteStagingAttachment(id).catch(() => {});
  }
}

async function doProxySubmit() {
  const s = detail.value;
  if (!s) return;
  if (needSlot.value && !proxyForm.value.scheduleSlotId) return showToast("该日程包含多个时段，请选择本次申请对应的时段");
  if (fileList.value.some((f) => f.status === "uploading")) return showToast("附件上传中，请稍候");
  if (fileList.value.some((f) => f.status === "failed")) return showToast("有附件上传失败，请删除后重试");
  if (proxyForm.value.point != null) {
    if (!Number.isFinite(proxyForm.value.point) || proxyForm.value.point === 0)
      return showToast("期望分值需为非 0 整数，或留空按模板默认分");
    if (activeTpl.value && !fixedTpl.value) {
      const { minPoint, maxPoint } = activeTpl.value;
      if ((minPoint != null && proxyForm.value.point! < minPoint) || (maxPoint != null && proxyForm.value.point! > maxPoint))
        return showToast(`期望分值需在 ${minPoint ?? "无下限"}~${maxPoint ?? "无上限"} 分内`);
    }
  }
  submitting.value = true;
  try {
    await orgApi.mySchedule.submit(s.id, {
      targetType: proxyForm.value.targetType,
      ...(proxyForm.value.scheduleSlotId && { scheduleSlotId: proxyForm.value.scheduleSlotId }),
      title: proxyForm.value.title || undefined,
      content: proxyForm.value.content || undefined,
      ...(proxyForm.value.point != null && !fixedTpl.value && { point: proxyForm.value.point }),
      ...(uploadedIds.size && { attachmentIds: [...uploadedIds.values()] }),
    });
    navigator.vibrate?.(20);
    showProxy.value = false;
    showToast({ type: "success", message: `已代 ${s.orgMember?.name ?? "成员"} 提交申请，等待审核` });
    await load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "代提交失败");
  } finally {
    submitting.value = false;
  }
}

/* ---------- 代打卡人设置（日程级授权：被授权成员可在成员端“我代打卡”代提交，无需管理权限） ---------- */
const showProxySet = ref(false);
usePopupBack(showProxySet);
const proxySaving = ref(false);
const proxyPicked = ref<{ id: string; name: string }[]>([]);
const proxyPreset = ref<{ id: string; name: string }[]>([]);
const canManageSchedule = computed(() => ctx.perm("org.schedule.manage"));
const proxyNames = computed(() => (detail.value?.proxySubmitters ?? []).map((p) => p.name).join("、"));

async function openProxySet() {
  if (!detail.value) return;
  // 预置当前授权成员，避免搜索分页丢项
  proxyPreset.value = (detail.value.proxySubmitters ?? []).map((p) => ({ id: p.orgMemberId, name: p.name }));
  proxyPicked.value = [...proxyPreset.value];
  showProxySet.value = true;
}
async function saveProxySet() {
  const s = detail.value;
  if (!s) return;
  proxySaving.value = true;
  try {
    await orgApi.schedule.update(s.id, { proxyMemberIds: proxyPicked.value.map((p) => p.id) });
    navigator.vibrate?.(20);
    showToast({ type: "success", message: "代打卡人已更新" });
    showProxySet.value = false;
    await load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    proxySaving.value = false;
  }
}

/* ---------- 归档 / 恢复 ---------- */
const showArchive = ref(false);
usePopupBack(showArchive);
const archiveReason = ref("");
function askArchive() {
  archiveReason.value = "";
  showArchive.value = true;
}
async function doArchive() {
  const s = detail.value;
  if (!s) return;
  saving.value = true;
  try {
    await orgApi.schedule.archive(s.id, false, archiveReason.value.trim() || undefined);
    showToast({ type: "success", message: "已归档" });
    showArchive.value = false;
    await load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "归档失败");
  } finally {
    saving.value = false;
  }
}
async function doRestore() {
  const s = detail.value;
  if (!s) return;
  try {
    await showConfirmDialog({ title: "恢复日程", message: "确定恢复该日程为在用？" });
  } catch {
    return;
  }
  saving.value = true;
  try {
    await orgApi.schedule.archive(s.id, true);
    showToast({ type: "success", message: "已恢复" });
    await load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "恢复失败");
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <div>
    <van-nav-bar :title="detail?.title ?? '日程详情'" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack" />

    <van-skeleton v-if="loading" style="margin: 16px" :row="8" title />

    <van-empty v-else-if="error" :description="error">
      <van-button round type="primary" size="small" @click="load">重试</van-button>
    </van-empty>

    <div v-else-if="detail" class="page" style="padding-top: 4px; padding-bottom: 76px">
      <!-- 状态卡 -->
      <div class="m-card">
        <div class="row-between">
          <div class="tag-line">
            <van-tag :type="detail.status === 'done' ? 'success' : detail.status === 'failed' ? 'danger' : detail.status === 'error' ? 'warning' : 'primary'" size="large">
              {{ STATUS_TEXT[detail.status] ?? detail.status }}
            </van-tag>
            <van-tag v-if="!detail.active" type="default" size="large">已归档</van-tag>
          </div>
          <span class="muted">{{ fmtDateTime(detail.createdAt) }} 创建</span>
        </div>
        <div class="member-line">
          <van-icon name="manager-o" />
          <span class="member-name">{{ detail.orgMember?.name ?? "—" }}</span>
          <span v-if="detail.batchId" class="muted">批次 {{ detail.batchId.slice(-6) }}</span>
        </div>
        <div v-if="detail.content" class="content">{{ detail.content }}</div>
        <div class="meta-list">
          <div v-if="detail.expireTime" class="meta-item expire">
            <van-icon name="warning-o" /> 截止：{{ fmtDateTime(detail.expireTime) }}
          </div>
          <div class="meta-item">
            <van-icon name="gold-coin-o" />
            完成奖励：{{ detail.pointTemplate ? `${detail.pointTemplate.name}（${detail.pointTemplate.point}分${detail.pointTemplate.minPoint != null || detail.pointTemplate.maxPoint != null ? `，可调 ${detail.pointTemplate.minPoint ?? "无下限"}~${detail.pointTemplate.maxPoint ?? "无上限"}` : ""}）` : "未配置" }}
          </div>
          <div class="meta-item">
            <van-icon name="delete-o" />
            失败触发：{{ detail.failPointTemplate ? `${detail.failPointTemplate.name}（${detail.failPointTemplate.point}分）` : "未配置" }}
          </div>
          <div class="meta-item proxy-row">
            <van-icon name="friends-o" />
            <span class="proxy-names">代打卡人：{{ proxyNames || "未设置（成员需另行授权才能代提交）" }}</span>
            <van-icon v-if="canManageSchedule && isActive" name="edit" class="proxy-edit" @click="openProxySet" />
          </div>
          <div v-if="!detail.active" class="meta-item">
            <van-icon name="info-o" /> 归档原因：{{ detail.archiveReason || "—" }}
          </div>
        </div>
      </div>

      <!-- 多时段：每时段发放状态 -->
      <div v-if="slots.length > 1" class="m-card">
        <div class="card-title">时段（每个时段独立发放奖励/负奖励各一次）</div>
        <div v-for="s in slots" :key="s.id" class="slot-row">
          <van-icon name="clock-o" />
          <span class="slot-name">{{ s.timeSlot?.name ?? s.timeSlotId }}<template v-if="s.timeSlot?.startTime">（{{ s.timeSlot.startTime }}~{{ s.timeSlot.endTime ?? "" }}）</template></span>
          <span class="slot-issued" :class="{ issued: !!(s.rewardIssuedAt || s.punishIssuedAt) }">{{ slotIssuedText(s) || "未发放" }}</span>
        </div>
      </div>

      <!-- 申请状态提示 -->
      <van-notice-bar
        v-if="openAwaiting"
        wrapable
        :scrollable="false"
        :text="`成员${detail.orgMember?.name ? `「${detail.orgMember.name}」` : ''}有申请审核中，可在下方申请记录里直接审核，或代为补充提交其他时段`"
      />

      <!-- 申请记录 -->
      <div class="m-card">
        <div class="card-title">申请记录（{{ detail.changeRequests?.length ?? 0 }}）</div>
        <div v-for="cr in detail.changeRequests ?? []" :key="cr.id" class="cr-row">
          <div class="cr-head">
            <van-tag :type="crState(cr).type">{{ crState(cr).text }}</van-tag>
            <span class="cr-type">{{ crTypeText(cr) }}</span>
            <span v-if="crSlotName(cr)" class="cr-slot">（{{ crSlotName(cr) }}）</span>
            <span v-if="crPoint(cr) != null" class="cr-point">{{ crPoint(cr) }} 分</span>
          </div>
          <div class="cr-time">{{ fmtDateTime(cr.createdAt) }}</div>
          <template v-if="crLastSubmit(cr)">
            <div class="cr-submitter">
              提交人：{{ crLastSubmit(cr)!.submitterName ?? "—" }}
              <van-tag v-if="isProxy(crLastSubmit(cr)!)" plain type="primary" size="mini">代提交</van-tag>
            </div>
            <div v-if="crLastSubmit(cr)!.title" class="cr-title">{{ crLastSubmit(cr)!.title }}</div>
            <div v-if="crLastSubmit(cr)!.content" class="cr-content">{{ crLastSubmit(cr)!.content }}</div>
          </template>
          <div v-for="ev in cr.events" :key="ev.id">
            <div v-if="ev.getActive && ev.getActive !== 'pending'" class="ev-note">
              {{ ev.getActive === "done" ? "审核通过" : ev.getActive === "failed" ? "审核驳回" : "已关闭" }}
              <template v-if="ev.issuedPoint != null"> · 实发 {{ ev.issuedPoint }} 分</template>
              <template v-if="ev.reviewContent"> · 意见：{{ ev.reviewContent }}</template>
            </div>
          </div>
          <div v-if="attsOf(cr).length" class="cr-atts">
            <template v-for="att in attsOf(cr)" :key="att.id">
              <van-image
                v-if="att.mimeType.startsWith('image/')"
                width="64"
                height="64"
                fit="cover"
                radius="6"
                :src="scheduleAttachmentUrl(att.id)"
                @click="previewAtt(att)"
              />
              <div v-else class="att-file" @click="previewAtt(att)">
                <van-icon name="description-o" size="18" color="#1989fa" />
                <span class="att-file-name">{{ att.fileName }}</span>
                <van-icon name="down" size="14" color="#969799" @click.stop="downloadAtt(att)" />
              </div>
            </template>
          </div>
          <div v-if="cr.status === 'open' && pendingEventOf(cr) && canReview && isActive" class="cr-actions">
            <van-button size="small" round type="primary" @click="openCrReview(cr)">审核此申请</van-button>
          </div>
        </div>
        <van-empty v-if="!detail.changeRequests?.length" description="暂无申请记录" :image-size="50" />
      </div>

      <!-- 事件时间线 -->
      <div class="m-card">
        <div class="card-title">动态（{{ eventsDesc.length }}）</div>
        <div v-for="(ev, idx) in eventsDesc" :key="ev.id" class="ev-row" @click="toggleEv(ev.id)">
          <van-icon
            name="arrow-down"
            class="ev-caret"
            :class="{ up: expandedEvents.has(ev.id) }"
          />
          <div class="ev-main">
            <div class="ev-head">
              <van-tag plain type="primary">{{ EVT_TEXT[ev.type] ?? ev.type }}</van-tag>
              <van-tag v-if="ev.type === 'status'" plain :type="ev.status === 'done' ? 'success' : ev.status === 'failed' ? 'danger' : ev.status === 'error' ? 'warning' : 'default'">
                {{ EV_STATUS_TEXT[ev.status] ?? ev.status }}
              </van-tag>
              <span class="ev-title">{{ ev.title || EV_STATUS_TEXT[ev.status] || ev.status }}</span>
            </div>
            <div v-if="ev.content" class="ev-content">{{ ev.content }}</div>
            <div class="ev-meta">{{ fmtDateTime(ev.createdAt) }} · {{ operatorLabel(ev) }}</div>
            <div v-if="expandedEvents.has(ev.id)" class="ev-detail" @click.stop>
              <template v-if="ev.type === 'create' || ev.type === 'task'">
                <div v-for="c in scheduleEventInitial(ev)" :key="c.label" class="ev-diff-row">
                  <span class="ev-diff-label">{{ c.label }}</span>
                  <span class="ev-diff-val">{{ c.to }}</span>
                </div>
              </template>
              <template v-else-if="ev.type === 'edit'">
                <template v-if="scheduleEventChanges(ev, prevEventOf(idx)).length">
                  <div v-for="c in scheduleEventChanges(ev, prevEventOf(idx))" :key="c.label" class="ev-diff-row">
                    <span class="ev-diff-label">{{ c.label }}</span>
                    <span class="ev-diff-from">{{ c.from }}</span>
                    <span class="ev-diff-arrow">→</span>
                    <span class="ev-diff-val">{{ c.to }}</span>
                  </div>
                </template>
                <div v-else class="ev-note">无实质字段变动</div>
              </template>
              <div v-if="ev.statusNote" class="ev-subnote">{{ ev.statusNote }}</div>
              <div v-if="ev.slots?.length" class="ev-subnote">时段：{{ ev.slots.map((s) => s.name).join("、") }}</div>
              <div v-if="ev.scheduleSlot?.timeSlot?.name" class="ev-subnote">结评时段：{{ ev.scheduleSlot.timeSlot.name }}</div>
              <div v-if="ev.snapshot?.pointTemplateName" class="ev-subnote">模板：{{ ev.snapshot.pointTemplateName }}（{{ ev.snapshot.pointTemplatePoint ?? 0 }} 分）</div>
              <div v-if="ev.expireTime" class="ev-subnote">过期时间：{{ fmtDateTime(ev.expireTime) }}</div>
            </div>
            <div v-else class="ev-tap-hint">点击查看详细</div>
          </div>
        </div>
        <van-empty v-if="!eventsDesc.length" description="暂无事件" :image-size="50" />
      </div>

      <!-- 底部操作栏 -->
      <div class="action-bar safe-bottom">
        <van-button v-if="canReview && isPending && isActive" round type="primary" icon="edit" :disabled="saving" @click="openProxy">代提交</van-button>
        <van-button v-if="canReview && isPending && isActive" round type="warning" icon="sign" :disabled="saving" @click="openReview">结评</van-button>
        <van-button round :type="isActive ? 'danger' : 'success'" icon="delete-o" :disabled="saving" @click="isActive ? askArchive() : doRestore()">
          {{ isActive ? "归档" : "恢复" }}
        </van-button>
      </div>
      <div v-if="!canReview" class="submit-hint">需要日程管理或审核权限才能操作</div>
    </div>

    <!-- 申请审核弹层 -->
    <van-popup :show="showCrReview" position="bottom" round :style="{ maxHeight: '85vh' }" @update:show="(v: boolean) => !v && (showCrReview = false)">
      <div class="popup-title">审核申请{{ reviewCr ? ` · ${crTypeText(reviewCr)}` : "" }}</div>
      <div class="form-scroll">
        <div class="form-sec">结论</div>
        <div class="seg">
          <div class="seg-item" :class="{ active: crForm.result === 'done' }" @click="crForm.result = 'done'">
            <van-icon name="checked" /> 通过并发放
          </div>
          <div class="seg-item" :class="{ active: crForm.result === 'failed' }" @click="crForm.result = 'failed'">
            <van-icon name="replay" /> 驳回（可重提）
          </div>
          <div class="seg-item" :class="{ active: crForm.result === 'close' }" @click="crForm.result = 'close'">
            <van-icon name="close" /> 关闭
          </div>
        </div>
        <div class="form-hint">
          {{ crForm.result === "done" ? "按申请人主张落地：主张完成发奖励分，主张失败发负奖励分" : crForm.result === "failed" ? "驳回本次提交，申请保持受理中，成员可补充后重新提交" : "关闭申请，成员此后不可再就该日程提交（日程状态不变）" }}
        </div>
        <PointField v-if="crForm.result === 'done'" v-model="crForm.point" optional label="发放分值" placeholder="留空 = 模板默认分" />
        <van-field v-if="crForm.result === 'done'" :model-value="crLogDate" readonly is-link label="发生日期" placeholder="选填，不填按提交日" @click="showCrCal = true">
          <template #button>
            <van-icon v-if="crLogDate" name="clear" class="date-clear" @click.stop="crLogDate = ''" />
          </template>
        </van-field>
        <van-field
          v-model="crForm.content"
          label="审核意见"
          type="textarea"
          rows="2"
          autosize
          :placeholder="crForm.result === 'failed' ? '驳回原因（必填）' : '审核备注（选填）'"
          maxlength="500"
        />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showCrReview = false">取消</van-button>
        <van-button block round type="primary" :loading="saving" @click="doCrReview">确认</van-button>
      </div>
    </van-popup>

    <!-- 日程级结评弹层 -->
    <van-popup :show="showReview" position="bottom" round :style="{ maxHeight: '85vh' }" @update:show="(v: boolean) => !v && (showReview = false)">
      <div class="popup-title">结评 · {{ detail?.orgMember?.name ?? "" }}</div>
      <div class="form-scroll">
        <div class="form-sec">结论</div>
        <div class="seg">
          <div class="seg-item" :class="{ active: reviewForm.targetType === 'done' }" @click="reviewForm.targetType = 'done'">
            <van-icon name="checked" /> 完成
          </div>
          <div class="seg-item" :class="{ active: reviewForm.targetType === 'failed' }" @click="reviewForm.targetType = 'failed'">
            <van-icon name="close" /> 失败
          </div>
          <div v-if="openRequests.length === 1 && openAwaiting" class="seg-item" :class="{ active: reviewForm.targetType === 'reject' }" @click="reviewForm.targetType = 'reject'">
            <van-icon name="replay" /> 驳回申请
          </div>
        </div>
        <div v-if="reviewForm.targetType !== 'reject'" class="form-hint">
          {{ reviewForm.targetType === "done" ? "标记完成；多时段日程按下方所选时段逐时段发奖励分（有待审申请则一并落地关闭）" : "标记失败；多时段日程按下方所选时段逐时段触发负奖励分，需填写原因" }}
        </div>
        <!-- 多时段：选择要结评的时段（默认全选；已发放/审核中的时段自动跳过或落地关闭） -->
        <template v-if="reviewForm.targetType !== 'reject' && slots.length > 1">
          <div class="form-sec sec-head">
            <span>结评时段（已选 {{ reviewForm.slotIds.length }}/{{ slots.length }}）</span>
            <span class="sec-action" @click="toggleReviewSlotsAll">{{ reviewAllPicked ? "清空" : "全选" }}</span>
          </div>
          <div class="chips">
            <span
              v-for="s in slots"
              :key="s.id"
              class="chip"
              :class="{ on: reviewForm.slotIds.includes(s.id), off: !!slotBlocked(s) }"
              @click="toggleReviewSlot(s.id)"
            >
              {{ s.timeSlot?.name ?? s.timeSlotId }}
              <em v-if="slotBlocked(s)" class="chip-note">{{ slotBlocked(s) }}</em>
            </span>
          </div>
          <div class="form-hint">每个所选时段各记一条状态记录并独立发分；全部时段处理完毕后日程自动完成</div>
        </template>
        <PointField v-if="reviewForm.targetType !== 'reject'" v-model="reviewForm.point" optional label="调整分值" placeholder="留空 = 模板默认分" />
        <van-field v-if="reviewForm.targetType !== 'reject'" :model-value="reviewLogDate" readonly is-link label="发生日期" placeholder="选填，不填按提交日" @click="showReviewCal = true">
          <template #button>
            <van-icon v-if="reviewLogDate" name="clear" class="date-clear" @click.stop="reviewLogDate = ''" />
          </template>
        </van-field>
        <van-field
          v-model="reviewForm.content"
          label="结评原因"
          type="textarea"
          rows="2"
          autosize
          :placeholder="reviewForm.targetType === 'failed' ? '失败原因（必填）' : reviewForm.targetType === 'reject' ? '驳回原因（必填）' : '结评原因（必填，成员可见）'"
          maxlength="500"
        />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showReview = false">取消</van-button>
        <van-button block round type="primary" :loading="saving" @click="doReview">确认结评</van-button>
      </div>
    </van-popup>

    <!-- 代提交弹层 -->
    <van-popup :show="showProxy" position="bottom" round :style="{ maxHeight: '88vh' }" @update:show="(v: boolean) => !v && (showProxy = false)">
      <div class="popup-title">代提交 · {{ detail?.orgMember?.name ?? "" }}</div>
      <div class="form-scroll">
        <div class="form-sec">主张</div>
        <div class="seg">
          <div class="seg-item" :class="{ active: proxyForm.targetType === 'done' }" @click="switchType('done')">
            <van-icon name="checked" /> 完成
          </div>
          <div class="seg-item" :class="{ active: proxyForm.targetType === 'failed' }" @click="switchType('failed')">
            <van-icon name="close" /> 失败
          </div>
        </div>
        <div class="tpl-hint">
          {{
            fixedTpl
              ? `模板「${activeTpl?.name}」为固定分模板（${activeTpl?.point} 分），无需填写期望分值`
              : activeTpl
                ? `留空按「${activeTpl.name}」${proxyForm.targetType === "done" ? "发放奖励" : "触发负奖励"} ${activeTpl.point} 分；期望需在 ${activeTpl.minPoint ?? "无下限"}~${activeTpl.maxPoint ?? "无上限"} 分内，实际以审核为准`
                : "未配置模板，审核通过后不会自动发分"
          }}
        </div>
        <div v-if="needSlot" class="form-sec required">选择时段（必选）</div>
        <div v-if="needSlot" class="chips">
          <span
            v-for="s in slots"
            :key="s.id"
            class="chip"
            :class="{ on: proxyForm.scheduleSlotId === s.id, off: !!slotBlocked(s) }"
            @click="!slotBlocked(s) && pickSlot(s.id)"
          >
            {{ s.timeSlot?.name ?? s.timeSlotId }}
            <em v-if="slotBlocked(s)" class="chip-note">{{ slotBlocked(s) }}</em>
          </span>
        </div>
        <van-field v-model="proxyForm.title" label="标题" placeholder="申请标题（选填）" maxlength="60" />
        <van-field v-model="proxyForm.content" label="说明" type="textarea" rows="2" autosize placeholder="补充说明（选填），建议注明代提交原因" maxlength="500" />
        <PointField v-if="allowCustomPoint" v-model="proxyForm.point" optional label="期望分值" placeholder="留空按模板默认分值；可填负数（范围内）" />
        <!-- 附件 -->
        <div class="form-sec">附件（最多 {{ Math.min(3, upLimits.maxCount) }} 个，单个 ≤{{ upLimits.maxSizeMb }}MB）</div>
        <div class="up-area">
          <van-uploader
            v-model="fileList"
            :max-count="Math.min(3, upLimits.maxCount)"
            :max-size="upLimits.maxSizeMb * 1024 * 1024"
            accept=""
            :deletable="true"
            delete-icon="clear"
            :after-read="afterRead"
            @delete="onItemDelete"
            @click-preview="onClickPreview"
            @oversize="showToast(`单个附件不能超过 ${upLimits.maxSizeMb}MB`)"
          />
        </div>
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showProxy = false">取消</van-button>
        <van-button block round type="primary" :loading="submitting" @click="doProxySubmit">确认代提交</van-button>
      </div>
    </van-popup>

    <!-- 代打卡人设置弹层 -->
    <van-popup :show="showProxySet" position="bottom" round :style="{ maxHeight: '85vh' }" @update:show="(v: boolean) => !v && (showProxySet = false)">
      <div class="popup-title">代打卡人设置</div>
      <div class="form-scroll">
        <div class="form-hint">被授权的成员可在其「日程 → 我代打卡」中代该日程成员提交申请（无需管理权限）；每次代提交都会记录提交人并写入独立审计</div>
        <MemberMultiPicker v-if="ctx.orgId" v-model="proxyPicked" :org-id="ctx.orgId" :preset="proxyPreset" />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showProxySet = false">取消</van-button>
        <van-button block round type="primary" :loading="proxySaving" @click="saveProxySet">保存（已选 {{ proxyPicked.length }} 人）</van-button>
      </div>
    </van-popup>

    <!-- 归档原因弹层 -->
    <van-popup :show="showArchive" position="bottom" round @update:show="(v: boolean) => !v && (showArchive = false)">
      <div class="popup-title">归档日程</div>
      <div class="form-scroll">
        <van-field v-model="archiveReason" label="归档原因" type="textarea" rows="2" autosize placeholder="选填，如：重复创建 / 作废" maxlength="200" />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showArchive = false">取消</van-button>
        <van-button block round type="danger" :loading="saving" @click="doArchive">确认归档</van-button>
      </div>
    </van-popup>
  </div>
  <!-- 发生日期选择（项目统一 van-calendar） -->
  <van-calendar
    :show="showCrCal"
    type="single"
    :min-date="manageCalMin"
    :max-date="manageCalMax"
    :allow-same-day="true"
    title="选择发生日期"
    color="#1989fa"
    @confirm="(d: Date | Date[]) => onManageDateConfirm('cr', d)"
    @update:show="(v: boolean) => (showCrCal = v)"
  />
  <van-calendar
    :show="showReviewCal"
    type="single"
    :min-date="manageCalMin"
    :max-date="manageCalMax"
    :allow-same-day="true"
    title="选择发生日期"
    color="#1989fa"
    @confirm="(d: Date | Date[]) => onManageDateConfirm('review', d)"
    @update:show="(v: boolean) => (showReviewCal = v)"
  />
</template>

<style scoped>
.date-clear { color: #c8c9cc; font-size: 16px; }
.row-between { display: flex; justify-content: space-between; align-items: center; }
.tag-line { display: flex; gap: 6px; align-items: center; }
.muted { font-size: 12px; color: #c8c9cc; }
.content { margin-top: 10px; font-size: 14px; color: #323233; white-space: pre-wrap; }
.member-line { display: flex; align-items: center; gap: 6px; margin-top: 10px; font-size: 14px; color: #323233; }
.member-name { font-weight: 600; }
.meta-list { margin-top: 10px; display: flex; flex-direction: column; gap: 6px; }
.meta-item { font-size: 13px; color: #646566; display: flex; align-items: center; gap: 5px; }
.meta-item.expire { color: #ee0a24; }
.proxy-row { align-items: flex-start; }
.proxy-names { flex: 1; min-width: 0; }
.proxy-edit { color: #1989fa; flex-shrink: 0; padding: 0 2px; }
.card-title { font-size: 13px; font-weight: 600; color: #646566; margin-bottom: 10px; }
.slot-row { display: flex; align-items: center; gap: 6px; padding: 6px 0; font-size: 14px; color: #323233; }
.slot-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.slot-issued { font-size: 12px; color: #c8c9cc; }
.slot-issued.issued { color: #07c160; }
.action-bar { position: fixed; left: 12px; right: 12px; bottom: calc(12px + max(var(--app-kb), var(--safe-bottom))); z-index: 5; display: flex; gap: 10px; }
.action-bar .van-button { flex: 1; }
.submit-hint { text-align: center; font-size: 13px; color: #969799; padding: 10px 0; }
.cr-row { padding: 10px 0; border-bottom: 1px solid #f2f3f5; }
.cr-row:last-child { border-bottom: none; }
.cr-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cr-type { font-size: 13px; color: #646566; }
.cr-point { margin-left: auto; font-size: 13px; color: #07c160; font-weight: 600; }
.cr-time { font-size: 11px; color: #c8c9cc; margin-top: 2px; }
.cr-submitter { display: flex; align-items: center; gap: 6px; font-size: 12px; color: #969799; margin-top: 4px; }
.cr-title { font-size: 14px; color: #323233; margin-top: 6px; font-weight: 500; }
.cr-content { font-size: 13px; color: #646566; margin-top: 2px; white-space: pre-wrap; }
.cr-actions { margin-top: 8px; display: flex; justify-content: flex-end; }
.cr-atts { display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
.att-file { display: flex; align-items: center; gap: 6px; padding: 8px 10px; background: #f7f8fa; border-radius: 6px; max-width: 100%; }
.att-file-name { font-size: 12px; color: #323233; max-width: 160px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ev-row { display: flex; gap: 10px; padding: 10px 0; border-bottom: 1px solid #f7f8fa; }
.ev-row:last-child { border-bottom: none; }
.ev-main { flex: 1; min-width: 0; }
.ev-caret { margin-top: 4px; color: #c8c9cc; font-size: 12px; transition: transform 0.2s; }
.ev-caret.up { transform: rotate(180deg); }
.ev-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.ev-title { font-size: 14px; color: #323233; font-weight: 500; }
.ev-content { font-size: 13px; color: #646566; margin-top: 2px; white-space: pre-wrap; }
.ev-meta { font-size: 11px; color: #c8c9cc; margin-top: 3px; }
.ev-tap-hint { font-size: 11px; color: #c8c9cc; margin-top: 2px; }
.ev-detail { margin-top: 8px; padding: 8px 10px; background: #f7f8fa; border-radius: 6px; }
.ev-diff-row { display: flex; align-items: baseline; gap: 6px; padding: 3px 0; font-size: 12px; flex-wrap: wrap; }
.ev-diff-label { color: #969799; flex-shrink: 0; }
.ev-diff-label::after { content: "："; }
.ev-diff-from { color: #c8c9cc; text-decoration: line-through; }
.ev-diff-arrow { color: #1989fa; }
.ev-diff-val { color: #323233; word-break: break-all; }
.ev-note { font-size: 12px; color: #ee9c01; margin-top: 4px; }
.ev-subnote { font-size: 12px; color: #969799; margin-top: 4px; }
.popup-title { font-weight: 600; color: #323233; padding: 16px 18px 8px; }
.form-scroll { max-height: 62vh; overflow-y: auto; padding-bottom: 8px; }
.form-sec { font-size: 13px; font-weight: 600; color: #646566; padding: 10px 18px 6px; }
.sec-head { display: flex; align-items: center; justify-content: space-between; }
.sec-action { font-size: 13px; font-weight: 400; color: #1989fa; padding: 2px 6px; }
.form-sec.required::after { content: " *"; color: #ee0a24; }
.form-hint { font-size: 12px; color: #969799; padding: 0 18px 8px; }
.seg { display: flex; gap: 8px; padding: 4px 18px 8px; }
.seg-item { flex: 1; display: flex; align-items: center; justify-content: center; gap: 4px; padding: 9px 0; border-radius: 8px; background: #f7f8fa; font-size: 13px; color: #646566; border: 1px solid transparent; }
.seg-item.active { background: #e8f3ff; color: #1989fa; border-color: #1989fa; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 18px 8px; }
.chip { padding: 6px 12px; border-radius: 14px; background: #f7f8fa; font-size: 13px; color: #323233; border: 1px solid #ebedf0; }
.chip.on { background: #e8f3ff; color: #1989fa; border-color: #1989fa; }
.chip.off { opacity: 0.5; }
.chip-note { font-style: normal; font-size: 11px; color: #ee0a24; margin-left: 3px; }
.up-area { padding: 4px 18px 8px; }
.popup-foot { display: flex; gap: 10px; padding: 10px 16px calc(12px + max(var(--app-kb), var(--safe-bottom))); }
.tpl-hint { font-size: 12px; color: #969799; padding: 0 18px 8px; }
</style>
