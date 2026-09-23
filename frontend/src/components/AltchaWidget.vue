<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from "vue";

const props = defineProps<{
  /** challenge 接口地址；公示页传 `/api/altcha/challenge?org=<orgId>` 以应用组织难度 */
  challengeUrl?: string;
}>();

const emit = defineEmits<{
  (e: "verified", payload: string): void;
}>();

const widgetRef = ref<HTMLElement>();

function onStateChange(e: Event) {
  const detail = (e as CustomEvent).detail as { payload?: string; state?: string };
  if (detail.state === "verified" && detail.payload) {
    emit("verified", detail.payload);
  }
}

onMounted(() => {
  widgetRef.value?.addEventListener("statechange", onStateChange);
});

onBeforeUnmount(() => {
  widgetRef.value?.removeEventListener("statechange", onStateChange);
});

function reset() {
  (widgetRef.value as { reset?: () => void } | undefined)?.reset?.();
}

defineExpose({ reset });
</script>

<template>
  <altcha-widget
    ref="widgetRef"
    :challenge="props.challengeUrl || '/api/altcha/challenge'"
    name="altcha"
  />
</template>
