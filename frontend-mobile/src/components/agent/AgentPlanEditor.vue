<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type {
  AgentMember,
  AgentPlan,
  AgentSlot,
  AgentTemplate,
  AttendanceClockPlan,
  PointEntry,
  ScheduleBatchPlan,
  ScheduleSubmitPlan,
  PointAdjustPlan,
} from "@app/agent/types";

/**
 * AI 操作方案的「二次编辑」弹层。
 *
 * 模型只产出草案，用户在执行前常常要改：分值、备注、成员、模板、时段、完成/失败。
 * 这里用真实上下文（成员/模板/时段，来自 loadAgentContext 的只读接口）做选择器，
 * 改完只更新草案，仍然要用户点「确认执行」才写库。
 */
const props = defineProps<{
  show: boolean;
  plan: AgentPlan;
  members: AgentMember[];
  templates: AgentTemplate[];
  slots: AgentSlot[];
}>();

const emit = defineEmits<{
  (e: "update:show", v: boolean): void;
  (e: "save", plan: AgentPlan): void;
}>();

const MAX_NOTE = 200;

type Draft = {
  entries: PointEntry[];
  note: string;
  templateId: string;
  slotId: string;
  targetType: "done" | "failed";
  pointText: string;
  action: "in" | "out";
  date: string;
  members: { memberId: string; memberName: string }[];
  items: { scheduleId: string; scheduleTitle: string; targetType: "done" | "failed"; slotId: string; note: string; pointText: string }[];
};

const draft = ref<Draft>({ entries: [], note: "", templateId: "", slotId: "", targetType: "done", pointText: "", action: "in", date: "", members: [], items: [] });
const memberPickIndex = ref(-1);
const memberSearch = ref("");
const showMemberPick = ref(false);
const showTplPick = ref(false);
const showSlotPick = ref(false);
const slotPickTarget = ref<"plan" | number>("plan");
const editing = computed(
  () =>
    props.plan.kind === "point.adjust" ||
    props.plan.kind === "attendance.clock" ||
    props.plan.kind === "schedule.submit" ||
    props.plan.kind === "schedule.batchSubmit"
);

/** 分值输入草稿（字符串），避免输入 "0." 时被数字回写吃掉小数点 */
const pointDrafts = ref<Record<number, string>>({});

function clonePlan(): Draft {
  const p = props.plan;
  if (p.kind === "point.adjust") {
    return {
      entries: p.entries.map((e) => ({ ...e })),
      note: p.note ?? "",
      templateId: p.template?.id ?? "",
      slotId: p.slot?.id ?? "",
      targetType: "done",
      pointText: "",
      action: "in",
      date: "",
      members: [],
      items: [],
    };
  }
  if (p.kind === "schedule.submit") {
    return {
      entries: [],
      note: p.note ?? "",
      templateId: "",
      slotId: p.slot?.id ?? "",
      targetType: p.targetType,
      pointText: p.point != null ? String(p.point) : "",
      action: "in",
      date: "",
      members: [],
      items: [],
    };
  }
  if (p.kind === "attendance.clock") {
    return {
      entries: [],
      note: p.note ?? "",
      templateId: "",
      slotId: p.slot?.id ?? "",
      targetType: "done",
      pointText: "",
      action: p.action,
      date: p.date ?? "",
      members: p.entries.map((e) => ({ memberId: e.memberId, memberName: e.memberName })),
      items: [],
    };
  }
  if (p.kind === "schedule.batchSubmit") {
    return {
      entries: [],
      note: "",
      templateId: "",
      slotId: "",
      targetType: "done",
      pointText: "",
      action: "in",
      date: "",
      members: [],
      items: p.items.map((x) => ({
        scheduleId: x.scheduleId,
        scheduleTitle: x.scheduleTitle,
        targetType: x.targetType,
        slotId: x.slot?.id ?? "",
        note: x.note ?? "",
        pointText: x.point != null ? String(x.point) : "",
      })),
    };
  }
  return draft.value;
}

watch(
  () => props.show,
  (v) => {
    if (v) {
      draft.value = clonePlan();
      pointDrafts.value = {};
      memberSearch.value = "";
      showMemberPick.value = false;
      showTplPick.value = false;
      showSlotPick.value = false;
      slotPickTarget.value = "plan";
    }
  },
  { immediate: true }
);

const filteredMembers = computed(() => {
  const q = memberSearch.value.trim();
  if (!q) return props.members;
  return props.members.filter((m) => m.name.includes(q));
});

