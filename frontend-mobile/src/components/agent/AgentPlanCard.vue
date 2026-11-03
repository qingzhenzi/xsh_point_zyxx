<script setup lang="ts">
import { computed } from "vue";
import type { AgentPlan, PlanStatus } from "@app/agent/types";
import { formatSignedPoint } from "@app/agent/normalize";

const props = defineProps<{
  plan: AgentPlan;
  status?: PlanStatus;
  resultText?: string;
  warning?: string;
}>();

const emit = defineEmits<{
  (e: "confirm"): void;
  (e: "cancel"): void;
  (e: "open"): void;
  (e: "edit"): void;
  (e: "option", value: string): void;
}>();

const busy = computed(() => props.status === "running");
const finished = computed(() => props.status === "done" || props.status === "failed" || props.status === "cancelled");
/** 写方案在确认前允许二次编辑（改分值/备注/成员/模板/时段/完成失败）；只读或已执行的不可编辑 */
const editable = computed(
  () =>
    !finished.value &&
    !busy.value &&
    (props.plan.kind === "point.adjust" ||
      props.plan.kind === "attendance.clock" ||
      props.plan.kind === "schedule.submit" ||
      props.plan.kind === "schedule.batchSubmit")
);

const pointTotal = computed(() => {
  if (props.plan.kind !== "point.adjust") return 0;
  return props.plan.entries.reduce((sum, x) => sum + x.point, 0);
});

const title = computed(() => {
  switch (props.plan.kind) {
    case "point.adjust":
      return "积分调整";
    case "attendance.clock":
      return props.plan.action === "in" ? "代打卡（上班）" : "代打卡（下班）";
    case "schedule.submit":
      return props.plan.targetType === "done" ? "提交完成申请" : "提交失败申请";
    case "schedule.batchSubmit":
      return "批量提交日程";
    case "navigate":
      return "打开页面";
    case "clarify":
      return "需要你确认";
    default:
      return "";
  }
});

const statusText = computed(() => {
  switch (props.status) {
    case "running":
      return "执行中…";
    case "done":
      return "已完成";
    case "failed":
      return "执行失败";
    case "cancelled":
      return "已取消";
    default:
      return "待确认";
  }
});
</script>

<template>
  <div class="plan-card" :class="[`plan-${plan.kind}`, status ?? 'pending']">
    <div class="plan-head">
      <span class="plan-title">
        <van-icon v-if="plan.kind === 'point.adjust'" name="gold-coin-o" />
        <van-icon v-else-if="plan.kind === 'attendance.clock'" name="clock-o" />
        <van-icon v-else-if="plan.kind === 'schedule.submit' || plan.kind === 'schedule.batchSubmit'" name="calendar-o" />
        <van-icon v-else-if="plan.kind === 'navigate'" name="arrow" />
        <van-icon v-else name="question-o" />
        {{ title }}
      </span>
      <span class="plan-status" :class="status ?? 'pending'">{{ statusText }}</span>
    </div>

    <!-- 积分调整 -->
    <template v-if="plan.kind === 'point.adjust'">
      <div class="plan-rows">
        <div v-for="e in plan.entries" :key="e.memberId + (e.note ?? '')" class="plan-row">
          <span class="row-name-wrap">
            <span class="row-name">{{ e.memberName }}</span>
            <span v-if="e.note" class="row-note">{{ e.note }}</span>
          </span>
          <span class="row-point" :class="{ minus: e.point < 0 }">{{ formatSignedPoint(e.point) }} 分</span>
        </div>
      </div>
      <div class="plan-meta">
        <span>合计 <b :class="{ minus: pointTotal < 0 }">{{ formatSignedPoint(pointTotal) }}</b> 分</span>
        <span v-if="plan.template">模板：{{ plan.template.name }}</span>
        <span v-if="plan.slot">时段：{{ plan.slot.name }}</span>
        <span v-if="plan.note" class="plan-note">备注：{{ plan.note }}</span>
      </div>
    </template>

    <!-- 代打卡（系统内置考勤） -->
    <template v-else-if="plan.kind === 'attendance.clock'">
      <div class="plan-rows">
        <div v-for="e in plan.entries" :key="e.memberId" class="plan-row">
          <span class="row-name">{{ e.memberName }}</span>
          <span class="row-point">{{ plan.action === "in" ? "上班" : "下班" }}</span>
        </div>
      </div>
      <div class="plan-meta">
        <span>日期：{{ plan.date || "今天" }}</span>
        <span v-if="plan.slot">时段：{{ plan.slot.name }}</span>
        <span v-if="plan.note" class="plan-note">备注：{{ plan.note }}</span>
      </div>
    </template>

    <!-- 日程提交 -->
    <template v-else-if="plan.kind === 'schedule.submit'">
      <div class="plan-title-lg">{{ plan.scheduleTitle }}</div>
      <div class="plan-meta">
        <span>结果：{{ plan.targetType === "done" ? "完成" : "失败" }}</span>
        <span v-if="plan.slot">时段：{{ plan.slot.name }}</span>
        <span v-if="plan.point != null">申报分值：{{ plan.point }}</span>
        <span v-if="plan.note" class="plan-note">说明：{{ plan.note }}</span>
      </div>
    </template>

    <!-- 批量提交日程 -->
    <template v-else-if="plan.kind === 'schedule.batchSubmit'">
      <div class="plan-rows">
        <div v-for="item in plan.items" :key="item.scheduleId" class="plan-row">
          <span class="row-name">{{ item.scheduleTitle }}</span>
          <span class="row-point" :class="{ minus: item.targetType === 'failed' }">
            {{ item.targetType === "done" ? "完成" : "失败" }}{{ item.slot ? ` · ${item.slot.name}` : "" }}
          </span>
        </div>
      </div>
      <div class="plan-meta">
        <span>共 {{ plan.items.length }} 个日程</span>
        <span v-if="plan.items.some((x) => x.note)" class="plan-note">备注：{{ plan.items.find((x) => x.note)?.note }}</span>
      </div>
    </template>

    <!-- 导航 -->
    <template v-else-if="plan.kind === 'navigate'">
      <div class="plan-title-lg">{{ plan.label }}</div>
      <div class="plan-meta"><span class="mono">{{ plan.path }}</span></div>
    </template>

    <!-- 澄清 -->
    <template v-else-if="plan.kind === 'clarify'">
      <div class="plan-question">{{ plan.question }}</div>
      <div v-if="plan.options.length" class="plan-options">
        <button
          v-for="opt in plan.options"
          :key="opt.id"
          type="button"
          class="plan-option"
          @click="emit('option', opt.value)"
        >
          {{ opt.label }}
        </button>
      </div>
    </template>

    <p v-if="warning" class="plan-warning"><van-icon name="warning-o" /> {{ warning }}</p>
    <p v-if="finished && resultText" class="plan-result" :class="{ bad: status === 'failed' }">{{ resultText }}</p>

    <div v-if="plan.kind === 'navigate'" class="plan-actions">
      <van-button size="small" round type="primary" @click="emit('open')">打开页面</van-button>
    </div>
    <div v-else-if="plan.kind !== 'clarify' && !finished" class="plan-actions">
      <van-button size="small" round plain :disabled="busy" @click="emit('cancel')">取消</van-button>
      <van-button v-if="editable" size="small" round plain type="primary" :disabled="busy" @click="emit('edit')">
        编辑
      </van-button>
      <van-button size="small" round type="primary" :loading="busy" loading-text="执行中" @click="emit('confirm')">
        确认执行
      </van-button>
    </div>
    <div v-else-if="status === 'failed'" class="plan-actions">
      <van-button size="small" round plain @click="emit('cancel')">关闭</van-button>
      <van-button size="small" round type="primary" @click="emit('confirm')">重试</van-button>
    </div>
    <div v-else-if="plan.kind === 'clarify'" class="plan-actions">
      <van-button size="small" round plain @click="emit('cancel')">取消</van-button>
    </div>

    <p
      v-if="plan.kind === 'point.adjust' || plan.kind === 'attendance.clock' || plan.kind === 'schedule.submit' || plan.kind === 'schedule.batchSubmit'"
      class="plan-hint"
    >
      AI 只生成草案 · 可编辑后确认 · 确认才写入
    </p>
  </div>
