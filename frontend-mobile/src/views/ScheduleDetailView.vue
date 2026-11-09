<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { showConfirmDialog, showImagePreview, showToast } from "vant";
import { useSafeBack, usePopupBack } from "@app/composables/navigation";
import PointField from "@app/components/PointField.vue";

const onBack = useSafeBack("/schedule");
import { orgApi, systemApi, uploadAttachment, deleteStagingAttachment, type Schedule, type ScheduleEvent, type ScheduleSlotInfo, type ScheduleChangeRequest } from "@/api";
import { fmtDateTime } from "@app/utils/datetime";
import { scheduleEventChanges, scheduleEventInitial } from "@/utils/scheduleEventDiff";
const scheduleAttachmentUrl = (id: string, download = false) => orgApi.scheduleAttachmentUrl(id, download);
import { useOrgCtx } from "@app/stores/orgctx";

const route = useRoute();
const router = useRouter();
const ctx = useOrgCtx();

const detail = ref<
  (Schedule & {
    events: ScheduleEvent[];
    /** 申请单本体仅有 status/active 等字段，标题/内容/分值/类型/结论都在 events 上（对齐后端 ScheduleChangeRequest） */
    changeRequests?: ScheduleChangeRequest[];
  }) | null
>(null);
const loading = ref(true);
const error = ref("");

/** 所有 open 申请的事件（每时段一条独立申请，可能有多个时段同时审核中） */
const openEvents = computed(() =>
  (detail.value?.changeRequests ?? []).filter((r) => r.status === "open").flatMap((r) => r.events ?? [])
);
/** 是否有未审核提交 */
const openAwaiting = computed(() => openEvents.value.some((e) => e.getActive == null));
/** 有被驳回待重提的申请（open 且无待审事件） */
const rejectedWaiting = computed(
  () => !openAwaiting.value && (detail.value?.changeRequests ?? []).some((r) => r.status === "open")
);

/** 多时段日程：仍有可选时段时，其他时段可单独打卡（锁粒度为时段而非整日程） */
const hasOpenSlot = computed(() => (detail.value?.slots ?? []).some((s) => !slotBlocked(s)));
const canSubmit = computed(
  () =>
    !!detail.value &&
    detail.value.active &&
    detail.value.status === "pending" &&
    (!openAwaiting.value || hasOpenSlot.value)
);
/** 代打卡模式：我被授权代此日程提交（后端 detail.canProxy 仅在非本人时为 true） */
const isProxyMode = computed(() => detail.value?.canProxy === true);
/** 审核中的提交对应时段（用于提示；多个取最近一条） */
const pendingSlotName = computed(() => {
  const ev = openEvents.value.filter((e) => e.getActive == null).pop();
  return ev?.scheduleSlot?.timeSlot?.name ?? "";
});
/** 待审核提交的目标类型（用于提示） */
const pendingTypeText = computed(() => {
  const ev = openEvents.value.find((e) => e.getActive == null);
  return ev?.putActive === "failed" ? "失败申请" : "完成申请";
});

/** 提交弹层时段不可选状态：已发放 / 审核中 */
function slotBlocked(s: ScheduleSlotInfo): string | null {
  if (s.rewardIssuedAt) return "已发奖励";
  if (s.punishIssuedAt) return "已发负奖励";
  const ev = openEvents.value.find((e) => e.getActive == null && e.scheduleSlotId === s.id);
  if (ev) return "审核中";
  return null;
}

/** 申请内所有事件的附件（跨事件聚合去重） */
const attsOf = (cr: ScheduleChangeRequest) => {
  const map = new Map<string, { id: string; fileName: string; fileSize: number; mimeType: string }>();
  for (const ev of cr.events ?? []) for (const a of ev.attachments ?? []) if (!map.has(a.id)) map.set(a.id, a);
  return [...map.values()];
};

