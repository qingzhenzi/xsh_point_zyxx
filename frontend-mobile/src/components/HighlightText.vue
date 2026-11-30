<script setup lang="ts">
/** 搜索命中高亮文本：把 query 的字面命中片段包成 <mark>，其余原样输出 */
import { computed } from "vue";
import { highlightSegments } from "@app/utils/highlight";

const props = defineProps<{
  text?: string | null;
  query?: string | null;
}>();

const segments = computed(() => highlightSegments(props.text ?? "", props.query ?? ""));
</script>

<template>
  <span class="hl-text"
    ><template v-for="(s, i) in segments" :key="i"
      ><mark v-if="s.hit" class="hl-hit">{{ s.text }}</mark
      ><template v-else>{{ s.text }}</template></template
    ></span
  >
</template>

<style scoped>
.hl-text {
  min-width: 0;
}
.hl-hit {
  background: #dbeafe;
  color: #1d4ed8;
  border-radius: 2px;
  padding: 0 1px;
  font-weight: 600;
}
</style>
