<script setup lang="ts">
/** 前 50 排行：Top3 领奖台 + 4~50 列表；只显示姓名/本期分/累计余额，不下钻成员明细 */
import { computed } from "vue";
import type { PublicMemberRankItem } from "@/api";

const props = defineProps<{
  rank: PublicMemberRankItem[];
  sort: "rangeNet" | "balance";
  periodLabel: string;
  loading?: boolean;
}>();
const emit = defineEmits<{ (e: "update:sort", v: "rangeNet" | "balance"): void }>();

const top3 = computed(() => props.rank.slice(0, 3));
/** 领奖台视觉顺序：2 / 1 / 3 */
const podium = computed(() => {
  const [a, b, c] = top3.value;
  return [b, a, c].filter(Boolean) as PublicMemberRankItem[];
});
const rest = computed(() => props.rank.slice(3));
const sortLabel = computed(() => (props.sort === "rangeNet" ? `${props.periodLabel}净分` : "累计余额"));

function value(m: PublicMemberRankItem) {
  return props.sort === "rangeNet" ? m.rangeNet : m.balance;
}
function other(m: PublicMemberRankItem) {
  return props.sort === "rangeNet" ? `余额 ${m.balance}` : `本期 ${m.rangeNet > 0 ? "+" : ""}${m.rangeNet}`;
}
function signed(n: number) {
  return n > 0 ? `+${n}` : `${n}`;
}
function rankOf(i: number, m: PublicMemberRankItem) {
  return m.rank ?? i + 1;
}
/** 领奖台数组顺序是 2/1/3；缺 rank 时按位次回退，不能按数组下标当名次 */
function podiumRank(i: number, m: PublicMemberRankItem) {
  if (m.rank) return m.rank;
  if (props.rank.length === 1) return 1;
  return i === 0 ? 2 : i === 1 ? 1 : 3;
}
</script>

<template>
  <section class="panel rank-panel" :class="{ refreshing: loading }">
    <div class="panel-head">
      <span class="panel-title">成员积分排行</span>
      <span class="panel-tag">前 50 名 · 在册成员</span>
    </div>

    <div class="sort-row">
      <div class="seg">
        <button :class="{ on: sort === 'rangeNet' }" @click="emit('update:sort', 'rangeNet')">{{ periodLabel }}净分</button>
        <button :class="{ on: sort === 'balance' }" @click="emit('update:sort', 'balance')">累计余额</button>
      </div>
      <span class="sort-label">{{ sortLabel }}排序</span>
    </div>

    <template v-if="rank.length">
      <div class="podium">
        <div
          v-for="(m, i) in podium"
          :key="m.id"
          class="podium-item"
          :class="`p${podiumRank(i, m)}`"
        >
          <div class="podium-medal">{{ podiumRank(i, m) }}</div>
          <div class="podium-name">{{ m.name }}</div>
          <div class="podium-value">{{ signed(value(m)) }}</div>
          <div class="podium-other">{{ other(m) }}</div>
        </div>
      </div>

      <div v-if="rest.length" class="rank-list">
        <div v-for="(m, i) in rest" :key="m.id" class="rank-row">
          <span class="rank-no">{{ rankOf(i + 3, m) }}</span>
          <span class="rank-name">{{ m.name }}</span>
          <span class="rank-point" :class="{ minus: value(m) < 0 }">{{ signed(value(m)) }}</span>
          <span class="rank-balance">{{ other(m) }}</span>
        </div>
      </div>
      <div class="rank-tip">仅展示前 50 名在册成员；归档成员不参与排行</div>
    </template>

    <div v-else class="rank-empty">
      <van-loading v-if="loading" size="20" />
      <van-empty v-else description="当前范围暂无排行数据" :image-size="60" />
    </div>
  </section>
</template>

<style scoped>
.panel { background: #fff; border-radius: 12px; margin: 8px 10px 0; overflow: hidden; transition: opacity 0.2s; }
.rank-panel.refreshing { opacity: 0.65; }
.panel-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 13px 14px 4px; }
.panel-title { font-size: 15px; font-weight: 600; color: #323233; }
.panel-tag { font-size: 10px; color: #969799; white-space: nowrap; }
.sort-row { display: flex; align-items: center; justify-content: space-between; padding: 2px 14px 8px; }
.seg { display: flex; background: #f2f3f5; border-radius: 8px; padding: 2px; }
.seg button { border: 0; background: transparent; color: #646566; font-size: 12px; padding: 5px 10px; border-radius: 6px; }
.seg button.on { background: #fff; color: #1989fa; font-weight: 600; box-shadow: 0 1px 3px rgba(0, 0, 0, 0.06); }
.sort-label { font-size: 10px; color: #c8c9cc; }
.podium { display: flex; align-items: flex-end; justify-content: center; gap: 8px; padding: 4px 12px 12px; }
.podium-item { flex: 1; min-width: 0; text-align: center; border-radius: 10px; padding: 8px 4px 9px; background: #f7f8fa; border: 1px solid #ebedf0; }
.podium-item.p1 { background: linear-gradient(180deg, #fff8e6, #fff); border-color: #f5d48a; padding-top: 12px; }
.podium-item.p2 { background: linear-gradient(180deg, #f5f7fa, #fff); border-color: #dbe1e8; }
.podium-item.p3 { background: linear-gradient(180deg, #fff3e8, #fff); border-color: #efc9a8; }
.podium-medal { width: 22px; height: 22px; line-height: 22px; margin: 0 auto 4px; border-radius: 50%; font-size: 11px; font-weight: 700; color: #fff; background: #c8c9cc; }
.p1 .podium-medal { background: #ee9c01; }
.p2 .podium-medal { background: #8a9bb0; }
.p3 .podium-medal { background: #cd7f32; }
.podium-name { font-size: 12px; font-weight: 600; color: #323233; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.podium-value { margin-top: 2px; font-size: 16px; font-weight: 700; color: #1989fa; }
.podium-other { margin-top: 1px; font-size: 9px; color: #969799; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rank-list { padding: 0 12px 2px; }
.rank-row { display: grid; grid-template-columns: 24px minmax(0, 1fr) auto; grid-template-rows: auto auto; column-gap: 8px; align-items: center; padding: 8px 2px; border-bottom: 1px solid #f5f6f7; }
.rank-row:last-child { border-bottom: 0; }
.rank-no { grid-column: 1; grid-row: 1 / 3; text-align: center; font-size: 12px; font-weight: 700; color: #969799; }
.rank-name { grid-column: 2; grid-row: 1; min-width: 0; font-size: 14px; color: #323233; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rank-point { grid-column: 3; grid-row: 1 / 3; justify-self: end; font-size: 16px; font-weight: 700; color: #1989fa; }
.rank-point.minus { color: #ee0a24; }
.rank-balance { grid-column: 2; grid-row: 2; font-size: 10px; color: #969799; }
.rank-tip { text-align: center; font-size: 10px; color: #c8c9cc; padding: 4px 10px 10px; }
.rank-empty { padding: 10px 0 20px; text-align: center; }
</style>
