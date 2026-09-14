<script setup lang="ts">
import { computed } from "vue";
import type { PermDef, PermTemplate } from "@/api";

const props = defineProps<{
  /** 权限目录（label/desc） */
  catalog: PermDef[];
  /** 默认模板（快选） */
  templates?: PermTemplate[];
  /** 已选权限键 */
  modelValue: string[];
}>();

const emit = defineEmits<{ (e: "update:modelValue", v: string[]): void }>();

const permGroups = computed(() => {
  // 按 key 前缀分组（org.member.manage → 成员类），无前缀则归"其他"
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
</script>

<template>
  <div class="perm-editor">
    <!-- 默认模板快选 -->
    <div v-if="templates?.length" class="perm-templates">
      <div class="perm-row-label">默认模板（点击套用）</div>
      <div class="perm-template-list">
        <el-tag
          v-for="t in templates"
          :key="t.key"
          class="perm-template-tag"
          :type="JSON.stringify([...t.permissions].sort()) === JSON.stringify([...modelValue].sort()) ? 'primary' : 'info'"
          effect="plain"
          style="cursor: pointer"
          :title="`${t.description}（${t.permissions.length} 项）`"
          @click="applyTemplate(t)"
        >
          {{ t.name }}
        </el-tag>
        <el-tag class="perm-template-tag" effect="plain" type="warning" style="cursor: pointer" @click="emit('update:modelValue', [])">
          清空
        </el-tag>
      </div>
    </div>

    <!-- 权限清单 -->
    <div v-for="[group, items] in permGroups" :key="group" class="perm-group">
      <div class="perm-row-label">{{ group }}</div>
      <div v-for="p in items" :key="p.key" class="perm-item">
        <el-checkbox
          :model-value="modelValue.includes(p.key)"
          @update:model-value="(v: unknown) => toggle(p.key, !!v)"
        >
          <span class="perm-label">{{ p.label }}</span>
          <el-text type="info" size="small" class="perm-desc">{{ p.desc }}</el-text>
        </el-checkbox>
      </div>
    </div>

    <div class="perm-summary">已选 {{ modelValue.length }} / {{ catalog.length }} 项权限</div>
  </div>
</template>

<style scoped>
.perm-templates {
  margin-bottom: 12px;
}
.perm-row-label {
  font-size: 12px;
  color: #909399;
  margin-bottom: 6px;
}
.perm-template-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.perm-template-tag {
  font-size: 13px;
  padding: 4px 10px;
}
.perm-group {
  margin-bottom: 10px;
}
.perm-item {
  padding: 2px 0;
}
.perm-label {
  font-weight: 600;
}
.perm-desc {
  margin-left: 8px;
}
.perm-summary {
  margin-top: 8px;
  color: #909399;
  font-size: 12px;
  text-align: right;
}
</style>
