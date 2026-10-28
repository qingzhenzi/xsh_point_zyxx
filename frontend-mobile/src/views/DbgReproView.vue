<script setup lang="ts">
/** 最小复现:van-dropdown-menu 递归更新 —— ?v= 变体二分 */
import { ref } from "vue";
import { useRoute } from "vue-router";

const route = useRoute();
const v = String(route.query.v ?? "base");

const qDirection = ref("");
const list = ref<number[]>([]);
const slotOpts = ref([{ text: "全部时段", value: "" }, { text: "早读", value: "s1" }]);

function reload() {
  list.value = [];
  setTimeout(() => { list.value = [1, 2, 3]; }, 300);
}
reload();
</script>

<template>
  <div>
    <van-nav-bar :title="`复现${v}`" left-arrow fixed placeholder safe-area-inset-top />
    <!-- v=base: 1个下拉,ref options,@change -->
    <van-dropdown-menu v-if="v === 'base'">
      <van-dropdown-item v-model="qDirection" :options="slotOpts" @change="reload" />
    </van-dropdown-menu>
    <!-- v=nochange: 1个下拉,无 @change -->
    <van-dropdown-menu v-else-if="v === 'nochange'">
      <van-dropdown-item v-model="qDirection" :options="slotOpts" />
    </van-dropdown-menu>
    <!-- v=static: options 用非响应式常量 -->
    <van-dropdown-menu v-else-if="v === 'static'">
      <van-dropdown-item v-model="qDirection" :options="[{ text: '全部时段', value: '' }, { text: '早读', value: 's1' }]" />
    </van-dropdown-menu>
    <!-- v=two: 2个下拉,ref options,无 change -->
    <van-dropdown-menu v-else-if="v === 'two'">
      <van-dropdown-item v-model="qDirection" :options="slotOpts" />
      <van-dropdown-item v-model="qDirection" :options="slotOpts" />
    </van-dropdown-menu>
    <div class="m-card" v-for="n in list" :key="n">row {{ n }}</div>
  </div>
</template>