async function load() {
  loading.value = true;
  error.value = "";
  try {
    detail.value = await orgApi.mySchedule.detail(route.params.id as string);
  } catch (e) {
    error.value = e instanceof Error ? e.message : "加载失败";
  } finally {
    loading.value = false;
  }
}
onMounted(() => {
  load();
  // 上传限制来自系统设置（拉取失败回退默认 5MB；移动端图片最多仍 3 张，但不超过服务端上限）
  systemApi.uploadLimits().then((d) => Object.assign(upLimits, d)).catch(() => {});
});

/* ---------- 展示辅助 ---------- */
const STATUS: Record<string, { text: string; type: "primary" | "success" | "danger" | "warning" }> = {
  pending: { text: "待处理", type: "warning" },
  done: { text: "已完成", type: "success" },
  failed: { text: "失败", type: "danger" },
  error: { text: "异常", type: "danger" },
};

function slotIssuedText(s: ScheduleSlotInfo) {
  const parts: string[] = [];
  if (s.rewardIssuedAt) parts.push("奖励已发");
  if (s.punishIssuedAt) parts.push("负奖励已发");
  return parts.length ? `（${parts.join("、")}）` : "";
}

function fmt(iso: string | null | undefined) {
  return fmtDateTime(iso);
}

function eventIcon(ev: ScheduleEvent) {
  if (ev.type === "create" || ev.type === "task") return "plus";
  if (ev.type === "edit") return "edit";
  if (ev.status === "done") return "success";
  if (ev.status === "failed") return "cross";
  return "clock-o";
}