const tplColumns = computed(() => [
  { text: "不使用模板", value: "" },
  ...props.templates.map((t) => ({
    text: `${t.minPoint != null || t.maxPoint != null ? "【可调】" : "【固定】"}${t.name}（${t.point}分）`,
    value: t.id,
  })),
]);

const slotColumns = computed(() => [
  { text: "不指定时段", value: "" },
  ...props.slots.map((s) => ({ text: s.name, value: s.id })),
]);

const slotPickTitle = computed(() => "选择时段");
/** 当前选择器指向的时段 id：字符串 = 方案级（积分/代打卡共用），数字 = 批量日程某一条 */
function targetSlotId(): string {
  const t = slotPickTarget.value;
  return t === "plan" ? draft.value.slotId : (draft.value.items[Number(t)]?.slotId ?? "");
}

const tplText = computed(() => props.templates.find((t) => t.id === draft.value.templateId)?.name ?? "不使用模板");
const slotText = computed(() => {
  const id = targetSlotId();
  if (!id) return "不指定时段";
  return props.slots.find((s) => s.id === id)?.name ?? "不指定时段";
});

function openMemberPick(i: number) {
  memberPickIndex.value = i;
  memberSearch.value = "";
  showMemberPick.value = true;
}

function pickMember(m: AgentMember) {
  const i = memberPickIndex.value;
  if (props.plan.kind === "attendance.clock") {
    const row = draft.value.members[i];
    if (row) {
      row.memberId = m.id;
      row.memberName = m.name;
    }
  } else {
    const entry = draft.value.entries[i];
    if (entry) {
      entry.memberId = m.id;
      entry.memberName = m.name;
      entry.confidence = 1;
    }
  }
  showMemberPick.value = false;
}

function addMember() {
  if (props.plan.kind === "attendance.clock") {
    draft.value.members.push({ memberId: "", memberName: "" });
    openMemberPick(draft.value.members.length - 1);
    return;
  }
  pointDrafts.value = {};
  draft.value.entries.push({ memberId: "", memberName: "", point: 1, confidence: 1 });
  openMemberPick(draft.value.entries.length - 1);
}

function removeEntry(i: number) {
  if (props.plan.kind === "attendance.clock") {
    if (draft.value.members.length <= 1) return;
    draft.value.members.splice(i, 1);
    return;
  }
  if (draft.value.entries.length <= 1) return;
  pointDrafts.value = {};
  draft.value.entries.splice(i, 1);
}

/** 日期快捷：今天/昨天 */
function setDate(offset: number) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  draft.value.date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function stepPoint(i: number, delta: number) {
  const e = draft.value.entries[i];
  if (!e) return;
  delete pointDrafts.value[i];
  const next = Math.round((e.point + delta) * 100) / 100;
  if (next < -1000 || next > 1000) return;
  e.point = next;
}

/** 过滤非法字符，只保留一个负号与一个小数点（保留 "0." 这种中间态） */
function sanitizePoint(raw: unknown) {
  let t = String(raw ?? "").replace(/[^\d.-]/g, "");
  const neg = t.startsWith("-");
  t = t.replace(/-/g, "");
  const dot = t.indexOf(".");
  if (dot >= 0) t = t.slice(0, dot + 1) + t.slice(dot + 1).replace(/\./g, "");
  return (neg ? "-" : "") + t;
}

function onPointInput(i: number, raw: unknown) {
  const e = draft.value.entries[i];
  if (!e) return;
  const t = sanitizePoint(raw);
  pointDrafts.value[i] = t;
  if (t === "" || t === "-" || t === "." || t === "-.") return;
  const n = Number(t);
  if (Number.isFinite(n)) e.point = n;
}

function onPointBlur(i: number) {
  const e = draft.value.entries[i];
  if (!e) return;
  const t = pointDrafts.value[i];
  delete pointDrafts.value[i];
  if (t != null) {
    const n = Number(t);
    e.point = Number.isFinite(n) ? n : 0;
  }
}

function openTplPick() {
  showTplPick.value = true;
}

function openSlotPick(target: "plan" | number) {
  slotPickTarget.value = target;
  showSlotPick.value = true;
}

function onTplConfirm({ selectedOptions }: { selectedOptions: { value: string | number }[] }) {
  draft.value.templateId = String(selectedOptions[0]?.value ?? "");
  showTplPick.value = false;
}

