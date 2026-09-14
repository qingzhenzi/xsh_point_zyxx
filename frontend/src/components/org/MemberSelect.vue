<script setup lang="ts">
import { onMounted, ref } from "vue";
import { orgApi, type OrgMember } from "@/api";

/**
 * 组织成员远程搜索选择器（大数据量下按姓名模糊查询）
 */
const props = defineProps<{ orgId: string; width?: string; placeholder?: string }>();

const modelValue = defineModel<string>({ default: "" });
const emit = defineEmits<{ (e: "change", value: string): void }>();

const options = ref<OrgMember[]>([]);
const loading = ref(false);

/** 远程搜索：输入时按姓名模糊查询 */
async function search(query: string) {
  loading.value = true;
  try {
    const data = await orgApi.listUsers(props.orgId, {
      q: query || undefined,
      page: 1,
      pageSize: 30,
    });
    options.value = data.list;
  } catch {
    options.value = [];
  } finally {
    loading.value = false;
  }
}

onMounted(() => search(""));
</script>

<template>
  <el-select
    v-model="modelValue"
    remote
    filterable
    clearable
    :remote-method="search"
    :loading="loading"
    :placeholder="props.placeholder ?? '输入姓名搜索成员'"
    :style="{ width: props.width ?? '100%' }"
    @change="(v: string) => emit('change', v)"
  >
    <el-option v-for="u in options" :key="u.id" :label="u.name" :value="u.id" />
  </el-select>
</template>
