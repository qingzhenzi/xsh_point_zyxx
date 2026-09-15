<script setup lang="ts">
/** RBAC 权限编辑器（移动版，对齐桌面 PermissionEditor）：按 key 第二段分组 + 模板快选 + 清空 */
import { computed } from "vue";
import { showConfirmDialog } from "vant";
import type { PermDef, PermTemplate } from "@/api";

const props = defineProps<{
  /** 权限目录（label/desc） */
  catalog: PermDef[];
  /** 默认模板（快选，可选） */
  templates?: PermTemplate[];
  /** 已选权限键 */
  modelValue: string[];
}>();

const emit = defineEmits<{ (e: "update:modelValue", v: string[]): void }>();

const permGroups = computed(() => {
  const map = new Map<string, PermDef[]>();
  for (const p of props.catalog) {
    const group = p.key.split(".")[1] ?? p.key;
    if (!map.has(group)) map.set(group, []);
    map.get(group)!.push(p);
  }
  return [...map.entries()];
});

function toggle(key: string, checked: boolean) {
  const next = checked ? [...props.modelValue, key] : props.modelValue.filter((k) => k !== key);
  emit("update:modelValue", next);
}

function applyTemplate(t: PermTemplate) {
  emit("update:modelValue", [...t.permissions]);
}

async function clearAll() {
  try {
    await showConfirmDialog({ title: "清空权限", message: "确定清空全部已选权限？" });
  } catch {
    return;
  }
  emit("update:modelValue", []);
}

function isTplActive(t: PermTemplate) {
  return JSON.stringify([...t.permissions].sort()) === JSON.stringify([...props.modelValue].sort());
}
</script>

<template>
  <div class="perm-editor">
    <div v-if="templates?.length" class="sec">
      <div class="sec-label">默认模板（点击套用）</div>
      <div class="tpl-chips">
        <span v-for="t in templates" :key="t.key" class="chip" :class="{ on: isTplActive(t) }" @click="applyTemplate(t)">
          {{ t.name }}（{{ t.permissions.length }}）
        </span>
        <span class="chip warn" @click="clearAll">清空</span>
      </div>
    </div>

    <div v-for="[group, items] in permGroups" :key="group" class="sec">
      <div class="sec-label">{{ group }}</div>
      <div v-for="p in items" :key="p.key" class="perm-item" @click="toggle(p.key, !modelValue.includes(p.key))">
        <van-icon :name="modelValue.includes(p.key) ? 'checked' : 'circle'" :color="modelValue.includes(p.key) ? '#1989fa' : '#c8c9cc'" size="18" />
        <div class="perm-main">
          <div class="perm-label">{{ p.label }}</div>
          <div class="perm-key">{{ p.key }}</div>
          <div v-if="p.desc" class="perm-desc">{{ p.desc }}</div>
        </div>
      </div>
    </div>

    <div class="perm-summary">已选 {{ modelValue.length }} / {{ catalog.length }} 项权限</div>
  </div>
</template>

<style scoped>
.sec { margin-bottom: 10px; }
.sec-label { font-size: 12px; font-weight: 600; color: #646566; padding: 8px 16px 4px; }
.tpl-chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 16px; }
.chip { padding: 6px 12px; border-radius: 14px; background: #fff; border: 1px solid #ebedf0; font-size: 12px; color: #323233; }
.chip.on { border-color: #1989fa; color: #1989fa; background: #e8f3ff; }
.chip.warn { border-color: #ee0a24; color: #ee0a24; }
.perm-item { display: flex; align-items: flex-start; gap: 10px; padding: 10px 16px; background: #fff; border-bottom: 1px solid #f7f8fa; }
.perm-item:active { background: #f2f3f5; }
.perm-item .van-icon { margin-top: 2px; }
.perm-main { flex: 1; min-width: 0; }
.perm-label { font-size: 14px; color: #323233; }
.perm-key { font-family: monospace; font-size: 11px; color: #1989fa; margin-top: 1px; }
.perm-desc { font-size: 11px; color: #969799; margin-top: 2px; }
.perm-summary { text-align: center; font-size: 12px; color: #969799; padding: 12px 0; }
</style>