function onSlotConfirm({ selectedOptions }: { selectedOptions: { value: string | number }[] }) {
  const id = String(selectedOptions[0]?.value ?? "");
  if (slotPickTarget.value === "plan") draft.value.slotId = id;
  else draft.value.items[Number(slotPickTarget.value)].slotId = id;
  showSlotPick.value = false;
}

function save() {
  const p = props.plan;
  if (p.kind === "point.adjust") {
    const entries = draft.value.entries
      .filter((e) => e.memberId && e.memberName)
      .map((e) => ({
        memberId: e.memberId,
        memberName: e.memberName,
        point: e.point,
        confidence: 1,
        ...(e.note?.trim() && { note: e.note.trim().slice(0, MAX_NOTE) }),
      }));
    if (!entries.length) return;
    const tpl = props.templates.find((t) => t.id === draft.value.templateId);
    const slot = props.slots.find((s) => s.id === draft.value.slotId);
    const next: PointAdjustPlan = {
      ...p,
      entries,
      ...(draft.value.note.trim() && { note: draft.value.note.trim().slice(0, MAX_NOTE) }),
      template: tpl ? { id: tpl.id, name: tpl.name, point: tpl.point } : null,
      slot: slot ? { id: slot.id, name: slot.name } : null,
    };
    emit("save", next);
    return;
  }
  if (p.kind === "attendance.clock") {
    const members = draft.value.members.filter((m) => m.memberId && m.memberName);
    if (!members.length) return;
    const slot = props.slots.find((s) => s.id === draft.value.slotId);
    const next: AttendanceClockPlan = {
      ...p,
      action: draft.value.action,
      entries: members.map((m) => ({ memberId: m.memberId, memberName: m.memberName })),
      ...(draft.value.date.trim() ? { date: draft.value.date.trim() } : {}),
      slot: slot ? { id: slot.id, name: slot.name } : null,
      ...(draft.value.note.trim() && { note: draft.value.note.trim().slice(0, MAX_NOTE) }),
    };
    if (!next.date) delete (next as { date?: string }).date;
    emit("save", next);
    return;
  }
  if (p.kind === "schedule.submit") {
    const slot = props.slots.find((s) => s.id === draft.value.slotId);
    const pointNum = Number(draft.value.pointText);
    const next: ScheduleSubmitPlan = {
      ...p,
      targetType: draft.value.targetType,
      ...(draft.value.note.trim() && { note: draft.value.note.trim().slice(0, MAX_NOTE) }),
      ...(Number.isFinite(pointNum) && draft.value.pointText.trim() ? { point: pointNum } : { point: undefined }),
      slot: slot ? { id: slot.id, name: slot.name } : null,
    };
    emit("save", next);
    return;
  }
  if (p.kind === "schedule.batchSubmit") {
    const next: ScheduleBatchPlan = {
      ...p,
      items: draft.value.items.map((x) => {
        const slot = props.slots.find((s) => s.id === x.slotId);
        const pointNum = Number(x.pointText);
        return {
          scheduleId: x.scheduleId,
          scheduleTitle: x.scheduleTitle,
          targetType: x.targetType,
          ...(x.note.trim() && { note: x.note.trim().slice(0, MAX_NOTE) }),
          ...(Number.isFinite(pointNum) && x.pointText.trim() ? { point: pointNum } : {}),
          slot: slot ? { id: slot.id, name: slot.name } : null,
        };
      }),
    };
    emit("save", next);
  }
}

function close() {
  emit("update:show", false);
}
</script>

