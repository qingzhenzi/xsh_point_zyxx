<script setup lang="ts">
// 全屏助手页：聊天能力在 AgentChat 中复用（悬浮窗 / 全屏共用同一套逻辑）
import AgentChat from "@app/components/agent/AgentChat.vue";
</script>

<template>
  <AgentChat variant="page" />
</template>