/* ---------- 动态（对齐桌面变更记录：倒序 + 类型/状态标签 + 展开详情） ---------- */
const EVENT_TAG: Record<string, { text: string; type: "primary" | "warning" | "success" | "danger" | "default" }> = {
  create: { text: "创建", type: "primary" },
  edit: { text: "修改", type: "primary" },
  status: { text: "状态变更", type: "warning" },
  task: { text: "定时生成", type: "primary" },
};
const EV_STATUS_TEXT: Record<string, string> = { done: "已完成", failed: "未完成", error: "异常", pending: "进行中" };
/** 变更记录倒序展示（最新在最上）；字段 diff 的上一条 = 倒序数组的下一条 */
const eventsDesc = computed(() => (detail.value ? [...detail.value.events].reverse() : []));
function prevEventOf(idx: number) {
  return idx < eventsDesc.value.length - 1 ? eventsDesc.value[idx + 1] : null;
}
const expandedEvents = ref(new Set<string>());
function toggleEv(id: string) {
  const next = new Set(expandedEvents.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  expandedEvents.value = next; // 换新引用触发响应式
}

function previewAtt(att: { id: string; mimeType: string; fileName: string }) {
  if (att.mimeType.startsWith("image/")) {
    showImagePreview([scheduleAttachmentUrl(att.id)]);
  } else {
    window.open(scheduleAttachmentUrl(att.id, true));
  }
}

/** 申请针对的时段名（优先申请单上的 scheduleSlot，兑底提交事件上的 scheduleSlot） */
function crSlotName(cr: ScheduleChangeRequest) {
  if (cr.scheduleSlot?.timeSlot?.name) return cr.scheduleSlot.timeSlot.name;
  const ev = cr.events?.find((e) => e.scheduleSlot?.timeSlot?.name);
  return ev?.scheduleSlot?.timeSlot?.name ?? "";
}

/* ---------- 申请卡片展示（按事件推导，对齐桌面 MySchedule）：
   申请单无 targetType/title/content/point/statusNote 字段；驳回后 status 仍为 open（结论记在事件上） ---------- */
/** 最新提交事件：待审核的那条；都有结论则取最后一条（用于展示标题/内容/分值） */
function crLastSubmit(cr: ScheduleChangeRequest) {
  const evs = cr.events ?? [];
  return evs.find((e) => e.getActive == null) ?? evs[evs.length - 1] ?? null;
}
function crTypeText(cr: ScheduleChangeRequest) {
  const put = cr.events?.find((e) => e.putActive)?.putActive;
  return put === "failed" ? "失败申请" : put === "done" ? "完成申请" : "";
}
/** 申请单状态 = 最后一条事件的 getActive：无→审核中 / failed→已驳回 / close→已关闭 / done→已通过 */
function crState(cr: ScheduleChangeRequest): { text: string; type: "warning" | "danger" | "success" | "default" } {
  const evs = cr.events ?? [];
  const last = evs.length ? evs[evs.length - 1] : null; // 事件按时间正序
  if (!last || last.getActive == null) return { text: "审核中", type: "warning" };
  if (last.getActive === "failed") return { text: "已驳回", type: "danger" };
  if (last.getActive === "close") return { text: "已关闭", type: "default" };
  return { text: "已通过", type: "success" };
}
const crTitle = (cr: ScheduleChangeRequest) => crLastSubmit(cr)?.title ?? "";
const crContent = (cr: ScheduleChangeRequest) => crLastSubmit(cr)?.content ?? "";
const crPoint = (cr: ScheduleChangeRequest) => crLastSubmit(cr)?.point ?? null;

/* ---------- 提交申请 ---------- */
const showSubmit = ref(false);
usePopupBack(showSubmit);
const submitting = ref(false);
const form = ref({
  targetType: "done" as "done" | "failed",
  scheduleSlotId: "",
  title: "",
  content: "",
  point: undefined as number | undefined,
});
const fileList = ref<{ file?: File; content?: string; status?: string; message?: string }[]>([]);

const slots = computed(() => detail.value?.slots ?? []);
/** 多时段 → 提交必选时段 */
const needSlot = computed(() => slots.value.length > 1);
const activeTpl = computed(() => (form.value.targetType === "done" ? detail.value?.pointTemplate : detail.value?.failPointTemplate) ?? null);
/** 固定分模板（min/max 均未配置）→ 后端仅接受模板分值或留空，不提供自定义输入 */
const fixedTpl = computed(() => !!activeTpl.value && activeTpl.value.minPoint == null && activeTpl.value.maxPoint == null);
/** 范围分模板 → 可在 min/max 内自定义期望分值 */
const allowCustomPoint = computed(() => !!activeTpl.value && !fixedTpl.value);

function openSubmit() {
  form.value = { targetType: "done", scheduleSlotId: "", title: "", content: "", point: undefined };
  fileList.value = [];
  uploadedIds.clear(); // 清空上一轮的暂存附件引用
  showSubmit.value = true;
}

function switchType(t: "done" | "failed") {
  form.value.targetType = t;
  form.value.point = undefined;
}

function pickSlot(id: string) {
  form.value.scheduleSlotId = form.value.scheduleSlotId === id ? "" : id;
}

const upLimits = reactive({ maxSizeMb: 5, maxCount: 5 });

function onOversize() {
  showToast(`单个附件不能超过 ${upLimits.maxSizeMb}MB`);
}

/** 已上传的暂存附件：item -> staging id（选中即传，提交时引用） */
const uploadedIds = new Map<object, string>();

/** 客户端计算文件 SHA-256（秒传：服务端同组织同用户命中同 hash 直接复用，不再传输） */
async function fileHash(f: File): Promise<string | null> {
  try {
    const buf = await f.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null; // crypto 不可用（非 https 环境）则降级为普通上传
  }
}

/** 单文件上传（供 afterRead 与重试共用） */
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

/** 微信式：选中后立即独立上传，item 上实时显示字节级进度 */
async function afterRead(items: { file?: File } | { file?: File }[]) {
  const arr = Array.isArray(items) ? items : [items];
  for (const it of arr) {
    const f = it.file;
    if (!f || !ctx.orgId) continue;
    await uploadItem(it, f);
  }
}

/** 点击失败预览 → 重试上传该文件 */
function onClickPreview(item: { file?: File; status?: string }) {
  if (item.status === "failed" && item.file) uploadItem(item, item.file);
}

/** 删除清单行：同步删除暂存附件并从列表移除 */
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

/** 删除预览项：同步删除暂存附件 */
function onItemDelete(item: { file?: File }) {
  const id = uploadedIds.get(item);
  if (id) {
    uploadedIds.delete(item);
    deleteStagingAttachment(id).catch(() => {});
  }
}

async function submit() {
  if (!detail.value) return;
  if (needSlot.value && !form.value.scheduleSlotId) return showToast("该日程包含多个时段，请选择本次申请对应的时段");
  // 附件状态检查：全部上传完才能提交
  if (fileList.value.some((f) => f.status === "uploading")) return showToast("附件上传中，请稍候");
  if (fileList.value.some((f) => f.status === "failed")) return showToast("有附件上传失败，请删除后重试");
  // 期望分值本地预校验（与后端一致：非 0 整数；范围分模板限 min/max）
  if (form.value.point != null) {
    if (!Number.isInteger(form.value.point) || form.value.point === 0)
      return showToast("期望分值需为非 0 整数，或留空按模板默认分");
    if (activeTpl.value && !fixedTpl.value) {
      const { minPoint, maxPoint } = activeTpl.value;
      if ((minPoint != null && form.value.point! < minPoint) || (maxPoint != null && form.value.point! > maxPoint))
        return showToast(`期望分值需在 ${minPoint ?? "无下限"}~${maxPoint ?? "无上限"} 分内`);
    }
  }
  submitting.value = true;
  try {
    await orgApi.mySchedule.submit(
      detail.value.id,
      {
        targetType: form.value.targetType,
        ...(form.value.scheduleSlotId && { scheduleSlotId: form.value.scheduleSlotId }),
        title: form.value.title || undefined,
        content: form.value.content || undefined,
        // 固定分模板不传自定义分值（后端仅接受模板分值或留空）
        ...(form.value.point != null && !fixedTpl.value && { point: form.value.point }),
        ...(uploadedIds.size && { attachmentIds: [...uploadedIds.values()] }),
      }
    );
    navigator.vibrate?.(20);
    showSubmit.value = false;
    showToast({ type: "success", message: isProxyMode ? `已代 ${detail.orgMember?.name ?? "成员"} 提交申请，等待审核` : "申请已提交，等待审核" });
    load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "提交失败");
  } finally {
    submitting.value = false;
  }
}

