<script setup lang="ts">
/** 最近流水：只展示时间/成员/分值/模板/时段；不展示备注原文、余额快照、归档原因、事件 */
import type { PublicPointLogItem } from "@/api";

defineProps<{
  logs: PublicPointLogItem[];
  periodLabel: string;
}>();

function fmt(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}
function bizDate(l: PublicPointLogItem) {
  if (!l.logDate) return "";
  const d = new Date(l.logDate);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
}
function isDifferentDay(l: PublicPointLogItem) {
  if (!l.logDate) return false;
  const a = new Date(l.logDate);
  const b = new Date(l.createdAt);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return false;
  return a.toDateString() !== b.toDateString();
}
function title(l: PublicPointLogItem) {
  return [l.templateName, l.slotName].filter(Boolean).join(" · ") || "积分变动";
}
</script>

<template>
  <section class="panel">
    <div class="panel-head">
      <span class="panel-title">最近积分记录</span>
      <span class="panel-tag">最近 {{ logs.length }} 条 · 按入账时间</span>
    </div>
    <div v-if="logs.length" class="log-list">
      <div v-for="(l, i) in logs" :key="`${l.createdAt}-${i}`" class="log-row">
        <span class="log-point" :class="{ minus: l.point < 0 }">{{ l.point > 0 ? "+" : "" }}{{ l.point }}</span>
        <div class="log-main">
          <div class="log-name">{{ l.memberName }}</div>
          <div class="log-desc" :title="title(l)">
            {{ title(l) }}
            <span v-if="isDifferentDay(l)" class="biz-date">发生 {{ bizDate(l) }}</span>
          </div>
        </div>
        <span class="log-time">{{ fmt(l.createdAt) }}</span>
      </div>
    </div>
    <van-empty v-else :description="`${periodLabel}暂无积分记录`" :image-size="60" />
  </section>
</template>

<style scoped>
.panel { background: #fff; border-radius: 12px; margin: 8px 10px 0; overflow: hidden; }
.panel-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 13px 14px 7px; }
.panel-title { font-size: 15px; font-weight: 600; color: #323233; }
.panel-tag { font-size: 10px; color: #969799; white-space: nowrap; }
.log-list { padding: 0 12px 6px; }
.log-row { display: flex; align-items: center; gap: 10px; padding: 8px 2px; border-bottom: 1px solid #f5f6f7; }
.log-row:last-child { border-bottom: 0; }
.log-point { width: 38px; flex: none; font-size: 14px; font-weight: 700; color: #07c160; }
.log-point.minus { color: #ee0a24; }
.log-main { flex: 1; min-width: 0; }
.log-name { font-size: 13px; color: #323233; }
.log-desc { margin-top: 1px; font-size: 10px; color: #969799; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.biz-date { margin-left: 4px; color: #b7791f; }
.log-time { flex: none; font-size: 10px; color: #969799; }
</style>
