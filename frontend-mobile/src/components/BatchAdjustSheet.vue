<script setup lang="ts">
/**
 * 批量恢复 / 批量修正弹层（组织积分流水）
 *
 * 单条「恢复流水」与「修正流水」都支持更正分值/模板/时段/日期/备注，批量场景此前只有统一原因。
 * 这里把单条能力平移到批量：
 * - mode=restore：恢复已归档流水，恢复原因必填；
 * - mode=correct：原地修正已计入的流水，修正说明选填，未改动的行自动跳过；
 * - 列表内每条可展开逐条调整，未改动字段不提交，保持原值（避免历史已归档模板被重新校验）；
 * - 提交时逐条调用单条 PATCH：事务、余额重算、restore/correct 留痕与单条完全一致；
 * - 部分失败只保留失败项，便于原地重试，成功的不会重复执行。
 */
import { computed, ref, watch } from "vue";
import { showToast } from "vant";
import { orgApi, type PointLog, type PointTemplate, type TimeSlot } from "@/api";
import PointField from "@app/components/PointField.vue";
import { fmtDate } from "@app/utils/datetime";

const props = defineProps<{
  show: boolean;
  /** restore = 归档→恢复；correct = 已计入流水的原地修正 */
  mode: "restore" | "correct";
  /** 待操作的流水（restore 传已归档，correct 传已计入） */
  logs: PointLog[];
  /** 可选积分模板（当前组织、未归档） */
  templates: PointTemplate[];
  /** 可选时段（当前组织、未归档） */
  slots: TimeSlot[];
}>();

const emit = defineEmits<{
  (e: "update:show", v: boolean): void;
  /** 已有流水操作成功（含部分失败后关闭）；父级据此清空勾选并刷新列表 */
  (e: "done"): void;
}>();

const isRestore = computed(() => props.mode === "restore");
const title = computed(() => (isRestore.value ? "批量恢复" : "批量修正"));
const subtitle = computed(() =>
  isRestore.value
    ? `已选 ${rows.value.length} 条 · 可逐条核对并更正分值 / 模板 / 时段 / 日期 / 备注`
    : `已选 ${rows.value.length} 条 · 逐条更正分值 / 模板 / 时段 / 日期 / 备注（未改动的行自动跳过）`
);
const reasonLabel = computed(() =>
  isRestore.value ? "恢复原因（必填，写入每条流水的备注与变动留痕）" : "修正说明（选填，写入变更留痕）"
);
const reasonPlaceholder = computed(() =>
  isRestore.value ? "说明恢复理由，如「原扣分误操作已更正」" : "说明修正理由，如「分值录入有误」"
);
const quickReasons = computed(() =>
  isRestore.value
    ? ["录入错误", "重复记录", "录入有误已更正", "测试数据"]
    : ["分值录入有误", "时段选错", "日期填错", "模板选错"]
);
const actionText = computed(() => (isRestore.value ? "恢复" : "修正"));

/** 一条待操作流水的可编辑副本 */
interface Row {
  log: PointLog;
  point: number;
  /** "" = 保持当前模板 */
  tplId: string;
  /** "" = 保持当前时段 */
  slotId: string;
  /** "" = 保持当前发生日期 */
  logDate: string;
  note: string;
  expanded: boolean;
  error: string;
}

const reason = ref("");
const rows = ref<Row[]>([]);
const submitting = ref(false);
/** 分批提交进度（后端单次上限 200 条） */
const submitted = ref(0);
const submitTotal = ref(0);
/** 本次是否已有成功操作（部分失败后关闭也要通知父级刷新） */
let changed = false;

const calShow = ref(false);
const calIndex = ref(-1);
const calMin = new Date(new Date().getFullYear() - 5, 0, 1);
const calMax = new Date(new Date().getFullYear() + 1, 11, 31);

