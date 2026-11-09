<script setup lang="ts">
/** 通用按天折叠流水列表：传入已分页累计的流水数组，按本地日期分组为可折叠天卡片（仅出现有流水的天） */
import { computed } from "vue";
import { dayKey, dayLabel, logDayKey } from "@app/utils/day";

export interface DayGroupLog {
  createdAt: string;
  /** 业务发生日期（补记等；空 = 用 createdAt） */
  logDate?: string | null;
  point?: number;
  id?: string;
  [k: string]: unknown;
}

const props = defineProps<{
  /** 流水数组（页面分页累计结果，组件按 createdAt 分组） */
  logs: DayGroupLog[];
  /** 展开的天 key（v-model:active） */
  active: string[];
  /** 天卡片头部右侧是否显示「N 笔 · 净分」 */
  showMeta?: boolean;
  /** 分组口径：business 业务发生日期（默认）/ entry 入账日期（createdAt） */
  by?: "business" | "entry";
  /** 天分组排序：desc 最新在前（默认）/ asc 最早在前 */
  order?: "asc" | "desc";
}>();
const emit = defineEmits<{ (e: "update:active", v: string[]): void }>();

const groups = computed(() => {
  const map = new Map<string, DayGroupLog[]>();
  for (const l of props.logs) {
    // 入账口径：按 createdAt 分组（查最新入账时不受业务发生日期影响）
    const k = props.by === "entry" ? dayKey(l.createdAt) : logDayKey(l);
    const arr = map.get(k);
    if (arr) arr.push(l);
    else map.set(k, [l]);
  }
  const dir = props.order === "asc" ? -1 : 1;
  return [...map.entries()]
    .sort((a, b) => (a[0] < b[0] ? dir : a[0] > b[0] ? -dir : 0))
    .map(([key, list]) => ({
    key,
    label: dayLabel(key),
    count: list.length,
    sum: list.reduce((s, l) => s + Number(l.point ?? 0), 0),
    list,
  }));
});
</script>

<template>
  <van-collapse :model-value="props.active" @update:model-value="(v: string[]) => emit('update:active', v)">
    <van-collapse-item v-for="g in groups" :key="g.key" :name="g.key">
      <template #title>
        <div class="dg-head">
          <span class="dg-day">{{ g.label }}</span>
          <span v-if="props.showMeta !== false" class="dg-meta">{{ g.count }} 笔 · <b :class="{ minus: g.sum < 0 }">{{ g.sum > 0 ? "+" : "" }}{{ g.sum }}</b></span>
        </div>
      </template>
      <template v-for="(l, i) in g.list" :key="(l.id as string) ?? i">
        <slot name="row" :log="l" :index="i" />
      </template>
    </van-collapse-item>
  </van-collapse>
</template>

<style scoped>
.dg-head { display: flex; justify-content: space-between; align-items: center; width: 100%; padding-right: 8px; }
.dg-day { font-size: 13px; font-weight: 600; color: #323233; }
.dg-meta { font-size: 12px; color: #969799; }
.dg-meta b { font-weight: 600; color: #07c160; }
.dg-meta b.minus { color: #ee0a24; }
:deep(.van-collapse-item__content) { padding: 8px 12px 2px; }
</style>
