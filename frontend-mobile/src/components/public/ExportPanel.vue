<script setup lang="ts">
/** 公示整表导出：服务器定期生成的 XLSX 缓存；明确标注“全量、不随筛选/时间” */
defineProps<{
  meta: { generatedAt: string | null; sizeBytes: number | null; ttlHours: number } | null;
  exporting: boolean;
}>();
const emit = defineEmits<{ (e: "download"): void }>();

function fmtCacheTime(iso: string) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
</script>

<template>
  <div class="panel">
    <div class="panel-head">
      <span class="panel-title">数据导出</span>
      <span v-if="meta?.generatedAt" class="panel-tag">缓存 {{ fmtCacheTime(meta.generatedAt) }}</span>
    </div>
    <div class="export-row" @click="emit('download')">
      <span class="export-icon">📥</span>
      <span class="export-main">
        <b>导出公示表格（XLSX）</b>
        <i>成员、积分流水、模板、时段等公开数据</i>
      </span>
      <van-loading v-if="exporting" size="16" />
      <van-icon v-else name="arrow" class="export-arrow" />
    </div>
    <div class="alert-hint">全量缓存表格，不随上方时间范围/筛选变化；约每 {{ meta?.ttlHours ?? 24 }} 小时更新</div>
  </div>
</template>

<style scoped>
.panel { background: #fff; border-radius: 12px; margin: 8px 10px 0; overflow: hidden; }
.panel-head { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; padding: 13px 14px 4px; }
.panel-title { font-size: 15px; font-weight: 600; color: #323233; }
.panel-tag { font-size: 10px; color: #969799; white-space: nowrap; }
.export-row { display: flex; align-items: center; gap: 10px; padding: 10px 14px; cursor: pointer; }
.export-row:active { background: #f7f8fa; }
.export-icon { font-size: 22px; }
.export-main { flex: 1; min-width: 0; }
.export-main b { display: block; font-size: 13px; color: #323233; }
.export-main i { display: block; margin-top: 2px; font-size: 11px; color: #969799; font-style: normal; }
.export-arrow { color: #c8c9cc; }
.alert-hint { font-size: 10px; color: #969799; padding: 2px 14px 10px; line-height: 1.5; }
</style>
