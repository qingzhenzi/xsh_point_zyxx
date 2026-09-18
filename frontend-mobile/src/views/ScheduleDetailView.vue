<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { showConfirmDialog, showImagePreview, showToast } from "vant";
import { orgApi, systemApi, type Schedule, type ScheduleEvent, type ScheduleSlotInfo } from "@/api";
import { fmtDateTime } from "@app/utils/datetime";
const scheduleAttachmentUrl = (id: string, download = false) => orgApi.scheduleAttachmentUrl(id, download);
import { useOrgCtx } from "@app/stores/orgctx";

const route = useRoute();
const router = useRouter();
const ctx = useOrgCtx();

const detail = ref<
  (Schedule & {
    events: ScheduleEvent[];
    changeRequests?: {
      id: string;
      status: string;
      targetType?: string;
      title?: string | null;
      content?: string | null;
      point?: number | null;
      statusNote?: string | null;
      active?: boolean;
      attachments?: { id: string; fileName: string; fileSize: number; mimeType: string }[];
    }[];
  }) | null
>(null);
const loading = ref(true);
const error = ref("");

/** 已有 open 申请（审核中/被驳回待重提） */
const openRequest = computed(() => detail.value?.changeRequests?.find((r) => r.status === "open") ?? null);
/** 是否有未审核提交（存在则整个日程暂时不能再次提交，审核完成后可继续提交其他时段） */
const openAwaiting = computed(() => !!openRequest.value?.events?.some((e) => e.getActive == null));
const canSubmit = computed(() => !!detail.value && detail.value.active && detail.value.status === "pending" && !openAwaiting.value);
/** 审核中的提交对应时段（用于提示） */
const pendingSlotName = computed(() => {
  const ev = openRequest.value?.events?.find((e) => e.getActive == null);
  return ev?.scheduleSlot?.timeSlot?.name ?? "";
});
/** 待审核提交的目标类型（用于提示） */
const pendingTypeText = computed(() => {
  const ev = openRequest.value?.events?.find((e) => e.getActive == null);
  return ev?.putActive === "failed" ? "失败申请" : "完成申请";
});

/** 提交弹层时段不可选状态：已发放 / 审核中 */
function slotBlocked(s: ScheduleSlotInfo): string | null {
  if (s.rewardIssuedAt) return "已发奖励";
  if (s.punishIssuedAt) return "已发负奖励";
  const ev = openRequest.value?.events?.find((e) => e.getActive == null && e.scheduleSlotId === s.id);
  if (ev) return "审核中";
  return null;
}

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

function previewAtt(att: { id: string; mimeType: string; fileName: string }) {
  if (att.mimeType.startsWith("image/")) {
    showImagePreview([scheduleAttachmentUrl(att.id)]);
  } else {
    window.open(scheduleAttachmentUrl(att.id, true));
  }
}

/* ---------- 提交申请 ---------- */
const showSubmit = ref(false);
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
/** 模板无 min/max 限制时允许自定义分值 */
const allowCustomPoint = computed(() => !!activeTpl.value && activeTpl.value.minPoint == null && activeTpl.value.maxPoint == null);

