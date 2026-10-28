<script setup lang="ts">
/**
 * 积分审核（移动端；权限点 org.point.review 授权后入口可见）
 * - 待审：滑动快捷通过/驳回；点卡片进审核弹层（完整信息 + 分值调整 + 意见）
 * - 已审：历史记录（结论 / 审核人 / 意见）
 */
import { computed, reactive, ref } from "vue";
import { showConfirmDialog, showImagePreview, showToast } from "vant";
import { useOrgCtx } from "@app/stores/orgctx";
import { useSafeBack, usePopupBack } from "@app/composables/navigation";
import { withRefresh } from "@app/composables/latest";
import { pointRequestApi, orgApi, type PointRequest, type PointTemplate } from "@/api";
import { createResume, hydrateList, saveList, trackSync } from "@app/utils/dataCache";

const onBack = useSafeBack("/profile");
const ctx = useOrgCtx();

const activeTab = ref<"pending" | "reviewed">("pending");

/** 缓存兕底（按 tab 分 key）：冷启动/切 tab 先渲染缓存，后台拉最新替换 */
const hadCache = ref(false);
/** 进度重放（缓冲式）：重拉数据先攒缓冲不碰列表，补齐到缓存原进度后一次性覆盖，避免先缩回第一页的闪烁 */
const resume = createResume<PointRequest>();
/** 挂载/切 tab 首拉标志：区分缓存重拉（保持重放）与用户主动刷新（放弃重放直接覆盖） */
let resumeBoot = false;
function hydrateTab() {
  resume.abort();
  hadCache.value = ctx.orgId
    ? hydrateList(`prv:${ctx.orgId}:${activeTab.value}`, { list: rows, finished, page })
    : false;
  if (hadCache.value) resume.start(page.value); // 缓存真实进度页码
}
/** 挂载/切 tab 首拉：保持重放（缓冲式覆盖，不缩水） */
function bootResetAndLoad() {
  resumeBoot = true;
  resetAndLoad(true);
  resumeBoot = false;
}

const STATUS_TEXT: Record<string, string> = { open: "受理中", approved: "已通过", rejected: "已驳回", cancelled: "已撤销" };
const STATUS_TAG: Record<string, string> = { approved: "success", rejected: "danger" };

/* ---------- 列表（待审 / 已审共用分页状态，切 tab 重置） ---------- */
const rows = ref<PointRequest[]>([]);
const page = ref(1);
const loading = ref(false);
const finished = ref(false);
const refreshing = ref(false);

/** 请求序号：切 tab/下拉刷新/分页/审核后刷新可能并发，仅最新一次生效（旧响应丢弃，避免把已审记录串进待审列表） */
let loadSeq = 0;
const loadError = ref(false);
async function loadPage() {
  const orgId = ctx.orgId;
  if (!orgId) return;
  const seq = ++loadSeq;
  const tab = activeTab.value; // 捕获发起时的 tab：切 tab 后旧响应直接丢弃
  try {
    const fetcher = tab === "pending" ? pointRequestApi.pending : pointRequestApi.reviewed;
    const data = await trackSync(() => fetcher(orgId, { page: page.value, pageSize: 20 }));
    if (seq !== loadSeq) return;
    loadError.value = false;
    if (resume.active) {
      // 缓冲式重放：补齐到原进度前不触碰列表，避免先缩到一页再逐页增长的闪烁
      const r = resume.push(data.list, data.total, 20, page.value);
      finished.value = r.finished;
      page.value = r.page;
      if (r.go) {
        saveList(`prv:${orgId}:${tab}`, r.list, data.total, false, r.page);
        void loadPage();
        return;
      }
      rows.value = resume.take(); // 一次性覆盖
    } else {
      rows.value = page.value === 1 ? data.list : [...rows.value, ...data.list];
      finished.value = rows.value.length >= data.total;
      page.value += 1;
      saveList(`prv:${orgId}:${tab}`, rows.value, data.total, finished.value, page.value);
    }
    hadCache.value = false;
  } catch (e) {
    if (seq !== loadSeq) return;
    resume.abort(); // 重放失败：保留原列表（缓存数据）
    loadError.value = true;
    if (!hadCache.value) showToast((e as Error)?.message || "加载失败，请下拉重试");
    finished.value = true;
  } finally {
    if (seq === loadSeq) {
      loading.value = false;
      refreshing.value = false;
    }
  }
}

