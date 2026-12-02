<script setup lang="ts">
/** 公示时间条：只保留本月/上月/全部三种口径，避免访客在复杂筛选里迷路 */
import type { PublicPeriod } from "./types";

defineProps<{
  period: PublicPeriod;
  label: string;
  rangeText: string;
}>();
const emit = defineEmits<{ (e: "update:period", v: PublicPeriod): void }>();

const OPTIONS: { key: PublicPeriod; text: string }[] = [
  { key: "month", text: "本月" },
  { key: "last", text: "上月" },
  { key: "all", text: "全部" },
];
</script>

<template>
  <div class="period-bar">
    <div class="period-chips">
      <button
        v-for="o in OPTIONS"
        :key="o.key"
        :class="{ on: period === o.key }"
        @click="emit('update:period', o.key)"
      >
        {{ o.text }}
      </button>
    </div>
    <div class="period-note">{{ label }} · {{ rangeText }}</div>
  </div>
</template>

<style scoped>
.period-bar { background: #fff; padding: 8px 14px 6px; border-bottom: 1px solid #f2f3f5; }
.period-chips { display: flex; gap: 8px; }
.period-chips button { border: 1px solid #ebedf0; background: #fff; color: #323233; border-radius: 16px; padding: 5px 16px; font-size: 13px; }
.period-chips button.on { color: #1989fa; border-color: #1989fa; background: #e8f3ff; font-weight: 600; }
.period-note { margin-top: 6px; font-size: 11px; color: #969799; }
</style>
