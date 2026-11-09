<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showImagePreview, showToast } from "vant";
import { orgApi, type Schedule, type ScheduleAttachment, type ScheduleChangeRequest, type ScheduleEvent } from "@/api";
const scheduleAttachmentUrlOf = (id: string, download = false) => orgApi.scheduleAttachmentUrl(id, download);
import { useAuthStore } from "@/stores/auth";
import { useOrgCtx } from "@app/stores/orgctx";
import { fmtDateTime } from "@app/utils/datetime";
import { useSafeBack } from "@app/composables/navigation";
import PointField from "@app/components/PointField.vue";
import { useLatest, withRefresh } from "@app/composables/latest";
import { createResume, hydrateList, saveList, trackSync } from "@app/utils/dataCache";

const onBack = useSafeBack();

const router = useRouter();
const auth = useAuthStore();
const ctx = useOrgCtx();
/** 竞态守卫：快速切「待审/已审」tab 时旧响应丢弃 */
const L = useLatest();

const tab = ref<"open" | "closed">("open");
const items = ref<ScheduleChangeRequest[]>([]);
const page = ref(1);
const pageSize = 15;
const total = ref(0);
const loading = ref(false);
const finished = ref(false);
const refreshing = ref(false);

/** 缓存兕底（按 tab 分 key）：冷启动/切 tab 先渲染缓存，后台拉最新 */
const hadCache = ref(false);
/** 进度重放（缓冲式）：重拉数据先攒缓冲不碰列表，补齐到缓存原进度后一次性覆盖，避免先缩回第一页的闪烁 */
const resume = createResume<ScheduleChangeRequest>();
/** 挂载/切 tab 首拉标志：区分缓存重拉（保持重放）与用户下拉刷新（放弃重放直接覆盖） */
let resumeBoot = false;
function hydrateTab() {
  resume.abort();
  hadCache.value = ctx.orgId
    ? hydrateList(`rvw:${ctx.orgId}:${tab.value}`, { list: items, total, finished, page })
    : false;
  if (hadCache.value) resume.start(page.value);
}/** 挂载/切 tab 的首拉：保持重放 */
function bootLoad() {
  resumeBoot = true;
  loadPage(true);
  resumeBoot = false;
}

async function loadPage(reset = false) {
  const orgId = ctx.orgId;
  if (!orgId) return;
  const s = L.begin();
  if (reset) {
    if (!resumeBoot) resume.abort(); // 用户下拉刷新：放弃重放缓冲，直接覆盖模式
    page.value = 1;
    finished.value = false;
  }
  loading.value = true;
  try {
    const data = await trackSync(() =>
      orgApi.scheduleRequest.list(orgId, {
        page: page.value,
        pageSize,
        status: tab.value,
        active: "true",
      })
    );
    if (!L.is(s)) return; // 快速切「待审/已审」tab 时旧响应丢弃
    total.value = data.total;
    if (resume.active) {
      const r = resume.push(data.list, data.total, pageSize, page.value);
      finished.value = r.finished;
      page.value = r.page;
      if (r.go) {
        saveList(`rvw:${orgId}:${tab.value}`, r.list, total.value, false, r.page);
        void loadPage();
        return;
      }
      items.value = resume.take(); // 一次性覆盖
    } else {
      items.value = reset ? data.list : [...items.value, ...data.list];
      if (items.value.length >= data.total || data.list.length < pageSize) finished.value = true;
      else page.value += 1;
    }
    saveList(`rvw:${orgId}:${tab.value}`, items.value, total.value, finished.value, page.value);
    hadCache.value = false;
  } catch (e) {
    resume.abort(); // 重放失败：保留原列表（缓存数据）
    if (L.is(s) && !hadCache.value) showToast(e instanceof Error ? e.message : "加载失败");
    if (L.is(s)) finished.value = true;
  } finally {
    if (L.is(s)) {
      loading.value = false;
      refreshing.value = false;
    }
  }
}

function switchTab(t: "open" | "closed") {
  tab.value = t;
  hydrateTab();
  bootLoad();
}