function resetAndLoad(keepResume = false) {
  if (!keepResume) resume.abort(); // 审核后/下拉刷新等用户主动操作：放弃重放，直接覆盖模式
  page.value = 1;
  finished.value = false;
  // 缓冲式重放且当前 tab 有缓存：保留列表等待一次性覆盖；否则清空（避免残留旧 tab 数据）
  if (!keepResume || !hadCache.value) rows.value = [];
  loading.value = true;
  loadPage();
}

function onRefresh() {
  navigator.vibrate?.(10);
  void withRefresh(refreshing, () => resetAndLoad());
}

function switchTab(name: string | number) {
  activeTab.value = name === "reviewed" ? "reviewed" : "pending";
  hydrateTab();
  bootResetAndLoad();
}

hydrateTab();
bootResetAndLoad();

/* ---------- 快捷通过（滑动 / 按钮） ---------- */
async function quickApprove(row: PointRequest) {
  try {
    await showConfirmDialog({ title: "通过申请", message: `通过「${row.orgMember?.name ?? ""}」的 ${row.point} 分申请并发放积分？` });
  } catch {
    return;
  }
  try {
    const res = await pointRequestApi.review(row.id, { result: "approved" });
    showToast(`已通过并发放 ${res.issuedPoint ?? row.point} 分`);
    resetAndLoad();
  } catch (e) {
    showToast((e as Error)?.message || "操作失败");
  }
}

/* ---------- 审核弹层（详情 + 分值调整 + 意见） ---------- */
const showReview = ref(false);
usePopupBack(showReview);
const cur = ref<PointRequest | null>(null);
/** 审核详情（含附件完整信息） */
const detail = ref<PointRequest | null>(null);
const reviewForm = reactive({ point: 0, reviewContent: "" });
const REVIEWING = ref(false);

/** 当前申请的模板约束（审核弹层里重新拉模板列表按 id 匹配） */
const curTpl = computed(() => templates.value.find((t) => t.id === detail.value?.pointTemplateId) ?? null);
const stepMin = computed(() => (curTpl.value ? (curTpl.value.minPoint ?? curTpl.value.maxPoint ?? curTpl.value.point) : -99999));
const stepMax = computed(() => (curTpl.value ? (curTpl.value.maxPoint ?? curTpl.value.minPoint ?? curTpl.value.point) : 100000));
const fixedTpl = computed(() => !!curTpl.value && curTpl.value.minPoint == null && curTpl.value.maxPoint == null);
const canAdjust = computed(() => !fixedTpl.value && !!curTpl.value);

const templates = ref<PointTemplate[]>([]);
orgApi.listTemplates(ctx.orgId!, { page: 1, pageSize: 100, active: true }).then((d) => (templates.value = d.list)).catch(() => {});

/** 常用驳回理由（一键填入意见） */
const REJECT_PRESETS = ["材料不足，请补充", "事由不清晰，请说明", "不符合积分规则", "分值超出工作内容"];

async function openReview(row: PointRequest) {
  cur.value = row;
  reviewForm.point = row.point;
  reviewForm.reviewContent = "";
  showReview.value = true;
  // 拉完整详情（附件 + 提交人）
  try {
    detail.value = await pointRequestApi.detail(row.id);
  } catch {
    detail.value = row;
  }
}

function applyPreset(p: string) {
  reviewForm.reviewContent = reviewForm.reviewContent ? `${reviewForm.reviewContent}；${p}` : p;
}

function previewImages() {
  const urls = (detail.value ?? cur.value)?.attachments.filter((a) => a.mimeType.startsWith("image/")).map((a) => pointRequestApi.attachmentUrl(a.id)) ?? [];
  if (urls.length) showImagePreview(urls);
  else showToast("暂无可预览的图片附件");
}

/** 非图片附件：强制下载 */
function downloadAtt(a: { id: string; mimeType: string }) {
  window.open(pointRequestApi.attachmentUrl(a.id, true), "_blank");
}

async function doReview(result: "approved" | "rejected") {
  if (!cur.value) return;
  if (result === "rejected" && !reviewForm.reviewContent.trim()) return showToast("驳回请填写审核意见");
  REVIEWING.value = true;
  try {
    const res = await pointRequestApi.review(cur.value.id, {
      result,
      ...(result === "approved" ? { point: reviewForm.point } : {}),
      reviewContent: reviewForm.reviewContent.trim() || undefined,
    });
    showToast(result === "approved" ? `已通过并发放 ${res.issuedPoint ?? reviewForm.point} 分` : "已驳回");
    showReview.value = false;
    resetAndLoad();
  } catch (e) {
    showToast((e as Error)?.message || "操作失败");
  } finally {
    REVIEWING.value = false;
  }
}
</script>

