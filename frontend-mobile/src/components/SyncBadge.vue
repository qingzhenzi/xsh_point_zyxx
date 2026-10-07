<script setup lang="ts">
// 全局同步状态角标：让用户随时知道「数据什么时候来的 / 是不是缓存 / 有没有在同步」
// placement：tabbar = 主布局底部（默认）；top = 无 tabbar 页面（如公示页）顶部右侧
import { computed } from "vue";
import { useSyncStatus } from "@app/stores/sync";

const props = defineProps<{ placement?: "tabbar" | "top" }>();

const s = useSyncStatus();

function fmtTime(t: number) {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const label = computed(() => {
  if (s.pending > 0) return "同步中…";
  if (s.offline) return "离线 · 展示缓存数据";
  if (s.degraded) return "缓存数据 · 可能不是最新";
  if (!s.lastOkAt) return "";
  return `已同步 ${fmtTime(s.lastOkAt)}`;
});
</script>

<template>
  <transition name="sync-fade">
    <div
      v-if="label"
      class="sync-badge"
      :class="{ warn: s.offline || s.degraded, busy: s.pending > 0, top: props.placement === 'top' }"
      aria-live="polite"
    >
      <span v-if="s.pending > 0" class="spinner" />
      {{ label }}
    </div>
  </transition>
</template>

<style scoped>
.sync-badge {
  position: fixed;
  right: 10px;
  bottom: calc(52px + env(safe-area-inset-bottom) + 10px);
  z-index: 1900;
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 10px;
  line-height: 1.5;
  color: #969799;
  background: rgba(255, 255, 255, 0.92);
  box-shadow: 0 1px 6px rgba(0, 0, 0, 0.12);
  pointer-events: none;
  max-width: 70vw;
}
.sync-badge.warn {
  color: #ee6a23;
  background: rgba(255, 247, 240, 0.96);
}
.sync-badge.top {
  top: calc(10px + env(safe-area-inset-top));
  bottom: auto;
}
.sync-badge.busy {
  color: #1989fa;
}
.spinner {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  border: 1.5px solid rgba(25, 137, 250, 0.25);
  border-top-color: #1989fa;
  animation: sync-spin 0.8s linear infinite;
  flex: none;
}
@keyframes sync-spin {
  to {
    transform: rotate(360deg);
  }
}
.sync-fade-enter-active,
.sync-fade-leave-active {
  transition: opacity 0.2s;
}
.sync-fade-enter-from,
.sync-fade-leave-to {
  opacity: 0;
}
</style>
