<script setup lang="ts">
/** 公共时间范围快捷选择：全部/今天/昨天/近7天/近30天/本周/上周/本月/上个月/今年/自定义（日历范围）。
 * v-model:start / v-model:end（YYYY-MM-DD，"" = 不限）；@change({start,end}) 在每次选定后触发，父级据此刷新数据。 */
import { computed, ref } from "vue";

type PresetKey =
  | "all" | "today" | "yesterday" | "7d" | "30d"
  | "thisWeek" | "lastWeek" | "thisMonth" | "lastMonth" | "year" | "custom";

const props = withDefaults(
  defineProps<{ start: string; end: string; keys?: PresetKey[]; title?: string }>(),
  {
    /** 默认提供用户要求的快捷项：全部/今天/昨天/近7天/上周/上个月/自定义 */
    keys: () => ["all", "today", "yesterday", "7d", "lastWeek", "lastMonth", "custom"],
    title: "选择时间范围",
  }
);
const emit = defineEmits<{
  (e: "update:start", v: string): void;
  (e: "update:end", v: string): void;
  (e: "change", v: { start: string; end: string }): void;
}>();

const LABELS: Record<Exclude<PresetKey, "custom">, string> = {
  all: "全部",
  today: "今天",
  yesterday: "昨天",
  "7d": "近7天",
  "30d": "近30天",
  thisWeek: "本周",
  lastWeek: "上周",
  thisMonth: "本月",
  lastMonth: "上个月",
  year: "今年",
};
function label(k: PresetKey): string {
  return k === "custom" ? "自定义" : LABELS[k];
}

const showCal = ref(false);
const calMin = new Date(new Date().getFullYear() - 2, 0, 1);
const calMax = new Date(new Date().getFullYear() + 1, 11, 31);

function fmt(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function addDays(d: Date, n: number) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/** 预设对应范围；custom 返回 null（打开日历） */
function presetRange(k: PresetKey): [string, string] | null {
  const now = new Date();
  const today = fmt(now);
  switch (k) {
    case "all":
      return ["", ""];
    case "today":
      return [today, today];
    case "yesterday": {
      const y = fmt(addDays(now, -1));
      return [y, y];
    }
    case "7d":
      return [fmt(addDays(now, -6)), today];
    case "30d":
      return [fmt(addDays(now, -29)), today];
    case "thisWeek": {
      const day = now.getDay() || 7; // 周一为一周起点，周日视为第 7 天
      return [fmt(addDays(now, 1 - day)), today];
    }
    case "lastWeek": {
      const day = now.getDay() || 7;
      const mon = addDays(now, 1 - day - 7);
      return [fmt(mon), fmt(addDays(mon, 6))];
    }
    case "thisMonth":
      return [fmt(new Date(now.getFullYear(), now.getMonth(), 1)), today];
    case "lastMonth":
      return [fmt(new Date(now.getFullYear(), now.getMonth() - 1, 1)), fmt(new Date(now.getFullYear(), now.getMonth(), 0))];
    case "year":
      return [fmt(new Date(now.getFullYear(), 0, 1)), today];
    default:
      return null;
  }
}

function match(k: PresetKey): boolean {
  const r = presetRange(k);
  return !!r && r[0] === props.start && r[1] === props.end;
}
/** 当前命中的预设（全部/今天…）；设置了范围但无预设命中 = 自定义 */
const activePreset = computed(() => (props.keys ?? []).find((k) => k !== "custom" && match(k)) ?? null);

function pick(k: PresetKey) {
  if (k === "custom") {
    showCal.value = true;
    return;
  }
  const [s, e] = presetRange(k)!;
  emit("update:start", s);
  emit("update:end", e);
  emit("change", { start: s, end: e });
}
function onCalConfirm(dates: [Date, Date]) {
  const s = fmt(dates[0]);
  const e = fmt(dates[1]);
  showCal.value = false;
  emit("update:start", s);
  emit("update:end", e);
  emit("change", { start: s, end: e });
}
</script>

<template>
  <div class="range-chips">
    <span v-for="k in keys" :key="k" class="chip" :class="{ on: k === 'custom' ? !!start && !activePreset : match(k) }" @click="pick(k)">
      {{ label(k) }}
    </span>
  </div>
  <van-calendar
    :show="showCal"
    type="range"
    :min-date="calMin"
    :max-date="calMax"
    allow-same-day
    :title="title"
    color="#1989fa"
    @confirm="onCalConfirm"
    @update:show="(v: boolean) => (showCal = v)"
  />
</template>

<style scoped>
.range-chips { display: flex; gap: 6px; overflow-x: auto; padding: 8px 12px 4px; scrollbar-width: none; }
.range-chips::-webkit-scrollbar { display: none; }
.chip { flex: none; padding: 4px 12px; border-radius: 14px; background: #fff; border: 1px solid #ebedf0; font-size: 12px; color: #323233; cursor: pointer; user-select: none; }
.chip:active { transform: scale(0.96); }
.chip.on { border-color: #1989fa; color: #1989fa; background: #e8f3ff; }
</style>