function reset() {
  rows.value = props.logs.map((l) => ({
    log: l,
    point: l.point,
    tplId: "",
    slotId: "",
    logDate: l.logDate ? fmtDate(l.logDate) : "",
    note: l.note ?? "",
    expanded: false,
    error: "",
  }));
  reason.value = "";
  submitted.value = 0;
  submitTotal.value = 0;
  changed = false;
  calShow.value = false;
}

watch(
  () => props.show,
  (v) => {
    if (v) reset();
  }
);
// 弹层打开期间重新勾选后再次打开（父级每次传入新的选中数组），保证行数据与最新选中一致
watch(
  () => props.logs,
  () => {
    if (props.show) reset();
  }
);

function round2(n: number) {
  return Math.round(n * 100) / 100;
}

/** 本批操作后的净值变动（正负相加，便于确认没有选错） */
const totalPoint = computed(() =>
  round2(rows.value.reduce((s, r) => s + (Number.isFinite(r.point) ? r.point : 0), 0))
);

function memberName(l: PointLog) {
  return l.orgMember?.name ?? l.snapshot?.memberName ?? "未知成员";
}
function origTplName(l: PointLog) {
  return l.pointTemplate?.name ?? l.snapshot?.templateName ?? "无模板";
}
function origSlotName(l: PointLog) {
  return l.timeSlot?.name ?? l.snapshot?.timeSlotName ?? "无时段";
}
function tplRange(t: PointTemplate) {
  return t.minPoint == null && t.maxPoint == null ? `${t.point}` : `${t.minPoint ?? "−"}~${t.maxPoint ?? "+"}`;
}
function pad2(n: number) {
  return String(n).padStart(2, "0");
}

/** 只提交真正改动的字段；未改动保持原值 */
function overrides(r: Row): { point?: number; pointTemplateId?: string; timeSlotId?: string; note?: string; logDate?: string } {
  const o: { point?: number; pointTemplateId?: string; timeSlotId?: string; note?: string; logDate?: string } = {};
  if (r.point !== r.log.point) o.point = r.point;
  if (r.tplId && r.tplId !== (r.log.pointTemplate?.id ?? "")) o.pointTemplateId = r.tplId;
  if (r.slotId && r.slotId !== (r.log.timeSlot?.id ?? "")) o.timeSlotId = r.slotId;
  const note = r.note.trim();
  if (note && note !== (r.log.note ?? "")) o.note = note;
  const origDate = r.log.logDate ? fmtDate(r.log.logDate) : "";
  if (r.logDate && r.logDate !== origDate) o.logDate = r.logDate;
  return o;
}
function isAdjusted(r: Row) {
  return Object.keys(overrides(r)).length > 0;
}

/** 与单条恢复/后端一致的模板分值校验 */
function validate(r: Row): string {
  if (!Number.isFinite(r.point)) return "分值无效";
  if (r.tplId && r.tplId !== (r.log.pointTemplate?.id ?? "")) {
    const t = props.templates.find((x) => x.id === r.tplId);
    if (!t) return "积分模板不存在";
    if (t.minPoint == null && t.maxPoint == null) {
      if (r.point !== 0 && r.point !== t.point) return `模板「${t.name}」为固定分模板（${t.point} 分），分值需与之一致`;
    } else {
      if (t.minPoint != null && r.point < t.minPoint) return `分值低于模板「${t.name}」下限 ${t.minPoint}`;
      if (t.maxPoint != null && r.point > t.maxPoint) return `分值超过模板「${t.name}」上限 ${t.maxPoint}`;
    }
  }
  if (r.logDate && !/^\d{4}-\d{2}-\d{2}$/.test(r.logDate)) return "发生日期格式非法";
  return "";
}

function openCal(i: number) {
  calIndex.value = i;
  calShow.value = true;
}
function onCalConfirm(d: Date | Date[]) {
  const row = rows.value[calIndex.value];
  const day = d as Date;
  if (row) row.logDate = `${day.getFullYear()}-${pad2(day.getMonth() + 1)}-${pad2(day.getDate())}`;
  calShow.value = false;
}

