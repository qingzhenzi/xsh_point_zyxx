<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useOrgCtx } from "@app/stores/orgctx";
import { attendanceApi, type AttendanceRecord, type AttendanceSetting } from "@/api";
import { showConfirmDialog, showToast } from "vant";
import { dateLabel, hm, REVIEW_TEXT, REVIEW_TARGET_TAG, makeupAt, makeupText } from "./shared";

/** 考勤审核弹窗（单条 / 批量）：结论、针对哪次打卡、积分模板与分值 */
const props = defineProps<{ setting: AttendanceSetting | null; today: string }>();
const emit = defineEmits<{ success: [] }>();

const ctx = useOrgCtx();

const show = ref(false);
const reviewRecord = ref<AttendanceRecord | null>(null);
/** 批量模式：reviewRecord 为空，勾选的待审核记录 id 列表 */
const reviewBatchIds = ref<string[] | null>(null);
/** 批量选中中仍在上班中（未打下班）的记录数：审核后端会自动补下班 */
const reviewBatchOnduty = ref(0);
const reviewBatchCount = computed(() => reviewBatchIds.value?.length ?? 0);
const reviewTargetType = ref<"done" | "questioned">("done");
/** 审核针对的打卡：in 上班 / out 下班；默认下班（发分场景） */
const reviewTarget = ref<"in" | "out">("out");
const reviewTemplateId = ref("");
const reviewPoint = ref<number>();
/** 业务发生日期（选填；空 = 考勤日期） */
const reviewLogDate = ref("");
const showReviewCal = ref(false);
const reviewCalMin = new Date(new Date().getFullYear() - 5, 0, 1);
const reviewCalMax = new Date(new Date().getFullYear() + 1, 11, 31);
function onReviewDateConfirm(d: Date | Date[]) {
  const x = d as Date;
  reviewLogDate.value = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  showReviewCal.value = false;
}
const reviewContent = ref("");
const reviewSaving = ref(false);
const templates = ref<{ id: string; name: string; point: number; minPoint: number | null; maxPoint: number | null }[]>([]);
const showTplPicker = ref(false);
/** 模板列：加分在前扣分在后，前缀标注方便找扣分模板 */
const tplColumns = computed(() => {
  const isDeduct = (t: { point: number; maxPoint: number | null }) => (t.maxPoint != null ? t.maxPoint < 0 : t.point < 0);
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
  const want = reviewTargetType.value === "done" ? props.setting?.outTemplateId : props.setting?.outQuestionedTemplateId;
  reviewTemplateId.value = want && templates.value.some((t) => t.id === want) ? want : "";
  reviewPoint.value = undefined;
  reviewLogDate.value = "";
});

async function ensureTemplates() {
  if (templates.value.length || !ctx.orgId) return;
  try {
    const data = await attendanceApi.records(ctx.orgId, { date: props.today });
    templates.value = data.pointTemplates ?? [];
  } catch {
    /* 无权限或失败：审核时提示 */
  }
}

async function open(r: AttendanceRecord) {
  reviewRecord.value = r;
  reviewBatchIds.value = null;
  reviewTargetType.value = "done";
  reviewTarget.value = "out";
  reviewContent.value = "";
  reviewPoint.value = undefined;
  reviewLogDate.value = "";
  show.value = true;
  await ensureTemplates();
  // 模板默认取配置的「默认下班积分模板」；未配置则留空由审核人选择
  const defTpl = templates.value.find((t) => t.id === props.setting?.outTemplateId);
  reviewTemplateId.value = defTpl ? defTpl.id : "";
  reviewPoint.value = undefined;
  reviewLogDate.value = "";
}

/** 批量审核（全员记录批量模式）：同一结论/模板应用到所有勾选的待审核记录 */
async function openBatch(items: AttendanceRecord[]) {
  if (!items.length) return showToast("请先勾选待审核记录");
  reviewRecord.value = null;
  reviewBatchIds.value = items.map((r) => r.id!);
  // 仍在上班中（未打下班）的记录数：审核结论落定后端会自动补下班（时间=审核时刻）
  reviewBatchOnduty.value = items.filter((r) => r.clockInAt && !r.clockOutAt).length;
  reviewTargetType.value = "done";
  reviewContent.value = "";
  reviewPoint.value = undefined;
  reviewLogDate.value = "";
  reviewTemplateId.value = "";
  show.value = true;
  await ensureTemplates();
  if (templates.value.length) {
    reviewTemplateId.value = templates.value[0].id;
    reviewPoint.value = undefined;
  reviewLogDate.value = "";
  }
}

