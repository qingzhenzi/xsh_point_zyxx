<script setup lang="ts">
/**
 * 轻量成员多选（无模板覆盖编辑）：用于代打卡人等纯成员授权场景。
 * 数据源 /org/manage/schedule/targets?kind=member（仅需日程读权限）。
 * v-model 为 { id, name }[]，preset 用于预置选项（如已有授权，避免分页搜索丢项）。
 */
import { computed, onMounted, ref } from "vue";
import { orgApi } from "@/api";
import HighlightText from "@app/components/HighlightText.vue";

export type PickItem = { id: string; name: string; description?: string | null };

const props = defineProps<{ orgId: string; preset?: PickItem[] }>();
const selected = defineModel<PickItem[]>({ default: () => [] });

const kw = ref("");
const searching = ref(false);
const options = ref<PickItem[]>([]);
let timer: ReturnType<typeof setTimeout> | undefined;

let seq = 0;
async function search() {
  const s = ++seq; // 竞态守卫：快速输入时丢弃旧响应
  searching.value = true;
  try {
    const data = await orgApi.scheduleTargets(props.orgId, { kind: "member", page: 1, pageSize: 50, ...(kw.value ? { q: kw.value } : {}) });
    if (s !== seq) return;
    // 合并预置/已加载项，避免搜索分页丢掉已选项
    const map = new Map<string, PickItem>();
    for (const o of [...(props.preset ?? []), ...options.value]) map.set(o.id, o);
    for (const it of data.list) if (!map.has(it.id)) map.set(it.id, it);
    options.value = [...map.values()];
  } finally {
    if (s === seq) searching.value = false;
  }
}
onMounted(search);
function onSearch() {
  clearTimeout(timer);
  timer = setTimeout(search, 300);
}
const pickedIds = computed(() => new Set(selected.value.map((s) => s.id)));
function toggle(o: PickItem) {
  selected.value = pickedIds.value.has(o.id) ? selected.value.filter((s) => s.id !== o.id) : [...selected.value, { id: o.id, name: o.name }];
}
</script>

<template>
  <van-search v-model="kw" placeholder="搜索成员姓名" @update:model-value="onSearch" />
  <div v-if="selected.length" class="chips">
    <span v-for="s in selected" :key="s.id" class="chip on" @click="toggle(s)">
      {{ s.name }} <van-icon name="close" />
    </span>
  </div>
  <div v-if="searching && !options.length" class="picker-loading">加载中…</div>
  <van-empty
    v-else-if="!options.length"
    :description="kw ? `没有找到「${kw}」` : '暂无可选成员'"
    :image-size="50"
  >
    <van-button v-if="kw" size="small" round plain type="primary" @click="kw = ''; onSearch()">清除搜索</van-button>
  </van-empty>
  <div class="pick-count" v-if="options.length && kw">找到 {{ options.length }} 位成员</div>
  <div v-for="o in options" :key="o.id" class="pick-row" @click="toggle(o)">
    <div class="pick-info">
      <span class="pick-name"><HighlightText :text="o.name" :query="kw" /></span>
      <span v-if="o.description" class="pick-desc"><HighlightText :text="o.description" :query="kw" /></span>
    </div>
    <van-icon :name="pickedIds.has(o.id) ? 'checked' : 'circle'" :color="pickedIds.has(o.id) ? '#1989fa' : '#c8c9cc'" size="20" />
  </div>
</template>

<style scoped>
.chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 16px 8px; }
.chip { padding: 6px 12px; border-radius: 14px; background: #f7f8fa; font-size: 13px; color: #323233; border: 1px solid #ebedf0; }
.chip.on { background: #e8f3ff; color: #1989fa; border-color: #1989fa; }
.pick-row { display: flex; align-items: center; justify-content: space-between; padding: 11px 16px; border-bottom: 1px solid #f2f3f5; }
.pick-info { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.pick-name { font-size: 14px; color: #323233; }
.pick-desc { font-size: 12px; color: #969799; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pick-count { padding: 8px 16px 0; font-size: 12px; color: #969799; }
.picker-loading { text-align: center; color: #969799; font-size: 13px; padding: 24px 0; }
</style>
