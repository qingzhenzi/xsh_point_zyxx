<script setup lang="ts">
/** 组织级积分构成：模板/时段分布，只到分类维度，不展示备注与成员明细 */
import { computed } from "vue";
import type { PublicOrgStatsData } from "@/api";

const props = defineProps<{
  templates: PublicOrgStatsData["templateRank"];
  slots: PublicOrgStatsData["slotRank"];
  periodLabel: string;
}>();

const tpls = computed(() => props.templates.slice(0, 8));
const slots = computed(() => props.slots.slice(0, 8));
const maxTpl = computed(() => Math.max(1, ...tpls.value.map((t) => Math.max(t.earned, Math.abs(t.spent)))));
const maxSlot = computed(() => Math.max(1, ...slots.value.map((s) => Math.abs(s.points))));
</script>

<template>
  <section v-if="tpls.length || slots.length" class="panel">
    <div class="panel-head">
      <span class="panel-title">积分构成</span>
      <span class="panel-tag">{{ periodLabel }} · 在册成员</span>
    </div>

    <template v-if="tpls.length">
      <div class="sub-title">
        模板分布
        <span class="legend"><i class="lg plus" />发放 <i class="lg minus" />扣除</span>
      </div>
      <div class="bar-list">
        <div v-for="t in tpls" :key="t.name" class="bar-row">
          <span class="bar-name" :title="t.name">{{ t.name }}</span>
          <div class="bar-track">
            <div class="bar-fill plus" :style="{ width: `${(t.earned / maxTpl) * 100}%` }" />
            <div class="bar-fill minus" :style="{ width: `${(Math.abs(t.spent) / maxTpl) * 100}%` }" />
          </div>
          <span class="bar-val">+{{ t.earned }}/{{ t.spent }}</span>
        </div>
      </div>
    </template>

    <template v-if="slots.length">
      <div class="sub-title">时段分布</div>
      <div class="bar-list">
        <div v-for="s in slots" :key="s.name" class="bar-row">
          <span class="bar-name" :title="s.name">{{ s.name }}</span>
          <div class="bar-track">
            <div class="bar-fill" :class="{ minus: s.points < 0 }" :style="{ width: `${(Math.abs(s.points) / maxSlot) * 100}%` }" />
          </div>
          <span class="bar-val" :class="{ minus: s.points < 0 }">{{ s.points }} · {{ s.count }} 次</span>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.panel { background: #fff; border-radius: 12px; margin: 8px 10px 0; overflow: hidden; }
.panel-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 13px 14px 2px; }
.panel-title { font-size: 15px; font-weight: 600; color: #323233; }
.panel-tag { font-size: 10px; color: #969799; white-space: nowrap; }
.sub-title { display: flex; align-items: center; gap: 8px; font-size: 11px; font-weight: 600; color: #646566; padding: 8px 14px 2px; }
.legend { margin-left: auto; display: inline-flex; align-items: center; gap: 4px; font-size: 9px; font-weight: 400; color: #969799; }
.lg { width: 8px; height: 8px; border-radius: 2px; display: inline-block; }
.lg.plus { background: #07c160; }
.lg.minus { background: #ee0a24; margin-left: 4px; }
.bar-list { padding: 0 14px 6px; }
.bar-row { display: grid; grid-template-columns: 78px minmax(0, 1fr) auto; gap: 6px; align-items: center; padding: 3px 0; }
.bar-name { font-size: 10px; color: #646566; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bar-track { position: relative; height: 8px; background: #f2f3f5; border-radius: 4px; overflow: hidden; }
.bar-fill { position: absolute; left: 0; top: 0; height: 100%; border-radius: 4px; background: #1989fa; }
.bar-fill.plus { background: #07c160; }
.bar-fill.minus { background: #ee0a24; }
.bar-val { font-size: 9px; color: #969799; white-space: nowrap; }
.bar-val.minus { color: #ee0a24; }
</style>
