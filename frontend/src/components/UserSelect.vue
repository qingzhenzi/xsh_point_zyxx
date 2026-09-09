<script setup lang="ts">
import { onMounted, ref } from "vue";
import { userApi, type User } from "@/api";

/**
 * 系统用户远程搜索选择器
 * 用于把组织成员绑定到系统账号（需要 admin+ 权限调用 /user/manage）
 */
const props = defineProps<{ width?: string; placeholder?: string }>();

const modelValue = defineModel<string | null>({ default: null });

const options = ref<User[]>([]);
const loading = ref(false);

async function search(query: string) {
  loading.value = true;
  try {
    const data = await userApi.list({ q: query || undefined, page: 1, pageSize: 30 });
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
    :placeholder="props.placeholder ?? '输入姓名/邮箱搜索系统用户'"
    :style="{ width: props.width ?? '100%' }"
  >
    <el-option
      v-for="u in options"
      :key="u.id"
      :label="`${u.name}（${u.email}）`"
      :value="u.id"
    />
  </el-select>
</template>
