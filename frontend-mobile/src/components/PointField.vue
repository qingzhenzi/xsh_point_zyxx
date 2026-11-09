<script setup lang="ts">
/**
 * 积分分值输入框（支持小数，移动端弹出带小数点的键盘）。
 *
 * 为什么不用 v-model.number + type="number"：
 * Vue 的 .number 修饰符在输入 "10." / "0." 这种中间态时会立刻 parseFloat 成 10 / 0
 * 并写回输入框，小数点被“吃掉”，导致用户无法输入小数。
 * 这里用内部字符串 draft 作为输入真相，只在值可解析时向外 emit 数字，
 * 失焦时再规范化，保证 "0." → "0.5" 能正常输入。
 */
import { ref, watch } from "vue";

const props = withDefaults(
  defineProps<{
    modelValue?: number | null;
    label?: string;
    placeholder?: string;
    disabled?: boolean;
    /** true：清空时 emit undefined（选填字段）；false：清空时 emit 0 */
    optional?: boolean;
    /** 输入框宽度（透传 van-field） */
    inputWidth?: string;
    class?: string;
  }>(),
  { optional: false }
);

const emit = defineEmits<{ (e: "update:modelValue", v: number | undefined): void }>();

const draft = ref(props.modelValue == null ? "" : String(props.modelValue));
let focused = false;

/** 外部值变化（非聚焦时）同步到 draft */
watch(
  () => props.modelValue,
  (v) => {
    if (focused) return;
    const s = v == null ? "" : String(v);
    if (s !== draft.value) draft.value = s;
  }
);

/** 过滤非法字符，只保留一个负号与一个小数点 */
function sanitize(raw: string): string {
  let t = String(raw ?? "").replace(/[^\d.-]/g, "");
  const neg = t.startsWith("-");
  t = t.replace(/-/g, "");
  const dot = t.indexOf(".");
  if (dot >= 0) t = t.slice(0, dot + 1) + t.slice(dot + 1).replace(/\./g, "");
  return (neg ? "-" : "") + t;
}

function emitEmpty() {
  emit("update:modelValue", props.optional ? undefined : 0);
}

function onInput(raw: string) {
  const t = sanitize(raw);
  draft.value = t;
  const trimmed = t.trim();
  if (trimmed === "" || trimmed === "-" || trimmed === "." || trimmed === "-.") {
    emitEmpty();
    return;
  }
  const n = Number(trimmed);
  if (Number.isFinite(n)) emit("update:modelValue", n);
}

function onFocus() {
  focused = true;
}

function onBlur() {
  focused = false;
  const trimmed = draft.value.trim();
  if (trimmed === "" || trimmed === "-" || trimmed === "." || trimmed === "-." || !Number.isFinite(Number(trimmed))) {
    draft.value = "";
    emitEmpty();
    return;
  }
  const n = Number(trimmed);
  draft.value = String(n);
  emit("update:modelValue", n);
}
</script>

<template>
  <van-field
    :model-value="draft"
    type="text"
    inputmode="decimal"
    :label="label"
    :placeholder="placeholder"
    :disabled="disabled"
    :input-width="inputWidth"
    :class="props.class"
    @update:model-value="onInput"
    @focus="onFocus"
    @blur="onBlur"
  />
</template>
