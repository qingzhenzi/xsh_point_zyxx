import { defineStore } from "pinia";
import { ref } from "vue";

/**
 * AI 悬浮窗 UI 状态（跨页面共享）。
 * - panelOpen：浮层是否打开；TabLayout 的 AgentDock 消费
 * - pendingCount：待人工确认的方案数；悬浮球/入口上显示红点，关闭浮层也能看到
 * 注意：这里只放 UI 状态，不放对话内容；对话在 IndexedDB，按用户隔离。
 */
export const useAgentUi = defineStore("agentUi", () => {
  const panelOpen = ref(false);
  const pendingCount = ref(0);

  function open() {
    panelOpen.value = true;
  }

  function close() {
    panelOpen.value = false;
  }

  function toggle() {
    panelOpen.value = !panelOpen.value;
  }

  function setPending(n: number) {
    pendingCount.value = Math.max(0, Math.floor(Number(n) || 0));
  }

  return { panelOpen, pendingCount, open, close, toggle, setPending };
});