function onTplConfirm({ selectedOptions }: { selectedOptions: { value: string | number }[] }) {
  reviewTemplateId.value = String(selectedOptions[0]?.value ?? "");
  reviewPoint.value = undefined;
  reviewLogDate.value = "";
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
  const onduty = batch ? reviewBatchOnduty.value : r && r.clockInAt && !r.clockOutAt ? 1 : 0;
  const ondutyText = onduty ? `\n其中 ${onduty} 条仍在上班中，审核后自动标记下班（时间=审核时刻）` : "";
  const scopeText = batch ? "" : ` · ${REVIEW_TARGET_TAG[reviewTarget.value]?.text ?? ""}`;
  const pointText = reviewWillIssue.value ? `（${t?.name ?? ""}${reviewPoint.value != null ? ` ${reviewPoint.value}分` : ""}）` : "（不发分）";
  try {
    await showConfirmDialog({
      title: batch ? `确认批量审核（${batch!.length} 条）` : "确认审核",
      message: batch
        ? `将按同一结论批量审核 ${batch!.length} 条记录\n标记「${REVIEW_TEXT[reviewTargetType.value]}」${pointText}${ondutyText}\n单条失败不影响其余`
        : `标记「${REVIEW_TEXT[reviewTargetType.value]}」${scopeText}${pointText}${reviewWillIssue.value ? "\n发放积分并写入流水" : "\n不产生积分流水"}${ondutyText}`,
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
        ...(reviewLogDate.value && { logDate: reviewLogDate.value }),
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
        ...(reviewLogDate.value && { logDate: reviewLogDate.value }),
        ...(reviewContent.value.trim() && { content: reviewContent.value.trim() }),
      });
      showToast({ type: "success", message: "审核已提交" });
    }
    show.value = false;
    emit("success");
  } catch (e) {
    showToast(e instanceof Error ? e.message : "审核失败");
  } finally {
    reviewSaving.value = false;
  }
}

defineExpose({ open, openBatch });
</script>

<template>
  <van-popup :show="show" position="bottom" round :style="{ height: '72vh' }" @update:show="(v: boolean) => !v && (show = false)">
    <div class="popup-title">{{ reviewBatchCount ? `批量考勤审核（${reviewBatchCount} 条）` : "考勤审核" }}</div>
    <div class="popup-body" v-if="reviewRecord || reviewBatchCount">
      <div class="rv-target" v-if="reviewRecord">
        <b>{{ reviewRecord.orgMember?.name ?? "成员" }}</b>
        <span>{{ dateLabel(reviewRecord.date) }}<template v-if="reviewRecord.slotName"> · {{ reviewRecord.slotName }}</template></span>
        <span>{{ hm(reviewRecord.clockInAt) }} ~ {{ hm(reviewRecord.clockOutAt) }}</span>
        <van-tag v-if="makeupAt(reviewRecord)" type="warning" plain>补卡</van-tag>
      </div>
      <div v-if="reviewRecord && makeupAt(reviewRecord)" class="makeup-hint">⚠ 该记录为补卡：{{ makeupText(reviewRecord) }}，请核实实际出勤后再审核</div>
      <div v-else-if="!reviewRecord" class="rv-target">
        <b>已选 {{ reviewBatchCount }} 条待审核记录</b>
        <span>按同一结论与模板逐条审核</span>
      </div>
      <div v-if="reviewRecord ? (reviewRecord.clockInAt && !reviewRecord.clockOutAt) : reviewBatchOnduty > 0" class="onduty-hint">
        ⚠ {{ reviewRecord ? "该成员仍在上班中" : `其中 ${reviewBatchOnduty} 条仍在上班中` }}：审核结论落定后将自动标记下班（下班时间 = 审核时刻，事件流留痕）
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
          <van-cell v-if="reviewWillIssue" is-link title="发生日期" :value="reviewLogDate || '选填，不填按考勤日期'" @click="showReviewCal = true">
            <template #right-icon>
              <van-icon v-if="reviewLogDate" name="clear" class="date-clear" @click.stop="reviewLogDate = ''" />
            </template>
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

<style src="./dialogs.css"></style>
