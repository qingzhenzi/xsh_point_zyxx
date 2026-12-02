<script setup lang="ts">
/** 本期汇总：只展示在册成员口径的聚合值，不暴露任何成员明细 */
import type { PublicOrgStatsData } from "@/api";

defineProps<{
  stats: PublicOrgStatsData["stats"];
  range: PublicOrgStatsData["range"];
  periodLabel: string;
}>();

function signed(n: number) {
  return n > 0 ? `+${n}` : `${n}`;
}
function num(n: number) {
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}
</script>

<template>
  <div class="summary-wrap">
    <div class="summary">
      <div class="sum-cell">
        <b>{{ stats.memberActive }}</b>
        <span>在册成员</span>
      </div>
      <div class="sum-cell">
        <b>{{ num(stats.totalBalance) }}</b>
        <span>余额合计</span>
      </div>
      <div class="sum-cell">
        <b :class="{ minus: range.net < 0 }">{{ signed(range.net) }}</b>
        <span>{{ periodLabel }}净分</span>
      </div>
      <div class="sum-cell">
        <b class="plus">{{ signed(range.earned) }}</b>
        <span>{{ periodLabel }}发放</span>
      </div>
      <div class="sum-cell">
        <b class="minus">{{ signed(range.spent) }}</b>
        <span>{{ periodLabel }}扣除</span>
      </div>
      <div class="sum-cell">
        <b>{{ range.memberCount }}</b>
        <span>{{ periodLabel }}参与</span>
      </div>
    </div>
    <div class="sum-sub">
      {{ periodLabel }}共 {{ range.logCount }} 条有效流水 · 余额为累计口径，排行分值为{{ periodLabel }}净分
    </div>
  </div>
</template>

<style scoped>
.summary-wrap { padding: 10px 10px 2px; }
.summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
.sum-cell { background: #fff; border-radius: 10px; padding: 10px 4px; text-align: center; min-width: 0; }
.sum-cell b { display: block; font-size: 17px; color: #323233; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sum-cell b.minus { color: #ee0a24; }
.sum-cell b.plus { color: #07c160; }
.sum-cell span { display: block; margin-top: 2px; font-size: 10px; color: #969799; white-space: nowrap; }
.sum-sub { text-align: center; font-size: 10px; color: #969799; padding: 6px 4px 2px; line-height: 1.6; }
</style>
