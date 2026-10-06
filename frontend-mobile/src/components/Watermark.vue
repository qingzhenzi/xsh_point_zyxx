<script setup lang="ts">
// 全局水印：登录用户名 + 组织名 + 日期，平铺半透明，pointer-events:none 不影响交互。
// 覆盖页面与弹层（z-index 高于 vant popup/toast），截图可溯源。
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useAuthStore } from "@/stores/auth";
import { useOrgCtx } from "@app/stores/orgctx";

const auth = useAuthStore();
const ctx = useOrgCtx();

const bg = ref("");
let dayTimer: ReturnType<typeof setInterval> | undefined;
let lastDay = "";

function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function render() {
  const name = auth.user?.name?.trim() || "";
  const org = ctx.org?.name?.trim() || "";
  const day = today();
  if (!name && !org) {
    bg.value = "";
    return;
  }
  // 跨天重绘日期（定时器兜底，长驻页面也能更新）
  if (bg.value && day === lastDay) return;
  lastDay = day;

  const tile = document.createElement("canvas");
  tile.width = 240;
  tile.height = 170;
  const c = tile.getContext("2d");
  if (!c) return;
  c.translate(tile.width / 2, tile.height / 2);
  c.rotate((-20 * Math.PI) / 180);
  c.font = "12px -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif";
  c.textAlign = "center";
  c.fillStyle = "rgba(120, 120, 120, 0.16)";
  const lines = [name, org, day].filter(Boolean);
  lines.forEach((l, i) => c.fillText(l, 0, (i - (lines.length - 1) / 2) * 15));
  bg.value = `url(${tile.toDataURL("image/png")})`;
}

watch([() => auth.user, () => ctx.org], () => render(), { deep: false });

onMounted(() => {
  render();
  dayTimer = setInterval(render, 60_000);
});
onBeforeUnmount(() => {
  if (dayTimer) clearInterval(dayTimer);
});
</script>

<template>
  <div v-if="bg" class="app-watermark" :style="{ backgroundImage: bg }" aria-hidden="true"></div>
</template>

<style scoped>
.app-watermark {
  position: fixed;
  inset: 0;
  z-index: 2400;
  pointer-events: none;
  background-repeat: repeat;
  /* 原始 tile 尺寸 240x170 */
  background-size: 240px 170px;
}
</style>
