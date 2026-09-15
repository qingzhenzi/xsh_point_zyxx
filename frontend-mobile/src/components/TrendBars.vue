<script setup lang="ts">
/** 纯 SVG 趋势柱状图（正=绿/上，负=红/下），横向滚动，用于成员趋势与公示趋势 */
import { computed } from "vue";

const props = withDefaults(
  defineProps<{
    /** 桶数组：bucket 为日期（YYYY-MM-DD 或 YYYY-MM） */
    items: { bucket: string; net: number }[];
    /** 每根柱宽（px） */
    barW?: number;
    /** 图高（px） */
    height?: number;
  }>(),
  { barW: 14, height: 90 }
);

const maxAbs = computed(() => Math.max(1, ...props.items.map((t) => Math.abs(t.net))));
const svgW = computed(() => Math.max(props.items.length * props.barW, 100));
const half = computed(() => props.height / 2);

function barH(v: number) {
  return (Math.abs(v) / maxAbs.value) * (half.value - 6);
}
function label(b: string) {
  return b.length === 7 ? b : b.slice(5); // 月桶显示 YYYY-MM，日桶显示 MM-DD
}
</script>

<template>
  <div class="trend-wrap">
    <svg :viewBox="`0 0 ${svgW} ${height}`" preserveAspectRatio="none" class="trend-svg" :style="{ height: `${height}px` }">
      <line :x1="0" :y1="half" :x2="svgW" :y2="half" stroke="#ebedf0" stroke-width="1" />
      <template v-for="(t, i) in items" :key="t.bucket">
        <rect
          v-if="t.net > 0"
          :x="i * barW + 2"
          :y="half - barH(t.net)"
          :width="barW - 4"
          :height="barH(t.net)"
          rx="2"
          fill="#07c160"
        />
        <rect v-else-if="t.net < 0" :x="i * barW + 2" :y="half" :width="barW - 4" :height="barH(t.net)" rx="2" fill="#ee0a24" />
        <rect v-else :x="i * barW + 2" :y="half - 1" :width="barW - 4" height="2" rx="1" fill="#ebedf0" />
      </template>
    </svg>
    <div class="trend-labels">
      <span v-for="t in items.slice(-8)" :key="t.bucket">{{ label(t.bucket) }}</span>
    </div>
  </div>
</template>

<style scoped>
.trend-wrap { overflow-x: auto; }
.trend-svg { width: 100%; display: block; min-width: 100%; }
.trend-labels { display: flex; justify-content: space-between; font-size: 10px; color: #c8c9cc; padding: 4px 2px 0; }
</style>
