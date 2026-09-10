<script setup lang="ts">
import { computed } from "vue";

/**
 * 快捷日期范围选择器
 * - 常用区间一键选择（今天/昨天/近7天/近30天/本周/本月/上月/今年）
 * - unlink-panels：两侧月份独立切换，跨月选择不用来回跳
 * - v-model：[start, end]（YYYY-MM-DD）或 null（未选择）
 */
const props = withDefaults(
  defineProps<{
    width?: string;
    size?: "small" | "default" | "large";
    placeholder?: string;
  }>(),
  { width: "260px", size: "default", placeholder: "选择日期范围" }
);

const model = defineModel<[string, string] | null>({ default: null });

const emit = defineEmits<{ change: [value: [string, string] | null] }>();

const fmt = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

const startOfDay = (d: Date) => (d.setHours(0, 0, 0, 0), d);
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

/** 本周周一 */
function startOfWeek(d: Date) {
  const day = d.getDay() || 7; // 周日视为 7
  return addDays(d, 1 - day);
}

const shortcuts = [
  {
    text: "今天",
    value: () => {
      const t = startOfDay(new Date());
      return [t, t];
    },
  },
  {
    text: "昨天",
    value: () => {
      const y = startOfDay(addDays(new Date(), -1));
      return [y, y];
    },
  },
  {
    text: "近 7 天",
    value: () => [startOfDay(addDays(new Date(), -6)), startOfDay(new Date())],
  },
  {
    text: "近 30 天",
    value: () => [startOfDay(addDays(new Date(), -29)), startOfDay(new Date())],
  },
  {
    text: "本周",
    value: () => [startOfWeek(new Date()), startOfDay(new Date())],
  },
  {
    text: "本月",
    value: () => {
      const t = new Date();
      return [new Date(t.getFullYear(), t.getMonth(), 1), startOfDay(t)];
    },
  },
  {
    text: "上月",
    value: () => {
      const t = new Date();
      return [new Date(t.getFullYear(), t.getMonth() - 1, 1), new Date(t.getFullYear(), t.getMonth(), 0)];
    },
  },
  {
    text: "今年",
    value: () => {
      const t = new Date();
      return [new Date(t.getFullYear(), 0, 1), startOfDay(t)];
    },
  },
];

function onChange(v: [string, string] | null) {
  model.value = v;
  emit("change", v);
}

const style = computed(() => ({ width: props.width }));
</script>

<template>
  <el-date-picker
    :model-value="model"
    type="daterange"
    :size="size"
    unlink-panels
    range-separator="至"
    :start-placeholder="placeholder + '起'"
    :end-placeholder="placeholder + '止'"
    value-format="YYYY-MM-DD"
    :shortcuts="shortcuts"
    :style="style"
    @update:model-value="onChange"
  />
</template>