</template>

<style scoped>
.plan-card {
  margin-top: 8px;
  padding: 12px;
  border-radius: 14px;
  background: #fff;
  border: 1px solid #e6eefc;
  box-shadow: 0 4px 16px rgba(25, 137, 250, 0.08);
}
.plan-card.done {
  border-color: #c8f0d8;
  background: #f7fffa;
}
.plan-card.failed {
  border-color: #ffd7d7;
  background: #fff8f8;
}
.plan-card.cancelled {
  opacity: 0.72;
}
.plan-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.plan-title {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 14px;
  font-weight: 600;
  color: #323233;
}
.plan-status {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: #fff4e5;
  color: #e37318;
  flex: none;
}
.plan-status.running {
  background: #e8f3ff;
  color: #1989fa;
}
.plan-status.done {
  background: #e8fff0;
  color: #07c160;
}
.plan-status.failed {
  background: #ffeded;
  color: #ee0a24;
}
.plan-status.cancelled {
  background: #f2f3f5;
  color: #969799;
}
.plan-rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.plan-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 10px;
  border-radius: 9px;
  background: #f7f9fc;
  font-size: 14px;
}
.row-name-wrap {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.row-name {
  color: #323233;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.row-note {
  font-size: 11px;
  line-height: 1.4;
  color: #969799;
  word-break: break-word;
}
.row-point {
  font-weight: 700;
  color: #07c160;
  flex: none;
  margin-left: 10px;
}
.row-point.minus,
b.minus {
  color: #ee0a24;
}
.plan-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin-top: 8px;
  font-size: 12px;
  color: #646566;
}
.plan-note {
  width: 100%;
  color: #969799;
}
.plan-title-lg {
  font-size: 15px;
  font-weight: 600;
  color: #323233;
}
.plan-question {
  font-size: 14px;
  color: #323233;
  line-height: 1.6;
}
.plan-options {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 10px;
}
.plan-option {
  min-height: 38px;
  padding: 0 14px;
  border: 1px solid #d7e6fb;
  border-radius: 999px;
  background: #f5faff;
  color: #1989fa;
  font-size: 13px;
  touch-action: manipulation;
}
.plan-option:active {
  background: #e8f3ff;
}
.plan-warning {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: #e37318;
  background: #fff8ec;
  border-radius: 8px;
  padding: 6px 8px;
}
.plan-result {
  margin: 8px 0 0;
  font-size: 13px;
  line-height: 1.6;
  color: #07c160;
  white-space: pre-wrap;
  word-break: break-word;
}
.plan-result.bad {
  color: #ee0a24;
}
.plan-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 10px;
}
.plan-actions :deep(.van-button) {
  min-height: 40px;
  padding: 0 20px;
}
.plan-hint {
  margin: 8px 0 0;
  font-size: 10px;
  color: #c8c9cc;
  text-align: right;
}
.mono {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
</style>
