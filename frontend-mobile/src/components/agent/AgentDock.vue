<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import AgentChat from "@app/components/agent/AgentChat.vue";
import { useAgentUi } from "@app/stores/agentUi";
import { useAuthStore } from "@/stores/auth";
import { countPendingActions } from "@app/agent/history";

/**
 * 全局 AI 悬浮球 + 浮层聊天。
 * - 球可拖动（位置存本机 localStorage），点一下打开浮层；
 * - 浮层打开时页面被 body.agent-open 锁滚动，关闭后回到原页面；
 * - 待确认方案数显示在球上的红点，不用打开也知道有待办。
 */
const route = useRoute();
const router = useRouter();
const ui = useAgentUi();
const auth = useAuthStore();

const POS_KEY = "m:agent:fab";
const BALL = 56;
const pos = ref({ left: 0, top: 0 });
const ready = ref(false);

let drag: { id: number; startX: number; startY: number; left: number; top: number; moved: boolean } | null = null;
let lastPointerAt = 0;

function clamp(left: number, top: number) {
  const maxLeft = Math.max(8, window.innerWidth - BALL - 8);
  const maxTop = Math.max(8, window.innerHeight - BALL - 8);
  return {
    left: Math.min(maxLeft, Math.max(8, left)),
    top: Math.min(maxTop, Math.max(8, top)),
  };
}

function initPosition() {
  let saved: { left?: number; top?: number } | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(POS_KEY) || "null") as { left?: number; top?: number } | null;
  } catch {
    saved = null;
  }
  if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
    // 先按旧视口 clamp，再在下一帧按新视口校正
    pos.value = clamp(Number(saved.left), Number(saved.top));
  } else {
    pos.value = clamp(window.innerWidth - BALL - 14, window.innerHeight - BALL - 96);
  }
  ready.value = true;
}

function savePosition() {
  try {
    localStorage.setItem(POS_KEY, JSON.stringify(pos.value));
  } catch {
    /* 忽略 */
  }
}

function onResize() {
  pos.value = clamp(pos.value.left, pos.value.top);
}

function onPointerDown(e: PointerEvent) {
  if (e.pointerType === "mouse" && e.button !== 0) return;
  drag = {
    id: e.pointerId,
    startX: e.clientX,
    startY: e.clientY,
    left: pos.value.left,
    top: pos.value.top,
    moved: false,
  };
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
}

function onPointerMove(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id) return;
  const dx = e.clientX - drag.startX;
  const dy = e.clientY - drag.startY;
  if (!drag.moved && Math.hypot(dx, dy) > 6) drag.moved = true;
  if (!drag.moved) return;
  e.preventDefault();
  pos.value = clamp(drag.left + dx, drag.top + dy);
}

function onPointerUp(e: PointerEvent) {
  if (!drag || e.pointerId !== drag.id) return;
  const wasDrag = drag.moved;
  drag = null;
  lastPointerAt = Date.now();
  if (wasDrag) {
    savePosition();
    return;
  }
  ui.toggle();
}

/** 键盘/读屏激活走 click；鼠标/触摸的 click 紧跟在 pointerup 后，忽略避免二次切换 */
function onClick() {
  if (Date.now() - lastPointerAt < 600) return;
  ui.toggle();
}

function onPointerCancel() {
  drag = null;
}

function expand() {
  ui.close();
  router.push("/assistant");
}

watch(
  () => route.fullPath,
  () => {
    // 切页面时收起浮层，避免挡住新页面；待确认数字仍保留在球上
    if (ui.panelOpen) ui.close();
  }
);

onMounted(() => {
  initPosition();
  window.addEventListener("resize", onResize);
  window.addEventListener("orientationchange", onResize);
  // 刷新/重新登录后也从 IndexedDB 恢复待确认数字，不必先打开浮层
  void countPendingActions(auth.user?.id ?? "anon").then((n) => ui.setPending(n));
});

onBeforeUnmount(() => {
  window.removeEventListener("resize", onResize);
  window.removeEventListener("orientationchange", onResize);
});
</script>

<template>
  <Teleport to="body">
    <button
      v-if="ready && !ui.panelOpen"
      type="button"
      class="agent-dock-ball"
      :style="{ left: `${pos.left}px`, top: `${pos.top}px` }"
      :aria-label="ui.pendingCount ? `打开本机助手，${ui.pendingCount} 个待确认操作` : '打开本机助手'"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerCancel"
      @click="onClick"
    >
      <span class="dock-ring" aria-hidden="true" />
      <van-icon name="chat-o" size="22" />
      <span class="dock-text">AI</span>
      <span v-if="ui.pendingCount" class="dock-badge">{{ ui.pendingCount > 9 ? "9+" : ui.pendingCount }}</span>
    </button>

    <transition name="agent-panel-pop">
      <div v-if="ui.panelOpen" class="agent-panel-wrap" role="dialog" aria-label="本机助手">
        <AgentChat variant="panel" @close="ui.close()" @expand="expand" />
      </div>
    </transition>
  </Teleport>
</template>

<style scoped>
.agent-dock-ball {
  position: fixed;
  z-index: 1850;
  width: 56px;
  height: 56px;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  color: #fff;
  background: linear-gradient(135deg, #1989fa 0%, #5b6cff 55%, #8b5cf6 100%);
  box-shadow: 0 8px 22px rgba(59, 91, 219, 0.4), 0 2px 6px rgba(0, 0, 0, 0.14);
  cursor: pointer;
  touch-action: none;
  -webkit-tap-highlight-color: transparent;
  user-select: none;
}
.agent-dock-ball .van-icon {
  flex: none;
}
.dock-text {
  font-size: 12px;
  font-weight: 800;
  letter-spacing: 0.3px;
  line-height: 1;
}
.dock-ring {
  position: absolute;
  inset: -4px;
  border-radius: 999px;
  border: 1.5px solid rgba(99, 102, 241, 0.35);
  animation: dock-pulse 2.6s ease-out infinite;
  pointer-events: none;
}
.dock-badge {
  position: absolute;
  top: -4px;
  right: -4px;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: 999px;
  border: 2px solid #fff;
  background: #ee0a24;
  color: #fff;
  font-size: 10px;
  font-weight: 700;
  line-height: 16px;
  text-align: center;
  box-sizing: border-box;
}
@keyframes dock-pulse {
  0% {
    transform: scale(0.96);
    opacity: 0.65;
  }
  70% {
    transform: scale(1.16);
    opacity: 0;
  }
  100% {
    opacity: 0;
  }
}

.agent-panel-wrap {
  position: fixed;
  right: 8px;
  bottom: calc(8px + env(safe-area-inset-bottom));
  z-index: 1950;
  width: min(calc(100vw - 16px), 430px);
  height: min(74dvh, 660px);
  border-radius: 18px;
  overflow: hidden;
  background: #f5f7fb;
  box-shadow: 0 18px 60px rgba(15, 23, 42, 0.28);
}
.agent-panel-pop-enter-active,
.agent-panel-pop-leave-active {
  transition: opacity 0.16s ease, transform 0.18s ease;
}
.agent-panel-pop-enter-from,
.agent-panel-pop-leave-to {
  opacity: 0;
  transform: translateY(12px) scale(0.98);
}
@media (max-height: 620px) {
  .agent-panel-wrap {
    height: min(88dvh, 560px);
  }
}
@media (prefers-reduced-motion: reduce) {
  .dock-ring {
    animation: none;
  }
  .agent-panel-pop-enter-active,
  .agent-panel-pop-leave-active {
    transition: opacity 0.15s;
  }
}
</style>
