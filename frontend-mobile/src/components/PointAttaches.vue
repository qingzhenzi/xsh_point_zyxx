<script setup lang="ts">
/** 积分流水附件列表：图片点击预览（showImagePreview），其他/下载走 ?download=1 */
import { showToast, showImagePreview } from "vant";
import { orgApi, type PointLogAttachment } from "@/api";

const props = defineProps<{ attachments: PointLogAttachment[] }>();

function preview(att: PointLogAttachment) {
  if (att.mimeType.startsWith("image/")) {
    showImagePreview([orgApi.attachmentUrl(att.id)]);
  } else {
    window.open(orgApi.attachmentUrl(att.id, true));
  }
}

function download(att: PointLogAttachment) {
  if (!att.id) return showToast("附件不可用");
  const a = document.createElement("a");
  a.href = orgApi.attachmentUrl(att.id, true);
  a.click();
}

function fmtSize(n: number) {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)}KB`;
  return `${n}B`;
}
</script>

<template>
  <div class="attach-list">
    <div v-for="att in attachments" :key="att.id" class="attach-row" @click="preview(att)">
      <van-icon :name="att.mimeType.startsWith('image/') ? 'photo-o' : 'description-o'" size="18" color="#1989fa" />
      <span class="attach-name">{{ att.fileName }}</span>
      <span class="attach-size">{{ fmtSize(att.fileSize) }}</span>
      <van-icon name="down" size="16" color="#969799" @click.stop="download(att)" />
    </div>
  </div>
</template>

<style scoped>
.attach-list { padding: 4px 0; }
.attach-row { display: flex; align-items: center; gap: 8px; padding: 8px 0; border-bottom: 1px solid #f7f8fa; }
.attach-row:last-child { border-bottom: none; }
.attach-row:active { background: #f7f8fa; }
.attach-name { flex: 1; min-width: 0; font-size: 13px; color: #323233; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.attach-size { font-size: 11px; color: #c8c9cc; flex-shrink: 0; }
</style>
