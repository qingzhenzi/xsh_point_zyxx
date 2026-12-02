<script setup lang="ts">
/** 全期累计走势：仅组织级聚合，不涉及成员明细 */
import { computed } from "vue";
import type { PublicOrgStatsData } from "@/api";

const props = defineProps<{
  trend: PublicOrgStatsData["trend"];
  totalBalance: number;
}>();

const points = computed(() => props.trend.slice(-60));
const max = computed(() => Math.max(1, ...points.value.map((p) => Math.abs(p.delta))));
function h(v: number) {
  return (Math.abs(v) / max.value) * 64;
}
const labels = computed(() => {
  const p = points.value;
  if (p.length <= 6) return p.map((x) => x.date.slice(5));
  return [0, Math.floor(p.length / 2), p.length - 1].map((i) => p[i]?.date.slice(5) ?? "");
});
</script>

<template>
  <section v-if="points.length" class="panel">
    <div class="panel-head">
      <span class="panel-title">积分走势</span>
      <span class="panel-tag">全期累计 {{ totalBalance }}</span>
    </div>
    <div class="trend-wrap">
      <svg :viewBox="`0 0 ${Math.max(points.length * 14, 100)} 84`" preserveAspectRatio="none" class="trend-svg">
        <line x1="0" y1="42" :x2="Math.max(points.length * 14, 100)" y2="42" stroke="#ebedf0" stroke-width="1" />
        <template v-for="(p, i) in points" :key="p.date">
          <rect v-if="p.delta > 0" :x="i * 14 + 2" :y="42 - h(p.delta)" width="8" :height="h(p.delta)" rx="2" fill="#07c160" />
          <rect v-else-if="p.delta < 0" :x="i * 14 + 2" y="42" width="8" :height="h(p.delta)" rx="2" fill="#ee0a24" />
        </template>
      </svg>
      <div class="trend-labels">
        <span v-for="(t, i) in labels" :key="i">{{ t }}</span>
      </div>
    </div>
    <div class="trend-tip">展示最近 {{ points.length }} 个有记录的日期；累计值不随上方时间范围变化</div>
  </section>
</template>

<style scoped>
.panel { background: #fff; border-radius: 12px; margin: 8px 10px 0; overflow: hidden; }
.panel-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 13px 14px 2px; }
.panel-title { font-size: 15px; font-weight: 600; color: #323233; }
.panel-tag { font-size: 10px; color: #969799; white-space: nowrap; }
.trend-wrap { padding: 4px 12px 0; }
.trend-svg { width: 100%; height: 86px; display: block; }
.trend-labels { display: flex; justify-content: space-between; font-size: 10px; color: #969799; padding: 0 2px; }
.trend-tip { font-size: 10px; color: #c8c9cc; padding: 5px 14px 10px; }
</style>