function requestClose() {
  if (submitting.value) return;
  const had = changed;
  changed = false;
  emit("update:show", false);
  if (had) emit("done");
}

async function submit() {
  if (submitting.value) return;
  const r = reason.value.trim();
  if (isRestore.value && !r) return showToast("请填写恢复原因");
  if (!rows.value.length) return showToast(isRestore.value ? "没有可恢复的流水" : "没有可修正的流水");

  // 修正：跳过没有任何改动的行，避免“提交成功但什么都没变”
  const targets = isRestore.value ? rows.value : rows.value.filter((row) => isAdjusted(row));
  const skipped = rows.value.length - targets.length;
  if (!targets.length) return showToast("没有需要修正的内容");

  // 先整批校验，避免提交后才发现格式错误
  for (const row of targets) {
    row.error = validate(row);
    if (row.error) {
      row.expanded = true;
      return showToast(row.error);
    }
  }

  submitting.value = true;
  submitted.value = 0;
  submitTotal.value = targets.length;
  navigator.vibrate?.(8);
  try {
    // 后端单次上限 200 条：超大批量自动分批，避免整批失败
    const CHUNK = 200;
    const allResults: Array<{ id: string; ok: boolean; error?: string }> = [];
    let autoRestored = 0;
    for (let i = 0; i < targets.length; i += CHUNK) {
      const chunk = targets.slice(i, i + CHUNK);
      try {
        // 逐条独立事务；修正遇到并发归档会自动按恢复+更正处理
        const res = await orgApi.batchAdjustPointLogs({
          action: isRestore.value ? "restore" : "correct",
          ...(r ? { reason: r } : {}),
          items: chunk.map((row) => ({ id: row.log.id, ...overrides(row) })),
        });
        allResults.push(...res.results);
        autoRestored += res.autoRestored ?? 0;
      } catch (e) {
        const msg = e instanceof Error ? e.message : `${actionText.value}失败`;
        for (const row of chunk) allResults.push({ id: row.log.id, ok: false, error: msg });
      }
      submitted.value += chunk.length;
    }

    const resultById = new Map(allResults.map((x) => [x.id, x]));
    const failed = targets.filter((row) => !resultById.get(row.log.id)?.ok);
    for (const row of failed) {
      row.error = resultById.get(row.log.id)?.error || `${actionText.value}失败`;
    }
    changed = failed.length < targets.length;
    navigator.vibrate?.(15);

    if (!failed.length) {
      changed = false;
      emit("update:show", false);
      emit("done");
      const skipText = skipped ? `（${skipped} 条无改动已跳过）` : "";
      const restoreText = autoRestored ? `（${autoRestored} 条已归档流水自动恢复并修正）` : "";
      showToast({ type: "success", message: `已${actionText.value} ${targets.length} 条${skipText}${restoreText}` });
      return;
    }

    rows.value = failed;
    showToast({
      type: "warning",
      message: `成功 ${targets.length - failed.length} 条 · 失败 ${failed.length} 条，失败项已保留可重试`,
    });
  } catch (e) {
    showToast(e instanceof Error ? e.message : `${actionText.value}失败`);
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <van-popup
    :show="show"
    class="bs-popup"
    position="bottom"
    round
    :style="{ height: '92vh' }"
    :close-on-click-overlay="!submitting"
    @update:show="(v: boolean) => !v && requestClose()"
  >
    <div class="popup-title">{{ title }}</div>
    <div class="bs-sub">{{ subtitle }}</div>

    <div class="bs-body" :class="{ lock: submitting }">
      <div class="field-label">{{ reasonLabel }}</div>
      <van-field
        v-model="reason"
        type="textarea"
        rows="2"
        autosize
        maxlength="100"
        show-word-limit
        :placeholder="reasonPlaceholder"
      />
      <div class="quick-row">
        <span v-for="q in quickReasons" :key="q" class="quick-chip" @click="reason = q">{{ q }}</span>
      </div>

      <div class="bs-list">
        <div v-for="(r, i) in rows" :key="r.log.id" class="bs-card" :class="{ failed: !!r.error }">
          <div class="bs-head" @click="r.expanded = !r.expanded">
            <span class="bs-idx">{{ i + 1 }}</span>
            <div class="bs-main">
              <div class="bs-name">
                {{ memberName(r.log) }}
                <span v-if="isAdjusted(r)" class="bs-adj">已调整</span>
              </div>
              <div class="bs-meta">
                {{ origTplName(r.log) }} · {{ origSlotName(r.log) }} · {{ r.logDate || "无发生日期" }}
              </div>
              <div v-if="r.log.note" class="bs-note">{{ r.log.note }}</div>
              <div v-if="r.error" class="bs-err">{{ r.error }}</div>
            </div>
            <div class="bs-right">
              <span class="bs-pt" :class="{ minus: r.point < 0 }">{{ r.point > 0 ? "+" : "" }}{{ r.point }}</span>
              <van-icon :name="r.expanded ? 'arrow-up' : 'arrow-down'" size="14" color="#969799" />
            </div>
          </div>

          <div v-if="r.expanded" class="bs-edit">
            <div class="field-label">分值（正数加分，负数扣分，0 分仅记录）</div>
            <PointField
              :model-value="r.point"
              placeholder="正=加分 负=扣分"
              @update:model-value="(v: number | undefined) => (r.point = v ?? 0)"
            />

            <div class="field-label">积分模板</div>
            <div class="tpl-chips">
              <span class="tpl-chip" :class="{ on: !r.tplId }" @click="r.tplId = ''">保持当前</span>
              <span
                v-for="t in templates"
                :key="t.id"
                class="tpl-chip"
                :class="{ on: r.tplId === t.id }"
                @click="r.tplId = t.id"
              >
                {{ t.name }}<em>{{ tplRange(t) }}</em>
              </span>
            </div>

            <div class="field-label">时段</div>
            <div class="chips">
              <span class="chip" :class="{ on: !r.slotId }" @click="r.slotId = ''">保持当前</span>
              <span
                v-for="s in slots"
                :key="s.id"
                class="chip"
                :class="{ on: r.slotId === s.id }"
                @click="r.slotId = s.id"
              >
                {{ s.name }}
              </span>
            </div>

            <div class="field-label">发生日期</div>
            <van-field :model-value="r.logDate" readonly is-link placeholder="保持当前日期" @click="openCal(i)">
              <template #button>
                <van-icon v-if="r.logDate" name="clear" class="date-clear" @click.stop="r.logDate = ''" />
              </template>
            </van-field>

            <div class="field-label">备注（留空则保留原备注）</div>
            <van-field
              v-model="r.note"
              type="textarea"
              rows="2"
              autosize
              maxlength="200"
              show-word-limit
              placeholder="备注（将记入流水）"
            />
          </div>
        </div>
      </div>
    </div>

    <div class="bs-sum">
      将{{ actionText }} <b>{{ rows.length }}</b> 条 · 合计
      <b :class="{ minus: totalPoint < 0 }">{{ totalPoint > 0 ? "+" : "" }}{{ totalPoint }}</b> 分
    </div>

    <div class="bs-foot">
      <van-button block round plain :disabled="submitting" @click="requestClose">取消</van-button>
      <van-button block round :type="isRestore ? 'success' : 'primary'" :loading="submitting" :disabled="!rows.length" @click="submit">
        {{ submitting ? `提交中 ${submitted}/${submitTotal}` : `确认${actionText}（${rows.length}）` }}
      </van-button>
    </div>
  </van-popup>

  <van-calendar
    :show="calShow"
    type="single"
    :min-date="calMin"
    :max-date="calMax"
    :allow-same-day="true"
    title="选择发生日期"
    color="#1989fa"
    @confirm="onCalConfirm"
    @update:show="(v: boolean) => (calShow = v)"
  />
</template>

<style scoped>
.bs-popup {
  display: flex;
  flex-direction: column;
}
.popup-title {
  flex: none;
  text-align: center;
  font-weight: 600;
  padding: 16px 0 4px;
  color: #323233;
}
.bs-sub {
  flex: none;
  text-align: center;
  font-size: 12px;
  color: #969799;
  padding: 0 16px 10px;
}
.bs-body {
  flex: 1;
  overflow-y: auto;
  padding: 0 16px 8px;
}
.bs-body.lock {
  pointer-events: none;
  opacity: 0.65;
}
.field-label {
  margin: 12px 0 6px;
  font-size: 13px;
  color: #646566;
}
.quick-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 0 2px;
}
.quick-chip {
  padding: 5px 12px;
  border-radius: 14px;
  background: #f7f8fa;
  border: 1px solid #ebedf0;
  font-size: 12px;
  color: #323233;
}
.quick-chip:active {
  background: #e8f3ff;
  border-color: #1989fa;
  color: #1989fa;
}
.bs-list {
  margin-top: 8px;
}
.bs-card {
  border: 1px solid #ebedf0;
  border-radius: 12px;
  margin-bottom: 10px;
  overflow: hidden;
  background: #fff;
}
.bs-card.failed {
  border-color: #ee0a24;
}
.bs-head {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 12px;
}
.bs-idx {
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: #f2f3f5;
  color: #969799;
  font-size: 11px;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-top: 1px;
}
.bs-main {
  flex: 1;
  min-width: 0;
}
.bs-name {
  font-size: 14px;
  font-weight: 500;
  color: #323233;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.bs-adj {
  font-size: 10px;
  line-height: 15px;
  padding: 0 4px;
  border-radius: 4px;
  color: #1989fa;
  background: #e8f3ff;
}
.bs-meta {
  margin-top: 2px;
  font-size: 12px;
  color: #969799;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bs-note {
  margin-top: 2px;
  font-size: 12px;
  color: #c8c9cc;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bs-err {
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.4;
  color: #ee0a24;
}
.bs-right {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  flex: none;
}
.bs-pt {
  font-size: 15px;
  font-weight: 700;
  color: #07c160;
}
.bs-pt.minus {
  color: #ee0a24;
}
.bs-edit {
  padding: 0 12px 12px;
  border-top: 1px dashed #ebedf0;
}
.date-clear {
  color: #c8c9cc;
  font-size: 16px;
}
.tpl-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}
.tpl-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid #dcdee0;
  border-radius: 8px;
  padding: 6px 10px;
  font-size: 13px;
  color: #323233;
}
.tpl-chip.on {
  border-color: #1989fa;
  color: #1989fa;
  background: #e8f3ff;
}
.tpl-chip em {
  font-style: normal;
  color: #969799;
  margin-left: 4px;
  font-size: 12px;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.chip {
  padding: 7px 13px;
  border-radius: 16px;
  background: #fff;
  border: 1px solid #ebedf0;
  font-size: 13px;
  color: #323233;
}
.chip.on {
  border-color: #1989fa;
  color: #1989fa;
  background: #e8f3ff;
}
.bs-sum {
  flex: none;
  text-align: center;
  font-size: 12px;
  color: #646566;
  padding: 8px 16px 0;
}
.bs-sum b {
  color: #07c160;
  font-size: 13px;
}
.bs-sum b.minus {
  color: #ee0a24;
}
.bs-foot {
  flex: none;
  display: flex;
  gap: 12px;
  padding: 10px 16px calc(12px + max(var(--app-kb), var(--safe-bottom)));
}
</style>