async function confirmSubmit() {
  try {
    await showConfirmDialog({
      title: form.value.targetType === "done" ? "提交完成申请" : "提交失败申请",
      message: activeTpl.value
        ? `审核通过后将按「${activeTpl.value.name}」${form.value.targetType === "done" ? "发放奖励" : "触发负奖励"}${fixedTpl.value ? `（${activeTpl.value.point} 分）` : `（默认 ${activeTpl.value.point} 分，实际以审核为准）`}`
        : "该日程未配置模板，审核通过后不会自动发分",
      confirmButtonText: "确认提交",
    });
    submit();
  } catch {
    /* 取消 */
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

    <div v-else-if="detail" class="page" style="padding-top: 4px">
      <!-- 状态卡 -->
      <div class="m-card">
        <div class="row-between">
          <van-tag :type="STATUS[detail.status]?.type ?? 'default'" size="large">{{ STATUS[detail.status]?.text ?? detail.status }}</van-tag>
          <span class="muted">{{ fmt(detail.createdAt) }} 创建</span>
        </div>
        <div v-if="detail.content" class="content">{{ detail.content }}</div>
        <div class="meta-list">
          <div v-if="detail.timeSlot" class="meta-item">
            <van-icon name="clock-o" /> 时段：{{ detail.timeSlot.name }}
            <template v-if="detail.timeSlot.startTime">（{{ detail.timeSlot.startTime }}~{{ detail.timeSlot.endTime }}）</template>
          </div>
          <div v-if="detail.expireTime" class="meta-item expire">
            <van-icon name="warning-o" /> 过期：{{ fmt(detail.expireTime) }}
          </div>
          <div class="meta-item">
            <van-icon name="gold-coin-o" />
            完成奖励：{{ detail.pointTemplate ? `${detail.pointTemplate.name}（${detail.pointTemplate.point}分）` : "未配置" }}
          </div>
          <div class="meta-item">
            <van-icon name="delete-o" />
            失败触发：{{ detail.failPointTemplate ? `${detail.failPointTemplate.name}（${detail.failPointTemplate.point}分）` : "未配置" }}
          </div>
        </div>
      </div>

      <!-- 多时段：每时段发放状态 -->
      <div v-if="slots.length > 1" class="m-card">
        <div class="card-title">时段（每个时段独立发放奖励/负奖励各一次）</div>
        <div v-for="s in slots" :key="s.id" class="slot-row">
          <van-icon name="clock-o" />
          <span class="slot-name">{{ s.timeSlot?.name ?? s.timeSlotId }}</span>
          <span class="slot-issued" :class="{ issued: s.rewardIssuedAt || s.punishIssuedAt }">{{ slotIssuedText(s) || "未发放" }}</span>
        </div>
      </div>

      <!-- 申请状态提示 -->
      <van-notice-bar
        v-if="openAwaiting"
        wrapable
        :scrollable="false"
        :text="
          canSubmit
            ? '部分时段申请审核中，其他时段仍可单独提交打卡申请'
            : pendingSlotName
              ? `时段「${pendingSlotName}」的${pendingTypeText}审核中，请等待审核结果`
              : '已有申请在审核中，请等待审核结果'
        "
      />
      <van-notice-bar v-else-if="rejectedWaiting" wrapable :scrollable="false" :text="isProxyMode ? '该成员上一次申请被驳回，可代为重新提交' : '上一次申请被驳回，可重新提交申请'" />

      <!-- 提交入口 -->
      <div v-if="detail.active && detail.status === 'pending'" class="submit-bar">
        <van-button round block type="primary" size="large" :disabled="!canSubmit" @click="openSubmit">
          {{ openAwaiting && !hasOpenSlot ? "申请审核中，请等待审核结果" : isProxyMode ? "代提交申请" : "提交申请" }}
        </van-button>
      </div>
      <div v-else-if="detail.status !== 'pending'" class="submit-hint">日程已结束（{{ STATUS[detail.status]?.text }}），无需再提交</div>

      <!-- 申请记录（代打卡视角同看） -->
      <div v-if="detail.changeRequests?.length" class="m-card">
        <div class="card-title">{{ isProxyMode ? "申请记录" : "我的申请" }}</div>
        <div v-for="cr in detail.changeRequests" :key="cr.id" class="cr-row">
          <div class="cr-head">
            <van-tag :type="crState(cr).type">{{ crState(cr).text }}</van-tag>
            <span class="cr-type">{{ crTypeText(cr) }}</span>
            <span v-if="crSlotName(cr)" class="cr-slot">（{{ crSlotName(cr) }}）</span>
            <span v-if="crPoint(cr) != null" class="cr-point">{{ crPoint(cr) }} 分</span>
          </div>
          <div class="cr-time">
            {{ fmt(cr.createdAt) }}
            <template v-if="crLastSubmit(cr)?.submitterName"> · 提交人 {{ crLastSubmit(cr)!.submitterName }}</template>
          </div>
          <div v-if="crTitle(cr)" class="cr-title">{{ crTitle(cr) }}</div>
          <div v-if="crContent(cr)" class="cr-content">{{ crContent(cr) }}</div>
          <div v-for="ev in cr.events" :key="ev.id">
            <div v-if="ev.getActive && ev.getActive !== 'pending'" class="ev-note">
              {{ ev.getActive === 'done' ? '审核通过' : ev.getActive === 'failed' ? '审核驳回' : '已关闭' }}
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
                <van-icon name="down" size="14" color="#969799" @click.stop="previewAtt(att)" />
              </div>
            </template>
          </div>
        </div>
      </div>

      <!-- 事件时间线（点击卡片展开详细变更，对齐桌面端变更记录） -->
      <div class="m-card">
        <div class="card-title">动态</div>
        <div
          v-for="(ev, idx) in eventsDesc"
          :key="ev.id"
          class="ev-row"
          :class="{ expanded: expandedEvents.has(ev.id) }"
          @click="toggleEv(ev.id)"
        >
          <van-icon :name="eventIcon(ev)" class="ev-icon" :class="`ev-${ev.type}`" />
          <div class="ev-body">
            <div class="ev-head">
              <van-tag plain size="mini" :type="EVENT_TAG[ev.type]?.type ?? 'default'">{{ EVENT_TAG[ev.type]?.text ?? ev.type }}</van-tag>
              <van-tag
                v-if="ev.type === 'status'"
                size="mini"
                :type="ev.status === 'done' ? 'success' : ev.status === 'failed' ? 'danger' : 'default'"
              >{{ EV_STATUS_TEXT[ev.status] ?? ev.status }}</van-tag>
              <span class="ev-title">{{ ev.title }}</span>
              <van-icon name="arrow-down" class="ev-caret" :class="{ up: expandedEvents.has(ev.id) }" />
            </div>
            <div v-if="ev.content" class="ev-content">{{ ev.content }}</div>
            <div class="ev-meta">{{ fmt(ev.createdAt) }} · {{ ev.operatorName ?? "系统" }}{{ ev.operatorUserId ? " #" + ev.operatorUserId.slice(-6) : "" }}</div>

            <!-- 展开区：初始配置 / 字段级变更 / 审核备注 -->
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
              <div v-if="ev.type === 'status' && ev.statusNote" class="ev-subnote">{{ ev.statusNote }}</div>
              <div v-if="ev.slots?.length" class="ev-subnote">时段：{{ ev.slots.map((s) => s.name).join("、") }}</div>
              <div v-if="ev.expireTime" class="ev-subnote">过期时间：{{ fmt(ev.expireTime) }}</div>
            </div>
            <div v-else class="ev-tap-hint">点击查看详细</div>
          </div>
        </div>
      </div>
    </div>

    <!-- 提交申请面板 -->
    <van-popup v-model:show="showSubmit" position="bottom" round :style="{ maxHeight: '88vh' }" class="submit-popup">
      <div class="popup-title">{{ isProxyMode ? `代提交 · ${detail.orgMember?.name ?? "成员"}` : "提交申请" }}</div>
      <div class="popup-body">
        <!-- 类型 -->
        <div class="seg">
          <div class="seg-item" :class="{ active: form.targetType === 'done' }" @click="switchType('done')">
            <van-icon name="checked" /> 完成
          </div>
          <div class="seg-item" :class="{ active: form.targetType === 'failed' }" @click="switchType('failed')">
            <van-icon name="close" /> 失败
          </div>
        </div>

        <!-- 模板预览 -->
        <div class="tpl-hint">
          {{
            fixedTpl
              ? `模板「${activeTpl?.name}」为固定分模板（${activeTpl?.point} 分），无需填写期望分值`
              : activeTpl
                ? `留空按「${activeTpl.name}」${form.targetType === "done" ? "发放奖励" : "触发负奖励"} ${activeTpl.point} 分；期望需在 ${activeTpl.minPoint ?? "无下限"}~${activeTpl.maxPoint ?? "无上限"} 分内，实际以审核为准`
                : "未配置模板，审核通过后不会自动发分"
          }}
        </div>

        <!-- 多时段选择 -->
        <div v-if="needSlot" class="field-label required">选择时段（必选）</div>
        <div v-if="needSlot" class="slot-picker">
          <div
            v-for="s in slots"
            :key="s.id"
            class="slot-chip"
            :class="{ selected: form.scheduleSlotId === s.id, off: !!slotBlocked(s) }"
            @click="!slotBlocked(s) && pickSlot(s.id)"
          >
            {{ s.timeSlot?.name ?? s.timeSlotId }}
            <span v-if="slotBlocked(s)" class="slot-blocked">{{ slotBlocked(s) }}</span>
          </div>
        </div>

        <van-field v-model="form.title" label="标题" placeholder="申请标题（选填）" maxlength="60" />
        <van-field
          v-model="form.content"
          label="说明"
          type="textarea"
          rows="2"
          autosize
          placeholder="补充说明（选填）"
          maxlength="500"
        />
        <PointField v-if="allowCustomPoint" v-model="form.point" optional label="期望分值" placeholder="留空按模板默认分值；可填负数（范围内）" />

        <!-- 附件 -->
        <div class="field-label">附件（最多 {{ Math.min(3, upLimits.maxCount) }} 个，单个 ≤{{ upLimits.maxSizeMb }}MB）</div>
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
          @oversize="onOversize"
        />
        <!-- 已选文件清单：状态一目了然，删除按钮明显 -->
        <div v-if="fileList.length" class="up-files">
          <div v-for="(f, i) in fileList" :key="i" class="up-file">
            <van-icon :name="f.file?.type?.startsWith('image/') ? 'photo-o' : 'description-o'" size="16" color="#1989fa" />
            <span class="up-file-name">{{ f.file?.name ?? `文件${i + 1}` }}</span>
            <span v-if="f.status === 'uploading'" class="up-file-status">{{ f.message || '上传中…' }}</span>
            <span v-else-if="f.status === 'done'" class="up-file-status ok">✓ 已上传</span>
            <span v-else-if="f.status === 'failed'" class="up-file-status err">失败 · 点缩略图重试</span>
            <span v-else class="up-file-status">待上传</span>
            <van-icon name="cross" size="16" color="#ee0a24" class="up-file-del" @click="removeFile(i)" />
          </div>
          <div class="up-hint">选中后自动上传，全部传完即可提交；相同文件重复选择秒传</div>
        </div>
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showSubmit = false">取消</van-button>
        <van-button block round type="primary" :loading="submitting" @click="confirmSubmit">确认提交</van-button>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.row-between { display: flex; justify-content: space-between; align-items: center; }
.muted { font-size: 12px; color: #c8c9cc; }
.content { margin-top: 10px; font-size: 14px; color: #323233; white-space: pre-wrap; }
.meta-list { margin-top: 10px; display: flex; flex-direction: column; gap: 6px; }
.meta-item { font-size: 13px; color: #646566; display: flex; align-items: center; gap: 5px; }
.meta-item.expire { color: #ee0a24; }
.card-title { font-size: 13px; font-weight: 600; color: #646566; margin-bottom: 10px; }
.slot-row { display: flex; align-items: center; gap: 6px; padding: 6px 0; font-size: 14px; color: #323233; }
.slot-issued { font-size: 12px; color: #c8c9cc; margin-left: auto; }
.slot-issued.issued { color: #07c160; }
.submit-bar { position: fixed; left: 12px; right: 12px; bottom: calc(12px + max(var(--app-kb), var(--safe-bottom))); z-index: 5; }
.submit-hint { text-align: center; font-size: 13px; color: #969799; padding: 10px 0; }
.ev-row { display: flex; gap: 10px; padding: 10px 0; border-bottom: 1px solid #f7f8fa; }
.ev-row:last-child { border-bottom: none; }
.ev-icon { font-size: 18px; margin-top: 2px; color: #1989fa; }
.ev-icon.ev-edit { color: #1989fa; }
.ev-icon.ev-status { color: #07c160; }
.ev-head { display: flex; align-items: center; gap: 6px; }
.ev-caret { margin-left: auto; color: #c8c9cc; font-size: 12px; transition: transform 0.2s; }
.ev-caret.up { transform: rotate(180deg); }
.ev-tap-hint { font-size: 11px; color: #c8c9cc; margin-top: 2px; }
.ev-detail {
  margin-top: 8px;
  padding: 8px 10px;
  background: #f7f8fa;
  border-radius: 6px;
}
.ev-diff-row { display: flex; align-items: baseline; gap: 6px; padding: 3px 0; font-size: 12px; flex-wrap: wrap; }
.ev-diff-label { color: #969799; flex-shrink: 0; }
.ev-diff-label::after { content: "："; }
.ev-diff-from { color: #c8c9cc; text-decoration: line-through; }
.ev-diff-arrow { color: #1989fa; }
.ev-diff-val { color: #323233; word-break: break-all; }
.ev-title { font-size: 14px; color: #323233; font-weight: 500; }
.ev-content { font-size: 13px; color: #646566; margin-top: 2px; white-space: pre-wrap; }
.ev-meta { font-size: 11px; color: #c8c9cc; margin-top: 3px; }
.ev-note { font-size: 12px; color: #ee9c01; margin-top: 4px; }
.ev-subnote { font-size: 12px; color: #969799; margin-top: 4px; }
.cr-row { padding: 8px 0; border-bottom: 1px solid #f2f3f5; }
.cr-row:last-child { border-bottom: none; }
.cr-head { display: flex; align-items: center; gap: 8px; }
.cr-type { font-size: 13px; color: #646566; }
.cr-point { margin-left: auto; font-size: 13px; color: #07c160; font-weight: 600; }
.cr-title { font-size: 14px; color: #323233; margin-top: 6px; font-weight: 500; }
.cr-content { font-size: 13px; color: #646566; margin-top: 2px; white-space: pre-wrap; }
.cr-atts { display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
.att-file {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  background: #f7f8fa;
  border-radius: 6px;
  max-width: 100%;
}
.att-file-name {
  font-size: 12px;
  color: #323233;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cr-time { font-size: 11px; color: #c8c9cc; margin-top: 2px; }
.cr-slot { font-size: 12px; color: #969799; }

.seg { display: flex; background: #f2f3f5; border-radius: 10px; padding: 4px; margin-bottom: 10px; }
.seg-item { flex: 1; text-align: center; padding: 10px 0; border-radius: 8px; font-size: 15px; color: #646566; display: flex; justify-content: center; gap: 4px; }
.seg-item.active { background: #fff; color: #1989fa; font-weight: 600; box-shadow: 0 1px 4px rgba(0,0,0,0.08); }
.tpl-hint { font-size: 12px; color: #969799; background: #f7f8fa; border-radius: 8px; padding: 8px 10px; margin-bottom: 10px; }
.field-label { font-size: 13px; color: #323233; margin: 10px 0 6px; }
.field-label.required::after { content: " *"; color: #ee0a24; }
.up-hint { font-size: 12px; color: #969799; margin-top: 6px; }
.up-files { margin-top: 8px; display: flex; flex-direction: column; gap: 6px; }
.up-file {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  background: #f7f8fa;
  border-radius: 6px;
  font-size: 12px;
}
.up-file-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #323233; }
.up-file-status { color: #969799; flex-shrink: 0; }
.up-file-status.ok { color: #07c160; }
.up-file-status.err { color: #ee0a24; }
.up-file-del { flex-shrink: 0; padding: 4px; }
.slot-picker { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 6px; }
.slot-chip { padding: 8px 14px; border-radius: 16px; background: #f2f3f5; font-size: 14px; color: #323233; border: 1px solid transparent; }
.slot-chip.selected { background: #e8f3ff; border-color: #1989fa; color: #1989fa; }
.slot-chip.off { opacity: 0.55; }
.slot-blocked { font-size: 11px; color: #ee9c01; margin-left: 2px; }
.slot-issued { font-size: 11px; color: #ee9c01; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 4px; color: #323233; }
.popup-body { padding: 4px 16px; overflow-y: auto; max-height: calc(88vh - 140px); }
.popup-foot { display: flex; gap: 12px; padding: 12px 16px calc(12px + max(var(--app-kb), var(--safe-bottom))); }
</style>