function openSubmit() {
  form.value = { targetType: "done", scheduleSlotId: "", title: "", content: "", point: undefined };
  fileList.value = [];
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

async function submit() {
  if (!detail.value) return;
  if (needSlot.value && !form.value.scheduleSlotId) return showToast("该日程包含多个时段，请选择本次申请对应的时段");
  const files = fileList.value.map((f) => f.file).filter((f): f is File => !!f);
  submitting.value = true;
  try {
    await orgApi.mySchedule.submit(
      detail.value.id,
      {
        targetType: form.value.targetType,
        ...(form.value.scheduleSlotId && { scheduleSlotId: form.value.scheduleSlotId }),
        title: form.value.title || undefined,
        content: form.value.content || undefined,
        ...(form.value.point != null && { point: form.value.point }),
      },
      files
    );
    navigator.vibrate?.(20);
    showSubmit.value = false;
    showToast({ type: "success", message: "申请已提交，等待审核" });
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
        ? `审核通过后将按「${activeTpl.value.name}」${form.value.targetType === "done" ? "发放奖励" : "触发负奖励"}（${activeTpl.value.point} 分）`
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
    <van-nav-bar :title="detail?.title ?? '日程详情'" left-arrow fixed placeholder @click-left="router.back()" />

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
        :text="pendingSlotName ? `时段「${pendingSlotName}」的${pendingTypeText}审核中，审核完成后可提交其他时段` : '已有申请在审核中，请等待审核结果'"
      />
      <van-notice-bar v-else-if="openRequest" wrapable :scrollable="false" text="上一次申请被驳回，可重新提交申请" />

      <!-- 提交入口 -->
      <div v-if="detail.active && detail.status === 'pending'" class="submit-bar">
        <van-button round block type="primary" size="large" :disabled="openAwaiting" @click="openSubmit">
          {{ openAwaiting ? "申请审核中，请等待审核结果" : "提交申请" }}
        </van-button>
      </div>
      <div v-else-if="detail.status !== 'pending'" class="submit-hint">日程已结束（{{ STATUS[detail.status]?.text }}），无需再提交</div>

      <!-- 我的申请 -->
      <div v-if="detail.changeRequests?.length" class="m-card">
        <div class="card-title">我的申请</div>
        <div v-for="cr in detail.changeRequests" :key="cr.id" class="cr-row">
          <div class="cr-head">
            <van-tag :type="cr.status === 'open' ? 'warning' : cr.status === 'closed' && cr.statusNote ? 'danger' : 'success'">
              {{ cr.status === 'open' ? '审核中' : cr.statusNote ? '已驳回' : '已通过' }}
            </van-tag>
            <span class="cr-type">{{ cr.targetType === 'done' ? '完成申请' : cr.targetType === 'failed' ? '失败申请' : cr.targetType }}</span>
            <span v-if="cr.point != null" class="cr-point">{{ cr.point }} 分</span>
          </div>
          <div v-if="cr.title" class="cr-title">{{ cr.title }}</div>
          <div v-if="cr.content" class="cr-content">{{ cr.content }}</div>
          <div v-if="cr.statusNote" class="ev-note">驳回原因：{{ cr.statusNote }}</div>
          <div v-if="cr.attachments?.length" class="cr-atts">
            <van-image
              v-for="att in cr.attachments"
              :key="att.id"
              width="64"
              height="64"
              fit="cover"
              radius="6"
              :src="scheduleAttachmentUrl(att.id)"
              @click="previewAtt(att)"
            />
          </div>
        </div>
      </div>

      <!-- 事件时间线 -->
      <div class="m-card">
        <div class="card-title">动态</div>
        <div v-for="ev in detail.events" :key="ev.id" class="ev-row">
          <van-icon :name="eventIcon(ev)" class="ev-icon" :class="`ev-${ev.type}`" />
          <div class="ev-body">
            <div class="ev-title">{{ ev.title }}</div>
            <div v-if="ev.content" class="ev-content">{{ ev.content }}</div>
            <div class="ev-meta">
              <span v-if="ev.slots?.length">时段：{{ ev.slots.map((s) => s.name).join("、") }} · </span>
              <span>{{ fmt(ev.createdAt) }} · {{ ev.operatorName }}</span>
            </div>
            <div v-if="ev.statusNote" class="ev-note">{{ ev.statusNote }}</div>
          </div>
        </div>
      </div>
    </div>

    <!-- 提交申请面板 -->
    <van-popup v-model:show="showSubmit" position="bottom" round :style="{ maxHeight: '88vh' }" class="submit-popup">
      <div class="popup-title">提交申请</div>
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
            activeTpl
              ? `按「${activeTpl.name}」${form.targetType === "done" ? "发奖" : "罚分"} ${activeTpl.point} 分${activeTpl.minPoint != null || activeTpl.maxPoint != null ? `（管理员可调 ${activeTpl.minPoint ?? "无下限"}~${activeTpl.maxPoint ?? "无上限"}）` : ""}`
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
        <van-field v-if="allowCustomPoint" v-model.number="form.point" label="期望分值" type="digit" placeholder="留空按模板默认分值" />

        <!-- 附件 -->
        <div class="field-label">附件（最多 {{ Math.min(3, upLimits.maxCount) }} 张，单个 ≤{{ upLimits.maxSizeMb }}MB）</div>
        <van-uploader
          v-model:file-list="fileList"
          :max-count="Math.min(3, upLimits.maxCount)"
          :max-size="upLimits.maxSizeMb * 1024 * 1024"
          accept="image/*"
          :after-read="() => {}"
          @oversize="onOversize"
        />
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
.submit-bar { position: fixed; left: 12px; right: 12px; bottom: calc(12px + var(--safe-bottom)); z-index: 5; }
.submit-hint { text-align: center; font-size: 13px; color: #969799; padding: 10px 0; }
.ev-row { display: flex; gap: 10px; padding: 8px 0; }
.ev-icon { font-size: 18px; margin-top: 2px; color: #1989fa; }
.ev-icon.ev-edit { color: #1989fa; }
.ev-icon.ev-status { color: #07c160; }
.ev-title { font-size: 14px; color: #323233; font-weight: 500; }
.ev-content { font-size: 13px; color: #646566; margin-top: 2px; white-space: pre-wrap; }
.ev-meta { font-size: 11px; color: #c8c9cc; margin-top: 3px; }
.ev-note { font-size: 12px; color: #ee9c01; margin-top: 3px; }
.cr-row { padding: 8px 0; border-bottom: 1px solid #f2f3f5; }
.cr-row:last-child { border-bottom: none; }
.cr-head { display: flex; align-items: center; gap: 8px; }
.cr-type { font-size: 13px; color: #646566; }
.cr-point { margin-left: auto; font-size: 13px; color: #07c160; font-weight: 600; }
.cr-title { font-size: 14px; color: #323233; margin-top: 6px; font-weight: 500; }
.cr-content { font-size: 13px; color: #646566; margin-top: 2px; white-space: pre-wrap; }
.cr-atts { display: flex; gap: 8px; margin-top: 8px; }

.seg { display: flex; background: #f2f3f5; border-radius: 10px; padding: 4px; margin-bottom: 10px; }
.seg-item { flex: 1; text-align: center; padding: 10px 0; border-radius: 8px; font-size: 15px; color: #646566; display: flex; justify-content: center; gap: 4px; }
.seg-item.active { background: #fff; color: #1989fa; font-weight: 600; box-shadow: 0 1px 4px rgba(0,0,0,0.08); }
.tpl-hint { font-size: 12px; color: #969799; background: #f7f8fa; border-radius: 8px; padding: 8px 10px; margin-bottom: 10px; }
.field-label { font-size: 13px; color: #323233; margin: 10px 0 6px; }
.field-label.required::after { content: " *"; color: #ee0a24; }
.slot-picker { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 6px; }
.slot-chip { padding: 8px 14px; border-radius: 16px; background: #f2f3f5; font-size: 14px; color: #323233; border: 1px solid transparent; }
.slot-chip.selected { background: #e8f3ff; border-color: #1989fa; color: #1989fa; }
.slot-chip.off { opacity: 0.55; }
.slot-blocked { font-size: 11px; color: #ee9c01; margin-left: 2px; }
.slot-issued { font-size: 11px; color: #ee9c01; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 4px; color: #323233; }
.popup-body { padding: 4px 16px; overflow-y: auto; max-height: calc(88vh - 140px); }
.popup-foot { display: flex; gap: 12px; padding: 12px 16px calc(12px + var(--safe-bottom)); }
</style>
