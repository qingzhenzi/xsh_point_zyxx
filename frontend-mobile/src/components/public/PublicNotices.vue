<script setup lang="ts">
/** 组织公告：公开可见的短文本；不弹窗、不展示附件内容，避免把公告做成第二个详情页 */
import type { Alert } from "@/api";

defineProps<{ alerts: Alert[] }>();

function fmt(iso: string) {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
}
function short(s: string) {
  return s.length > 90 ? `${s.slice(0, 90)}…` : s;
}
</script>

<template>
  <section v-if="alerts.length" class="panel">
    <div class="panel-head">
      <span class="panel-title">组织公告</span>
      <span class="panel-tag">{{ alerts.length }} 条</span>
    </div>
    <div class="notice-list">
      <div v-for="a in alerts.slice(0, 5)" :key="a.id" class="notice-row">
        <span class="notice-dot" />
        <div class="notice-main">
          <div class="notice-text">{{ short(a.content) }}</div>
          <div class="notice-meta">
            {{ fmt(a.createdAt) }}
            <span v-if="a.attachments?.length" class="notice-attach">· {{ a.attachments.length }} 个附件</span>
          </div>
        </div>
      </div>
    </div>
    <div v-if="alerts.length > 5" class="notice-tip">仅展示最近 5 条公告</div>
  </section>
</template>

<style scoped>
.panel { background: #fff; border-radius: 12px; margin: 8px 10px 0; overflow: hidden; }
.panel-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 13px 14px 4px; }
.panel-title { font-size: 15px; font-weight: 600; color: #323233; }
.panel-tag { font-size: 10px; color: #969799; white-space: nowrap; }
.notice-list { padding: 0 14px 4px; }
.notice-row { display: flex; gap: 8px; padding: 8px 0; border-bottom: 1px solid #f5f6f7; }
.notice-row:last-child { border-bottom: 0; }
.notice-dot { width: 5px; height: 5px; border-radius: 50%; background: #1989fa; margin-top: 7px; flex: none; }
.notice-main { min-width: 0; }
.notice-text { font-size: 12px; color: #323233; line-height: 1.55; word-break: break-word; }
.notice-meta { margin-top: 2px; font-size: 10px; color: #969799; }
.notice-attach { color: #1989fa; }
.notice-tip { font-size: 10px; color: #c8c9cc; padding: 2px 14px 8px; }
</style>
