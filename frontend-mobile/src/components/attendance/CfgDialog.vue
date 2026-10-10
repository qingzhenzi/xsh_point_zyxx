<script setup lang="ts">
import { computed, ref } from "vue";
import { useOrgCtx } from "@app/stores/orgctx";
import { attendanceApi, type AttendanceSlot, type AttendanceSetting } from "@/api";
import { showToast } from "vant";

/** 考勤配置弹层（管理）：模式/工作日/阈值/补登/时段/原因必填/默认积分模板 */
const emit = defineEmits<{ saved: [setting: AttendanceSetting] }>();

const ctx = useOrgCtx();

const show = ref(false);
const slots = ref<AttendanceSlot[]>([]);
const templates = ref<{ id: string; name: string; point: number; minPoint: number | null; maxPoint: number | null }[]>([]);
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
const DAY_CHIPS = [
  { v: 1, t: "一" }, { v: 2, t: "二" }, { v: 3, t: "三" }, { v: 4, t: "四" },
  { v: 5, t: "五" }, { v: 6, t: "六" }, { v: 0, t: "日" },
];
/** 模板列：加分在前扣分在后（与审核弹窗一致） */
const tplColumns = computed(() => {
  const isDeduct = (t: { point: number; maxPoint: number | null }) => (t.maxPoint != null ? t.maxPoint < 0 : t.point < 0);
  const mk = (t: { id: string; name: string; point: number; minPoint: number | null; maxPoint: number | null }) => ({
    text: `${isDeduct(t) ? "【扣分】" : "【加分】"}${t.name}（${t.point}分${t.minPoint != null || t.maxPoint != null ? "可调" : ""}）`,
    value: t.id,
  });
  return [...templates.value.filter((t) => !isDeduct(t)).map(mk), ...templates.value.filter(isDeduct).map(mk)];
});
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
/** 配置用的时段/模板（打开时若未加载，从全员记录接口补拉——管理者必有权） */
async function ensureData() {
  if (!ctx.orgId) return;
  try {
    const data = await attendanceApi.records(ctx.orgId, { date: new Date().toISOString().slice(0, 10) });
    if (data.slots?.length) slots.value = data.slots;
    if (data.pointTemplates?.length) templates.value = data.pointTemplates;
  } catch {
    /* 拉取失败不阻断配置 */
  }
}
async function open(current: AttendanceSetting | null, currentSlots: AttendanceSlot[]) {
  const s = current;
  slots.value = currentSlots;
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
  show.value = true;
  await ensureData();
}
function toggleSlot(id: string) {
  const i = cfgForm.value.slotIds.indexOf(id);
  if (i >= 0) cfgForm.value.slotIds.splice(i, 1);
  else cfgForm.value.slotIds.push(id);
}
async function saveCfg() {
  if (cfgForm.value.enabled && !cfgForm.value.useTimeSlots && !cfgForm.value.workdays.length) return showToast("至少选择一个工作日");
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
    showToast({ type: "success", message: "配置已保存" });
    show.value = false;
    emit("saved", s);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    cfgSaving.value = false;
  }
}
defineExpose({ open });
</script>

<template>
  <van-popup :show="show" position="bottom" round :style="{ height: '80vh' }" @update:show="(v: boolean) => !v && (show = false)">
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
  <!-- 配置：默认模板选择器（完成/未完成共用） -->
  <van-popup :show="showCfgTplPicker" position="bottom" round>
    <van-picker
      :columns="cfgTplColumns"
      :default-index="Math.max(0, cfgTplColumns.findIndex((c) => c.value === (cfgTplMode === 'out' ? cfgForm.outTemplateId : cfgForm.outQuestionedTemplateId)))"
      @confirm="onCfgTplConfirm"
      @cancel="showCfgTplPicker = false"
    />
  </van-popup>
</template>

<style src="./dialogs.css"></style>
