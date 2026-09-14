<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showImagePreview, showToast } from "vant";
import { orgApi, type ScheduleChangeRequest } from "@/api";
const scheduleAttachmentUrlOf = (id: string, download = false) => orgApi.scheduleAttachmentUrl(id, download);
import { useAuthStore } from "@/stores/auth";
import { useOrgCtx } from "@app/stores/orgctx";

const router = useRouter();
const auth = useAuthStore();
const ctx = useOrgCtx();

const tab = ref<"open" | "closed">("open");
const items = ref<ScheduleChangeRequest[]>([]);
const page = ref(1);
const pageSize = 15;
const total = ref(0);
const loading = ref(false);
const finished = ref(false);
const refreshing = ref(false);

async function loadPage(reset = false) {
  if (!ctx.orgId) return;
  if (reset) {
    page.value = 1;
    finished.value = false;
  }
  loading.value = true;
  try {
    const data = await orgApi.scheduleRequest.list(ctx.orgId, {
      page: page.value,
      pageSize,
      status: tab.value,
      active: "true",
    });
    total.value = data.total;
    items.value = reset ? data.list : [...items.value, ...data.list];
    if (items.value.length >= data.total || data.list.length < pageSize) finished.value = true;
    else page.value += 1;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
    finished.value = true;
  } finally {
    loading.value = false;
    refreshing.value = false;
  }
}

function switchTab(t: "open" | "closed") {
  tab.value = t;
  loadPage(true);
}

function onRefresh() {
  loadPage(true);
  navigator.vibrate?.(10);
}

onMounted(() => loadPage(true));

/* ---------- 展示 ---------- */
const putEvent = (cr: ScheduleChangeRequest) => cr.events.find((e) => e.getActive == null) ?? cr.events[0];
const reviewEvent = (cr: ScheduleChangeRequest) => cr.events.filter((e) => e.getActive != null).pop();

function slotName(cr: ScheduleChangeRequest) {
  const ev = putEvent(cr);
  return ev?.scheduleSlot?.timeSlot?.name ?? cr.schedule?.timeSlot?.name ?? "";
}

/** 附件集合（提交事件上） */
const attachmentsOf = (cr: ScheduleChangeRequest) => putEvent(cr)?.attachments ?? [];

function fmt(iso: string) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function previewAtt(att: { id: string; mimeType: string }) {
  if (att.mimeType.startsWith("image/")) showImagePreview([scheduleAttachmentUrlOf(att.id)]);
  else window.open(scheduleAttachmentUrlOf(att.id, true));
}

/* ---------- 审核 ---------- */
const reviewTarget = ref<ScheduleChangeRequest | null>(null);
const reviewMode = ref<"done" | "failed">("done");
const reviewPoint = ref<number | undefined>(undefined);
const reviewContent = ref("");
const reviewing = ref(false);

function openReview(cr: ScheduleChangeRequest, mode: "done" | "failed") {
  reviewTarget.value = cr;
  reviewMode.value = mode;
  reviewPoint.value = mode === "done" ? (putEvent(cr)?.point ?? undefined) : undefined;
  reviewContent.value = "";
}

const reviewTip = computed(() => {
  if (!reviewTarget.value) return "";
  if (reviewMode.value === "done")
    return "通过后日程将置为已完成，并按模板发放奖励（可调整分值）";
  return "驳回后日程保持待处理，成员可重新提交（需填写原因）";
});

async function confirmReview() {
  const cr = reviewTarget.value;
  if (!cr) return;
  if (reviewMode.value === "failed" && !reviewContent.value.trim()) return showToast("请填写驳回原因");
  reviewing.value = true;
  try {
    const r = await orgApi.scheduleRequest.review(cr.id, {
      result: reviewMode.value,
      ...(reviewMode.value === "done" && reviewPoint.value != null && { point: reviewPoint.value }),
      ...(reviewContent.value.trim() && { content: reviewContent.value.trim() }),
    });
    navigator.vibrate?.(20);
    showToast({
      type: "success",
      message: r.issuedPoint != null ? `已通过，发放 ${r.issuedPoint} 分` : "已处理",
    });
    reviewTarget.value = null;
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "审核失败");
  } finally {
    reviewing.value = false;
  }
}

const beforeClose = ({ position }: { position: string }) => {
  // 点击右侧操作区：不自动关闭（由按钮 click 弹审核框）；点击卡片区域：复位
  return position !== "right";
};

// 快捷滑动操作
function onSwipeClick(cr: ScheduleChangeRequest, mode: "done" | "failed") {
  openReview(cr, mode);
}
</script>

