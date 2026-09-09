<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from "vue";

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
    challenge="/api/altcha/challenge"
    name="altcha"
  />
</template>
