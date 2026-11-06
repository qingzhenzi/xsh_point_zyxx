<script setup lang="ts">
/** 通用按天折叠流水列表：传入已分页累计的流水数组，按本地日期分组为可折叠天卡片（仅出现有流水的天） */
import { computed } from "vue";
import { dayLabel, logDayKey } from "@app/utils/day";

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
}>();
const emit = defineEmits<{ (e: "update:active", v: string[]): void }>();

const groups = computed(() => {
  const map = new Map<string, DayGroupLog[]>();
  for (const l of props.logs) {
    const k = logDayKey(l);
    const arr = map.get(k);
    if (arr) arr.push(l);
    else map.set(k, [l]);
  }
  return [...map.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0)) // 业务日期倒序（补记也按发生日排列）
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