<template>
  <van-popup
    :show="show"
    position="bottom"
    round
    :style="{ height: '86vh' }"
    :close-on-click-overlay="false"
    @update:show="(v: boolean) => !v && close()"
  >
    <div v-if="editing" class="editor">
      <div class="editor-head">
        <span class="editor-title">编辑方案</span>
        <button type="button" class="editor-close" aria-label="关闭" @click="close">
          <van-icon name="cross" />
        </button>
      </div>

      <div class="editor-body">
        <!-- ===== 积分调整 ===== -->
        <template v-if="plan.kind === 'point.adjust'">
          <div class="field-label">成员与分值（每个成员的备注可以不同）</div>
          <div v-for="(e, i) in draft.entries" :key="e.memberId || i" class="entry-block">
            <div class="entry">
              <button type="button" class="entry-member" @click="openMemberPick(i)">
                <span class="entry-name" :class="{ empty: !e.memberName }">{{ e.memberName || "选择成员" }}</span>
                <van-icon name="arrow" class="entry-arrow" />
              </button>
              <div class="entry-point">
                <button type="button" class="step-btn" aria-label="减分" @click="stepPoint(i, -1)">－</button>
                <input
                  class="point-input"
                  type="number"
                  step="any"
                  inputmode="decimal"
                  :value="pointDrafts[i] ?? e.point"
                  @input="onPointInput(i, ($event.target as HTMLInputElement).value)"
                  @blur="onPointBlur(i)"
                />
                <button type="button" class="step-btn" aria-label="加分" @click="stepPoint(i, 1)">＋</button>
              </div>
              <button v-if="draft.entries.length > 1" type="button" class="entry-del" aria-label="移除" @click="removeEntry(i)">
                <van-icon name="delete-o" />
              </button>
            </div>
            <van-field
              v-model="e.note"
              type="textarea"
              rows="1"
              autosize
              maxlength="200"
              placeholder="该成员备注（可选，如：2026-11-02 值日迟到）"
              class="entry-note-field"
            />
          </div>
          <button type="button" class="add-member" @click="addMember">＋ 添加成员</button>

          <div class="field-label">统一备注（没有单独填写的成员用它，最多 200 字）</div>
          <van-field
            v-model="draft.note"
            type="textarea"
            rows="2"
            autosize
            maxlength="200"
            show-word-limit
            placeholder="例如：2026-11-02 周三检查发现地面有垃圾，已提醒整改"
            class="editor-note"
          />

          <div class="field-label">模板 / 时段</div>
          <div class="picker-row">
            <button type="button" class="picker-cell" @click="openTplPick">
              <span>模板</span><b>{{ tplText }}</b>
            </button>
            <button type="button" class="picker-cell" @click="openSlotPick('plan')">
              <span>时段</span><b>{{ slotText }}</b>
            </button>
          </div>
        </template>

        <!-- ===== 代打卡（系统内置考勤） ===== -->
        <template v-else-if="plan.kind === 'attendance.clock'">
          <div class="field-label">打卡类型</div>
          <div class="seg">
            <button type="button" :class="{ on: draft.action === 'in' }" @click="draft.action = 'in'">上班打卡</button>
            <button type="button" :class="{ on: draft.action === 'out' }" @click="draft.action = 'out'">下班打卡</button>
          </div>

          <div class="field-label">成员</div>
          <div v-for="(m, i) in draft.members" :key="m.memberId || i" class="entry">
            <button type="button" class="entry-member" @click="openMemberPick(i)">
              <span class="entry-name" :class="{ empty: !m.memberName }">{{ m.memberName || "选择成员" }}</span>
              <van-icon name="arrow" class="entry-arrow" />
            </button>
            <button v-if="draft.members.length > 1" type="button" class="entry-del" aria-label="移除" @click="removeEntry(i)">
              <van-icon name="delete-o" />
            </button>
          </div>
          <button type="button" class="add-member" @click="addMember">＋ 添加成员</button>

          <div class="field-label">日期（不填 = 今天）</div>
          <div class="date-row">
            <input v-model="draft.date" class="date-input" placeholder="YYYY-MM-DD" inputmode="numeric" />
            <button type="button" class="date-btn" @click="setDate(0)">今天</button>
            <button type="button" class="date-btn" @click="setDate(-1)">昨天</button>
          </div>

          <div class="field-label">时段</div>
          <button type="button" class="picker-cell wide" @click="openSlotPick('plan')">
            <span>时段</span><b>{{ slotText }}</b>
          </button>

          <div class="field-label">备注（建议带日期和原因，最多 200 字）</div>
          <van-field
            v-model="draft.note"
            type="textarea"
            rows="2"
            autosize
            maxlength="200"
            show-word-limit
            placeholder="例如：2026-11-02 上午值日，代打卡"
            class="editor-note"
          />
        </template>

        <!-- ===== 单个日程 ===== -->
        <template v-else-if="plan.kind === 'schedule.submit'">
          <div class="schedule-title">{{ plan.scheduleTitle }}</div>
          <div class="field-label">结果</div>
          <div class="seg">
            <button type="button" :class="{ on: draft.targetType === 'done' }" @click="draft.targetType = 'done'">完成</button>
            <button type="button" :class="{ on: draft.targetType === 'failed' }" @click="draft.targetType = 'failed'">失败</button>
          </div>
          <div class="field-label">时段</div>
          <button type="button" class="picker-cell wide" @click="openSlotPick('plan')">
            <span>时段</span><b>{{ slotText }}</b>
          </button>
          <div class="field-label">申报分值（可选）</div>
          <van-field v-model="draft.pointText" type="number" step="any" inputmode="decimal" placeholder="不填则用模板分值" />
          <div class="field-label">说明（最多 200 字）</div>
          <van-field
            v-model="draft.note"
            type="textarea"
            rows="2"
            autosize
            maxlength="200"
            show-word-limit
            placeholder="例如：因临时会议未能到场，已向负责人说明"
            class="editor-note"
          />
        </template>

        <!-- ===== 批量日程 ===== -->
        <template v-else-if="plan.kind === 'schedule.batchSubmit'">
          <div v-for="(item, i) in draft.items" :key="item.scheduleId" class="batch-item">
            <div class="batch-title">{{ item.scheduleTitle }}</div>
            <div class="seg small">
              <button type="button" :class="{ on: item.targetType === 'done' }" @click="item.targetType = 'done'">完成</button>
              <button type="button" :class="{ on: item.targetType === 'failed' }" @click="item.targetType = 'failed'">失败</button>
              <button type="button" class="slot-btn" @click="openSlotPick(i)">
                {{ slots.find((s) => s.id === item.slotId)?.name || "时段" }}
              </button>
            </div>
            <van-field v-model="item.note" type="textarea" rows="1" autosize maxlength="200" placeholder="说明（可选，最多 200 字）" />
          </div>
        </template>
      </div>

      <div class="editor-actions">
        <van-button round plain block @click="close">取消</van-button>
        <van-button round type="primary" block @click="save">保存修改</van-button>
      </div>
    </div>

    <!-- 成员选择 -->
    <van-popup :show="showMemberPick" position="bottom" round :style="{ height: '70vh' }" @update:show="(v: boolean) => !v && (showMemberPick = false)">
      <div class="pick-head">
        <span>选择成员</span>
        <button type="button" class="editor-close" @click="showMemberPick = false"><van-icon name="cross" /></button>
      </div>
      <van-search v-model="memberSearch" placeholder="搜索成员姓名" />
      <div class="pick-list">
        <button v-for="m in filteredMembers" :key="m.id" type="button" class="pick-item" @click="pickMember(m)">
          <span>{{ m.name }}</span>
          <span v-if="m.balance != null" class="pick-balance">{{ m.balance }} 分</span>
        </button>
        <p v-if="!filteredMembers.length" class="pick-empty">没有匹配的成员</p>
      </div>
    </van-popup>

    <!-- 模板选择 -->
    <van-popup :show="showTplPick" position="bottom" round @update:show="(v: boolean) => !v && (showTplPick = false)">
      <van-picker :columns="tplColumns" @confirm="onTplConfirm" @cancel="showTplPick = false" />
    </van-popup>

    <!-- 时段选择 -->
    <van-popup :show="showSlotPick" position="bottom" round @update:show="(v: boolean) => !v && (showSlotPick = false)">
      <div class="pick-head"><span>{{ slotPickTitle }}</span></div>
      <van-picker :columns="slotColumns" :title="''" @confirm="onSlotConfirm" @cancel="showSlotPick = false" />
      <p class="pick-tip">{{ slotText }}（当前选择）</p>
    </van-popup>
  </van-popup>
