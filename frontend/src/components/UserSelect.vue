<script setup lang="ts">
import { onMounted, ref } from "vue";
import { orgApi } from "@/api";

/**
 * 系统用户远程搜索选择器（成员绑定系统账号用）
 * 走 /org/manage/user/bind-candidates（member.manage 门，非 owner 管理员也能绑定），
 * 自动排除已绑定到本组织的账号。邀请组织用户另用 candidates（owner 门）。
 */
const props = defineProps<{ orgId: string; width?: string; placeholder?: string }>();

const modelValue = defineModel<string | null>({ default: null });

interface Candidate {
  id: string;
  name: string;
  email: string;
  prems: string;
}
const options = ref<Candidate[]>([]);
const loading = ref(false);

async function search(query: string) {
  loading.value = true;
  try {
    const data = await orgApi.bindCandidates(props.orgId, query || undefined);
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