function onRefresh() {
  navigator.vibrate?.(10);
  void withRefresh(refreshing, () => loadPage(true));
}

onMounted(() => {
  hydrateTab();
  bootLoad();
});

/* ---------- 展示 ---------- */
const putEvent = (cr: ScheduleChangeRequest) => cr.events.find((e) => e.getActive == null) ?? cr.events[0];
const reviewEvent = (cr: ScheduleChangeRequest) => cr.events.filter((e) => e.getActive != null).pop();

function slotName(cr: ScheduleChangeRequest) {
  const ev = putEvent(cr);
  return ev?.scheduleSlot?.timeSlot?.name ?? cr.schedule?.timeSlot?.name ?? "";
}

/** 申请整体状态：open=待审核；closed 按最后一条审核结论 */
function crStatus(cr: ScheduleChangeRequest): { text: string; type: "success" | "danger" | "warning" | "default" } {
  if (cr.status === "open") return { text: "待审核", type: "warning" };
  const g = reviewEvent(cr)?.getActive;
  if (g === "done") return { text: "已通过", type: "success" };
  if (g === "failed") return { text: "已驳回", type: "danger" };
  if (g === "close") return { text: "已关闭", type: "default" };
  return { text: "已结束", type: "default" };
}

/** 附件集合（提交事件上） */
const attachmentsOf = (cr: ScheduleChangeRequest) => putEvent(cr)?.attachments ?? [];