<template>
  <div>
    <van-nav-bar title="申请审核" left-arrow fixed placeholder @click-left="router.back()" />

    <div class="tab-chips">
      <van-badge :content="tab === 'open' ? total : undefined" max="99">
        <van-tag size="large" :type="tab === 'open' ? 'primary' : 'default'" class="chip" @click="switchTab('open')">待审核</van-tag>
      </van-badge>
      <van-tag size="large" :type="tab === 'closed' ? 'primary' : 'default'" class="chip" @click="switchTab('closed')">已处理</van-tag>
    </div>

    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <van-list v-model:loading="loading" :finished="finished" finished-text="没有更多了" @update:loading="(v: boolean) => v && !refreshing && loadPage()">
        <van-swipe-cell v-for="cr in items" :key="cr.id" :before-close="beforeClose">
          <div class="m-card req-card">
            <div class="req-head">
              <span class="req-member">{{ cr.schedule?.orgUser?.name ?? "成员" }}</span>
              <van-tag :type="cr.status === 'open' ? 'warning' : reviewEvent(cr)?.getActive === 'done' ? 'success' : 'danger'">
                {{ cr.status === "open" ? "待审核" : reviewEvent(cr)?.getActive === "done" ? "已通过" : reviewEvent(cr)?.getActive === "failed" ? "已驳回" : "已关闭" }}
              </van-tag>
              <span class="req-time">{{ fmt(cr.createdAt) }}</span>
            </div>
            <div class="req-schedule">{{ cr.schedule?.title ?? "（日程已删除）" }}</div>
            <div class="req-claim">
              <van-tag plain :type="putEvent(cr)?.putActive === 'done' ? 'success' : 'danger'">
                {{ putEvent(cr)?.putActive === "done" ? "完成" : "失败" }}
              </van-tag>
              <span v-if="slotName(cr)" class="req-slot">{{ slotName(cr) }}</span>
              <span v-if="putEvent(cr)?.point != null" class="req-point">期望 {{ putEvent(cr)!.point }} 分</span>
            </div>
            <div v-if="putEvent(cr)?.title" class="req-title">{{ putEvent(cr)!.title }}</div>
            <div v-if="putEvent(cr)?.content" class="req-content">{{ putEvent(cr)!.content }}</div>

            <!-- 已处理信息 -->
            <div v-if="cr.status === 'closed'" class="req-review">
              <span v-if="reviewEvent(cr)?.issuedPoint != null">实发 {{ reviewEvent(cr)!.issuedPoint }} 分 · </span>
              <span>{{ reviewEvent(cr)?.reviewerName }} · {{ fmt(reviewEvent(cr)!.createdAt) }}</span>
            </div>
            <div v-if="reviewEvent(cr)?.reviewContent" class="ev-note">{{ reviewEvent(cr)!.reviewContent }}</div>

            <!-- 附件 -->
            <div v-if="attachmentsOf(cr).length" class="req-atts">
              <van-image
                v-for="att in attachmentsOf(cr)"
                :key="att.id"
                width="60"
                height="60"
                fit="cover"
                radius="6"
                :src="scheduleAttachmentUrlOf(att.id)"
                @click="previewAtt(att)"
              />
            </div>
          </div>

          <template #right>
            <div v-if="cr.status === 'open'" class="swipe-btns">
              <van-button square type="success" text="通过" class="swipe-btn" @click="onSwipeClick(cr, 'done')" />
              <van-button square type="danger" text="驳回" class="swipe-btn" @click="onSwipeClick(cr, 'failed')" />
            </div>
          </template>
        </van-swipe-cell>
        <van-empty v-if="finished && !items.length" :description="tab === 'open' ? '没有待审核的申请 🎉' : '暂无已处理申请'" />
      </van-list>
    </van-pull-refresh>

    <!-- 审核确认 -->
    <van-dialog
      :show="!!reviewTarget"
      :title="reviewMode === 'done' ? '通过申请' : '驳回申请'"
      show-cancel-button
      :confirm-button-text="reviewMode === 'done' ? '确认通过' : '确认驳回'"
      :confirm-button-color="reviewMode === 'done' ? '#07c160' : '#ee0a24'"
      :before-close="async (action: string) => { if (action === 'confirm') { await confirmReview(); return !reviewTarget; } return true; }"
      @cancel="reviewTarget = null"
    >
      <div class="review-body">
        <div class="review-tip">{{ reviewTip }}</div>
        <div v-if="reviewMode === 'done'" class="review-point">
          <van-field
            v-model.number="reviewPoint"
            label="发放分值"
            type="number"
            placeholder="留空按模板默认分值"
          />
        </div>
        <van-field
          v-model="reviewContent"
          :label="reviewMode === 'failed' ? '驳回原因' : '审核说明'"
          type="textarea"
          rows="2"
          autosize
          :placeholder="reviewMode === 'failed' ? '必填，将展示给成员' : '选填'"
        />
      </div>
    </van-dialog>
  </div>
</template>

<style scoped>
.tab-chips { display: flex; gap: 12px; align-items: center; padding: 10px 12px 2px; }
.chip { padding: 6px 16px; border-radius: 14px; cursor: pointer; }
.req-card { position: relative; }
.req-head { display: flex; align-items: center; gap: 8px; }
.req-member { font-size: 15px; font-weight: 600; color: #323233; }
.req-time { margin-left: auto; font-size: 11px; color: #c8c9cc; }
.req-schedule { margin-top: 6px; font-size: 14px; color: #646566; }
.req-claim { margin-top: 6px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.req-slot { font-size: 12px; color: #1989fa; }
.req-point { font-size: 12px; color: #07c160; }
.req-title { margin-top: 6px; font-size: 13px; color: #323233; font-weight: 500; }
.req-content { margin-top: 4px; font-size: 13px; color: #969799; white-space: pre-wrap; }
.req-review { margin-top: 6px; font-size: 12px; color: #969799; }
.req-atts { display: flex; gap: 8px; margin-top: 8px; }
.swipe-btns { display: flex; height: 100%; }
.swipe-btn { height: 100% !important; }
.ev-note { font-size: 12px; color: #ee9c01; margin-top: 3px; }
.review-body { padding: 8px 4px 16px; }
.review-tip { font-size: 12px; color: #969799; background: #f7f8fa; border-radius: 8px; margin: 0 16px 10px; padding: 8px 10px; }
</style>