</template>

<style scoped>
.editor {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: #fff;
}
.editor-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px 8px;
  border-bottom: 1px solid #f2f3f5;
}
.editor-title {
  font-size: 16px;
  font-weight: 600;
  color: #323233;
}
.editor-close {
  width: 32px;
  height: 32px;
  border: 0;
  background: transparent;
  color: #969799;
  font-size: 18px;
  touch-action: manipulation;
}
.editor-body {
  flex: 1;
  overflow-y: auto;
  -webkit-overflow-scrolling: touch;
  padding: 4px 16px 16px;
}
.field-label {
  margin: 14px 0 6px;
  font-size: 12px;
  color: #969799;
}
.entry {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px;
  border-radius: 10px;
  background: #f7f9fc;
  margin-bottom: 8px;
}
.entry-member {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 6px 8px;
  border: 1px solid #e6eefc;
  border-radius: 8px;
  background: #fff;
  touch-action: manipulation;
}
.entry-name {
  font-size: 14px;
  color: #323233;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.entry-name.empty {
  color: #c8c9cc;
}
.entry-arrow {
  color: #c8c9cc;
  font-size: 12px;
}
.entry-point {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
.step-btn {
  width: 34px;
  height: 34px;
  border: 1px solid #e6eefc;
  border-radius: 8px;
  background: #fff;
  color: #1989fa;
  font-size: 16px;
  touch-action: manipulation;
}
.point-input {
  width: 56px;
  height: 34px;
  text-align: center;
  border: 1px solid #e6eefc;
  border-radius: 8px;
  font-size: 15px;
  color: #323233;
}
.entry-del {
  border: 0;
  background: transparent;
  color: #c8c9cc;
  font-size: 16px;
  touch-action: manipulation;
}
.entry-block {
  margin-bottom: 8px;
}
.entry-block .entry {
  margin-bottom: 0;
  border-bottom-left-radius: 0;
  border-bottom-right-radius: 0;
}
.entry-note-field {
  border: 1px solid #e6eefc;
  border-top: 0;
  border-bottom-left-radius: 8px;
  border-bottom-right-radius: 8px;
  background: #fff;
  padding: 2px 10px;
}
.entry-note-field :deep(.van-field__body) {
  min-height: 28px;
}
.date-row {
  display: flex;
  gap: 8px;
  align-items: center;
}
.date-input {
  flex: 1;
  height: 38px;
  padding: 0 10px;
  border: 1px solid #e6eefc;
  border-radius: 8px;
  font-size: 14px;
  color: #323233;
}
.date-btn {
  height: 38px;
  padding: 0 12px;
  border: 1px solid #e6eefc;
  border-radius: 8px;
  background: #f7faff;
  color: #1989fa;
  font-size: 13px;
  touch-action: manipulation;
}
.add-member {
  width: 100%;
  height: 40px;
  border: 1px dashed #c8d9f5;
  border-radius: 10px;
  background: #f7faff;
  color: #1989fa;
  font-size: 14px;
  touch-action: manipulation;
}
.picker-row {
  display: flex;
  gap: 8px;
}
.picker-cell {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  padding: 8px 10px;
  border: 1px solid #e6eefc;
  border-radius: 10px;
  background: #fff;
  text-align: left;
  font-size: 12px;
  color: #969799;
  touch-action: manipulation;
}
.picker-cell b {
  font-size: 13px;
  font-weight: 500;
  color: #323233;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.picker-cell.wide {
  width: 100%;
}
.seg {
  display: flex;
  gap: 8px;
}
.seg button {
  flex: 1;
  height: 38px;
  border: 1px solid #e6eefc;
  border-radius: 9px;
  background: #fff;
  color: #646566;
  font-size: 14px;
  touch-action: manipulation;
}
.seg button.on {
  border-color: #1989fa;
  background: #e8f3ff;
  color: #1989fa;
  font-weight: 600;
}
.seg.small button {
  height: 34px;
  font-size: 13px;
}
.seg.small .slot-btn {
  flex: 0 0 auto;
  padding: 0 10px;
}
.schedule-title,
.batch-title {
  margin-top: 8px;
  font-size: 15px;
  font-weight: 600;
  color: #323233;
}
.batch-item {
  margin-bottom: 14px;
  padding: 10px;
  border-radius: 10px;
  background: #f7f9fc;
}
.editor-note {
  border-radius: 8px;
  background: #f7f9fc;
}
.editor-actions {
  display: flex;
  gap: 10px;
  padding: 12px 16px calc(12px + env(safe-area-inset-bottom));
  border-top: 1px solid #f2f3f5;
}
.pick-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px 6px;
  font-size: 15px;
  font-weight: 600;
  color: #323233;
}
.pick-list {
  overflow-y: auto;
  height: calc(70vh - 120px);
  padding: 0 12px;
}
.pick-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  min-height: 46px;
  padding: 0 10px;
  border: 0;
  border-bottom: 1px solid #f5f6f8;
  background: #fff;
  font-size: 14px;
  color: #323233;
  touch-action: manipulation;
}
.pick-balance {
  font-size: 12px;
  color: #969799;
}
.pick-empty {
  padding: 24px 0;
  text-align: center;
  color: #969799;
  font-size: 13px;
}
.pick-tip {
  padding: 0 16px 12px;
  font-size: 12px;
  color: #969799;
}
</style>