function fmt(iso: string) {
  return fmtDateTime(iso);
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
/** 业务发生日期（选填；空 = 提交日） */
const reviewLogDate = ref("");
const showReviewCal = ref(false);
const reviewCalMin = new Date(new Date().getFullYear() - 5, 0, 1);
const reviewCalMax = new Date(new Date().getFullYear() + 1, 11, 31);
function onReviewDateConfirm(d: Date | Date[]) {
  const x = d as Date;
  reviewLogDate.value = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  showReviewCal.value = false;
}
const reviewing = ref(false);

function openReview(cr: ScheduleChangeRequest, mode: "done" | "failed") {
  reviewTarget.value = cr;
  reviewMode.value = mode;
  reviewPoint.value = mode === "done" ? (putEvent(cr)?.point ?? undefined) : undefined;
  reviewContent.value = "";
  reviewLogDate.value = "";
}

const reviewTip = computed(() => {
  if (!reviewTarget.value) return "";
  if (reviewMode.value === "done")
    return "通过后日程将置为已完成，并按模板发放奖励（可调整分值）";
  return "驳回后日程保持待处理，成员可重新提交（需填写原因）";
});

/** 审核确认框内的申请摘要（成员/类型/时段/期望分值/标题/说明） */
const reviewSummary = computed(() => {
  const cr = reviewTarget.value;
  if (!cr) return [];
  const ev = putEvent(cr);
  const rows: [string, string][] = [
    ["成员", cr.schedule?.orgMember?.name ?? cr.schedule?.orgUser?.name ?? "—"],
    ["类型", ev?.putActive === "done" ? "完成申请" : "失败申请"],
  ];
  if (slotName(cr)) rows.push(["时段", slotName(cr)]);
  if (ev?.point != null) rows.push(["期望分值", `${ev.point} 分`]);
  if (ev?.title) rows.push(["标题", ev.title]);
  if (ev?.content) rows.push(["说明", ev.content]);
  return rows;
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
      ...(reviewMode.value === "done" && reviewLogDate.value && { logDate: reviewLogDate.value }),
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

/* ---------- 日程详情弹层（点击卡片打开；对齐桌面 OrgSchedule 审核行 → 详情） ---------- */
const STATUS_TEXT: Record<string, string> = { pending: "待完成", done: "已完成", failed: "已失败", error: "异常" };
const EVT_TEXT: Record<string, string> = { create: "创建", edit: "编辑", status: "状态变更", task: "定时触发" };
const detail = ref<Schedule | null>(null);
const detailCr = ref<ScheduleChangeRequest | null>(null);
const detailLoading = ref(false);

async function openDetail(cr: ScheduleChangeRequest) {
  detailCr.value = cr;
  detail.value = (cr.schedule as Schedule) ?? null;
  detailLoading.value = true;
  try {
    const d = await orgApi.schedule.detail(cr.scheduleId);
    if (detailCr.value?.id === cr.id) detail.value = d;
  } catch {
    /* 拉取失败时保留列表数据展示 */
  } finally {
    detailLoading.value = false;
  }
}

function closeDetail() {
  detail.value = null;
  detailCr.value = null;
}

const detailSlots = computed(() => {
  const s = detail.value;
  if (!s) return [];
  return s.slots?.length ? s.slots.map((x) => x.timeSlot).filter(Boolean) : s.timeSlot ? [s.timeSlot] : [];
});

function fmtAttSize(n: number) {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)}KB`;
  return `${n}B`;
}

function downloadAtt(att: ScheduleAttachment) {
  const a = document.createElement("a");
  a.href = scheduleAttachmentUrlOf(att.id, true);
  a.click();
}

/** 详情弹层内直接审核：关闭详情、打开审核确认框 */
function reviewFromDetail(mode: "done" | "failed") {
  const cr = detailCr.value;
  if (!cr || cr.status !== "open") return;
  closeDetail();
  openReview(cr, mode);
}
</script>

<template>
  <div>
    <van-nav-bar title="申请审核" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack" />

    <div class="tab-chips">
      <van-badge :content="tab === 'open' ? total : undefined" max="99">
        <van-tag size="large" :type="tab === 'open' ? 'primary' : 'default'" class="chip" @click="switchTab('open')">待审核</van-tag>
      </van-badge>
      <van-tag size="large" :type="tab === 'closed' ? 'primary' : 'default'" class="chip" @click="switchTab('closed')">已处理</van-tag>
    </div>

    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <van-list v-model:loading="loading" :finished="finished" finished-text="没有更多了" @update:loading="(v: boolean) => v && !refreshing && loadPage()">
        <van-swipe-cell v-for="cr in items" :key="cr.id" :before-close="beforeClose">
          <div class="m-card req-card" @click="openDetail(cr)">
            <div class="req-head">
              <span class="req-member">{{ cr.schedule?.orgMember?.name ?? cr.schedule?.orgUser?.name ?? "成员" }}</span>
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
                @click.stop="previewAtt(att)"
              />
            </div>

            <!-- 显式操作（左滑也可） -->
            <div v-if="cr.status === 'open'" class="req-actions">
              <span class="req-hint">点击卡片查看日程详情</span>
              <van-button size="small" round type="success" plain @click.stop="onSwipeClick(cr, 'done')">通过</van-button>
              <van-button size="small" round type="danger" plain @click.stop="onSwipeClick(cr, 'failed')">驳回</van-button>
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

    <!-- 日程详情弹层 -->
    <van-popup :show="!!detailCr" position="bottom" round :style="{ height: '88vh' }" @update:show="(v: boolean) => !v && closeDetail()">
      <div class="popup-title">日程详情</div>
      <div class="detail-scroll">
        <van-loading v-if="detailLoading && !detail?.events" class="pg-pad" vertical>加载中…</van-loading>
        <template v-if="detail">
          <van-cell-group inset>
            <van-cell title="标题" :value="detail.title" />
            <van-cell title="成员" :value="detail.orgMember?.name ?? detail.snapshot?.memberName ?? '—'" />
            <van-cell title="状态" :value="STATUS_TEXT[detail.status] ?? detail.status" />
            <van-cell v-if="detail.content" title="说明" :label="detail.content" />
            <van-cell v-if="detail.expireTime" title="截止" :value="new Date(detail.expireTime).toLocaleString()" />
            <van-cell v-if="!detail.active" title="归档原因" :value="detail.archiveReason || '—'" />
          </van-cell-group>
          <div class="form-sec">时段</div>
          <div class="chips">
            <span v-for="sl in detailSlots" :key="sl!.id" class="chip">{{ sl!.name }}<template v-if="sl!.startTime"> {{ sl!.startTime }}~{{ sl!.endTime ?? '' }}</template></span>
            <span v-if="!detailSlots.length" class="chip-empty">无时段</span>
          </div>
          <div class="form-sec">事件记录（{{ detail.events?.length ?? 0 }}）</div>
          <van-cell-group inset>
            <van-cell v-for="ev in detail.events ?? []" :key="ev.id">
              <template #title>
                <div class="ev-title">
                  <van-tag plain type="primary">{{ EVT_TEXT[ev.type] ?? ev.type }}</van-tag>
                  <span>{{ ev.title || STATUS_TEXT[ev.status] || ev.status }}</span>
                </div>
              </template>
              <template #label>
                <div>{{ new Date(ev.createdAt).toLocaleString() }}</div>
                <div v-if="ev.statusNote" class="ev-note">{{ ev.statusNote }}</div>
                <div v-if="ev.slots?.length" class="ev-note">时段：{{ ev.slots.map((x) => x.name).join("、") }}</div>
              </template>
            </van-cell>
            <van-empty v-if="!detail.events?.length" description="暂无事件" :image-size="50" />
          </van-cell-group>
          <div class="form-sec">状态申请（{{ detail.changeRequests?.length ?? 0 }}）</div>
          <template v-for="cr in detail.changeRequests ?? []" :key="cr.id">
            <van-cell-group inset>
              <van-cell :title="`申请 #${cr.id.slice(0, 6)}`" :value="crStatus(cr).text">
                <template #title>
                  <div class="ev-title">
                    <van-tag :type="crStatus(cr).type">{{ crStatus(cr).text }}</van-tag>
                    <span>申请 #{{ cr.id.slice(0, 6) }}</span>
                  </div>
                </template>
                <template #label>
                  <div>{{ new Date(cr.createdAt).toLocaleString() }}</div>
                </template>
              </van-cell>
              <van-cell v-for="ev in cr.events" :key="ev.id">
                <template #title>
                  <div class="ev-title">
                    <van-tag v-if="ev.getActive == null" plain type="primary">提交</van-tag>
                    <van-tag v-else :type="ev.getActive === 'done' ? 'success' : ev.getActive === 'failed' ? 'danger' : 'default'">
                      {{ ev.getActive === "done" ? "已通过" : ev.getActive === "failed" ? "已驳回" : "已关闭" }}
                    </van-tag>
                    <span>{{ ev.submitterName ?? "成员" }} 主张「{{ ev.putActive === "done" ? "完成" : "失败" }}」</span>
                  </div>
                </template>
                <template #label>
                  <div v-if="ev.scheduleSlot?.timeSlot?.name" class="ev-note">提交时段：{{ ev.scheduleSlot.timeSlot.name }}</div>
                  <div v-if="ev.title">{{ ev.title }}</div>
                  <div v-if="ev.content">{{ ev.content }}</div>
                  <div v-if="ev.point != null" class="ev-note">期望：{{ ev.point }} 分</div>
                  <div v-if="ev.reviewContent" class="ev-note">审核意见：{{ ev.reviewContent }}</div>
                  <div v-if="ev.issuedPoint != null" class="ev-note">实发：{{ ev.issuedPoint }} 分</div>
                  <div v-if="ev.attachments?.length" class="att-box">
                    <div v-for="att in ev.attachments" :key="att.id" class="att-row" @click="previewAtt(att)">
                      <van-icon :name="att.mimeType.startsWith('image/') ? 'photo-o' : 'description-o'" size="16" color="#1989fa" />
                      <span class="att-name">{{ att.fileName }}</span>
                      <span class="att-size">{{ fmtAttSize(att.fileSize) }}</span>
                      <van-icon name="down" size="14" color="#969799" @click.stop="downloadAtt(att)" />
                    </div>
                  </div>
                </template>
              </van-cell>
            </van-cell-group>
          </template>
          <van-empty v-if="!detail.changeRequests?.length" description="暂无状态申请" :image-size="50" />
          <div style="height: 12px" />
        </template>
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="closeDetail">关闭</van-button>
        <template v-if="detailCr?.status === 'open'">
          <van-button block round type="success" @click="reviewFromDetail('done')">通过</van-button>
          <van-button block round type="danger" @click="reviewFromDetail('failed')">驳回</van-button>
        </template>
      </div>
    </van-popup>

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
        <!-- 申请摘要：成员/类型/时段/期望分值/标题/说明 -->
        <div class="review-summary">
          <div v-for="[k, v] in reviewSummary" :key="k" class="rs-row">
            <span class="rs-k">{{ k }}</span>
            <span class="rs-v">{{ v }}</span>
          </div>
        </div>
        <div v-if="reviewMode === 'done'" class="review-point">
          <PointField
            v-model="reviewPoint"
            optional
            label="发放分值"
            placeholder="留空按模板默认分值"
          />
        </div>
        <div v-if="reviewMode === 'done'" class="review-point">
          <van-field :model-value="reviewLogDate" readonly is-link label="发生日期" placeholder="选填，不填按提交日" @click="showReviewCal = true">
            <template #button>
              <van-icon v-if="reviewLogDate" name="clear" class="date-clear" @click.stop="reviewLogDate = ''" />
            </template>
          </van-field>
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
  <!-- 发生日期选择（项目统一 van-calendar） -->
  <van-calendar
    :show="showReviewCal"
    type="single"
    :min-date="reviewCalMin"
    :max-date="reviewCalMax"
    :allow-same-day="true"
    title="选择发生日期"
    color="#1989fa"
    @confirm="onReviewDateConfirm"
    @update:show="(v: boolean) => (showReviewCal = v)"
  />
</template>

<style scoped>
.date-clear { color: #c8c9cc; font-size: 16px; }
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
.req-actions { margin-top: 10px; padding-top: 8px; border-top: 1px solid #f2f3f5; display: flex; align-items: center; gap: 8px; }
.req-actions .van-button { margin-left: auto; }
.req-actions .van-button + .van-button { margin-left: 0; }
.req-hint { font-size: 11px; color: #c8c9cc; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.detail-scroll { overflow-y: auto; max-height: calc(88vh - 150px); padding-bottom: 8px; }
.pg-pad { padding: 24px 0; }
.form-sec { font-size: 13px; font-weight: 600; color: #646566; padding: 14px 18px 8px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 16px 10px; }
.chip { padding: 5px 12px; border-radius: 14px; background: #f2f3f5; font-size: 12px; color: #323233; }
.chip-empty { font-size: 12px; color: #c8c9cc; }
.ev-title { display: flex; align-items: center; gap: 6px; }
.att-box { margin-top: 4px; }
.att-row { display: flex; align-items: center; gap: 6px; padding: 5px 0; border-top: 1px dashed #f2f3f5; }
.att-name { flex: 1; font-size: 12px; color: #323233; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.att-size { font-size: 11px; color: #c8c9cc; }
.popup-foot { display: flex; gap: 10px; padding: 12px 16px calc(12px + max(var(--app-kb), var(--safe-bottom))); }
.swipe-btns { display: flex; height: 100%; }
.swipe-btn { height: 100% !important; }
.ev-note { font-size: 12px; color: #ee9c01; margin-top: 3px; }
.review-body { padding: 8px 4px 16px; }
.review-tip { font-size: 12px; color: #969799; background: #f7f8fa; border-radius: 8px; margin: 0 16px 10px; padding: 8px 10px; }
.review-summary { margin: 0 16px 10px; border: 1px solid #f2f3f5; border-radius: 8px; overflow: hidden; }
.rs-row { display: flex; gap: 10px; padding: 6px 10px; font-size: 13px; }
.rs-row + .rs-row { border-top: 1px dashed #f2f3f5; }
.rs-k { color: #969799; flex-shrink: 0; }
.rs-v { color: #323233; word-break: break-all; white-space: pre-wrap; }
</style>