<template>
  <div class="page">
    <van-nav-bar title="积分审核" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack" />
    <van-tabs :active="activeTab" @change="switchTab" sticky>
      <van-tab title="待审" name="pending" />
      <van-tab title="已审" name="reviewed" />
    </van-tabs>

    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <van-list v-model:loading="loading" :finished="finished" finished-text="没有更多了" @update:loading="(v: boolean) => v && loadPage()">
        <van-empty
          v-if="!rows.length && finished"
          :description="loadError ? '加载失败，请下拉重试' : activeTab === 'pending' ? '暂无待审申请' : '暂无已审记录'"
        />
        <van-swipe-cell v-for="r in rows" :key="r.id" :disabled="r.status !== 'open' || activeTab !== 'pending'">
          <div class="req-card" @click="activeTab === 'pending' && openReview(r)">
            <div class="req-head">
              <div class="req-title">
                <span class="req-member">{{ r.orgMember?.name ?? "成员" }}</span>
                <van-tag :type="(STATUS_TAG[r.status] as 'success' | 'danger' | 'warning' | 'default')" plain>
                  {{ r.status === "open" ? "待审核" : STATUS_TEXT[r.status] }}
                </van-tag>
              </div>
              <div class="req-point">{{ r.point > 0 ? "+" : "" }}{{ r.point }} 分</div>
            </div>
            <div class="req-meta">
              {{ r.pointTemplate?.name ? `模板「${r.pointTemplate.name}」` : "自定义申请" }}
              <template v-if="activeTab === 'pending' && r.submitter"> · 提交人 {{ r.submitter.name }}</template>
              <template v-if="activeTab === 'reviewed' && r.reviewer"> · 审核人 {{ r.reviewer.name }}</template>
            </div>
            <div v-if="r.content" class="req-content">{{ r.content }}</div>
            <div v-if="r.reviewContent" class="req-review" :class="{ bad: r.status === 'rejected' }">审核意见：{{ r.reviewContent }}</div>
            <div v-if="r.issuedPoint != null && r.issuedPoint !== r.point" class="req-review">实际发放 {{ r.issuedPoint }} 分</div>
            <div class="req-foot">
              <span class="req-time">{{ (r.createdAt || "").slice(0, 16).replace("T", " ") }}</span>
              <span v-if="r.attachments?.length" class="req-att"><van-icon name="description-o" /> 附件 {{ r.attachments.length }}</span>
            </div>
          </div>
          <template #right>
            <van-button square type="success" text="通过" class="swipe-btn" @click.stop="quickApprove(r)" />
            <van-button square type="danger" text="驳回" class="swipe-btn" @click.stop="openReview(r)" />
          </template>
        </van-swipe-cell>
      </van-list>
    </van-pull-refresh>

    <!-- 审核弹层 -->
    <van-popup :show="showReview" position="bottom" round :style="{ maxHeight: '92vh' }" class="review-popup" @update:show="(v: boolean) => (showReview = v)">
      <div class="popup-head">
        <span class="popup-title">审核申请</span>
        <van-icon name="cross" size="20" @click="showReview = false" />
      </div>
      <div class="popup-body">
        <div class="d-row"><span class="d-label">积分对象</span><span class="d-value strong">{{ detail?.orgMember?.name ?? cur?.orgMember?.name }}</span></div>
        <div v-if="detail?.submitter" class="d-row"><span class="d-label">提交人</span><span class="d-value">{{ detail.submitter.name }}</span></div>
        <div class="d-row"><span class="d-label">模板</span><span class="d-value">{{ detail?.pointTemplate?.name ? `「${detail.pointTemplate.name}」` : "自定义申请" }}</span></div>
        <div class="d-row"><span class="d-label">申请分值</span><span class="d-value strong">{{ cur?.point }} 分</span></div>
        <div class="d-row"><span class="d-label">申请时间</span><span class="d-value">{{ (cur?.createdAt || "").slice(0, 16).replace("T", " ") }}</span></div>
        <div class="d-content">{{ detail?.content || "（未填写事由）" }}</div>

        <div v-if="detail?.attachments?.length" class="att-box">
          <div class="field-label">附件（{{ detail.attachments.length }}）</div>
          <div class="att-list">
            <span v-for="a in detail.attachments" :key="a.id" class="att-chip" @click="a.mimeType.startsWith('image/') ? previewImages() : downloadAtt(a)">
              <van-icon :name="a.mimeType.startsWith('image/') ? 'photo-o' : 'description-o'" /> {{ a.fileName.length > 12 ? a.fileName.slice(0, 12) + "…" : a.fileName }}
            </span>
          </div>
        </div>

        <!-- 分值调整 -->
        <div class="field-label">实际发放分值{{ canAdjust ? "（可调整，负数即扣分）" : "" }}</div>
        <van-stepper v-model="reviewForm.point" :min="stepMin" :max="stepMax" :disabled="fixedTpl" input-width="72px" button-size="30px" />
        <div v-if="fixedTpl" class="field-hint">固定分模板，分值不可调整</div>

        <!-- 审核意见 -->
        <div class="field-label">审核意见（驳回必填）</div>
        <van-field v-model="reviewForm.reviewContent" type="textarea" rows="2" autosize maxlength="500" placeholder="通过可写说明；驳回请说明原因" />
        <div class="preset-chips">
          <span v-for="p in REJECT_PRESETS" :key="p" class="tpl-chip" @click="applyPreset(p)">{{ p }}</span>
        </div>
      </div>
      <div class="popup-foot two">
        <van-button block round plain type="danger" :loading="REVIEWING" @click="doReview('rejected')">驳回</van-button>
        <van-button block round type="primary" :loading="REVIEWING" @click="doReview('approved')">通过并发放</van-button>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.page {
  min-height: 100vh;
  min-height: 100dvh;
  background: #f7f8fa;
  padding-bottom: 40px;
}
.req-card { margin: 12px 16px 0; background: #fff; border-radius: 10px; padding: 14px; }
.req-head { display: flex; justify-content: space-between; align-items: center; }
.req-title { display: flex; align-items: center; gap: 8px; }
.req-member { font-weight: 600; font-size: 15px; }
.req-point { font-weight: 700; color: #ee0a24; font-size: 16px; }
.req-meta { margin-top: 6px; font-size: 12px; color: #969799; }
.req-content { margin-top: 6px; font-size: 13px; color: #323233; white-space: pre-wrap; word-break: break-all; }
.req-review { margin-top: 6px; font-size: 12px; color: #07c160; background: #f0fff4; border-radius: 6px; padding: 6px 8px; }
.req-review.bad { color: #ee0a24; background: #fff1f0; }
.req-foot { margin-top: 10px; display: flex; align-items: center; gap: 12px; }
.req-time { font-size: 12px; color: #c8c9cc; flex: 1; }
.req-att { font-size: 12px; color: #1989fa; }
.swipe-btn { height: 100%; }
.review-popup { display: flex; flex-direction: column; }
.popup-head { display: flex; justify-content: space-between; align-items: center; padding: 16px 20px; }
.popup-title { font-weight: 600; font-size: 16px; }
.popup-body { overflow-y: auto; padding: 0 16px 12px; flex: 1; }
.popup-foot { padding: 10px 16px calc(10px + env(safe-area-inset-bottom)); display: flex; gap: 12px; }
.popup-foot.two :deep(.van-button) { flex: 1; }
.d-row { display: flex; padding: 4px 0; font-size: 13px; }
.d-label { width: 76px; color: #969799; flex-shrink: 0; }
.d-value { color: #323233; }
.d-value.strong { font-weight: 600; }
.d-content { margin: 8px 0; padding: 10px; background: #f7f8fa; border-radius: 8px; font-size: 13px; color: #323233; white-space: pre-wrap; word-break: break-all; }
.field-label { margin: 12px 0 6px; font-size: 13px; color: #646566; }
.field-hint { margin-top: 4px; font-size: 12px; color: #969799; }
.att-box { margin-top: 4px; }
.att-list { display: flex; flex-wrap: wrap; gap: 8px; }
.att-chip { display: inline-flex; align-items: center; gap: 4px; border: 1px solid #dcdee0; border-radius: 8px; padding: 5px 8px; font-size: 12px; color: #1989fa; }
.preset-chips { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.tpl-chip { border: 1px solid #dcdee0; border-radius: 8px; padding: 5px 9px; font-size: 12px; color: #646566; }
</style>
