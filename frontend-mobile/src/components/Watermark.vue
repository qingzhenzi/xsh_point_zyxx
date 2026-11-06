<script setup lang="ts">
// 全局水印：登录用户名+用户ID尾号 / 组织名+组织ID尾号 / 日期，平铺半透明，pointer-events:none 不影响交互。
// 覆盖页面与弹层（z-index 高于 vant popup/toast），截图可溯源；姓名可能重名，ID尾号可唯一定位账号/组织。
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
  const uid = String(auth.user?.id ?? "").slice(-8);
  const org = ctx.org?.name?.trim() || "";
  const oid = String(ctx.orgId ?? "").slice(-8);
  const day = today();
  if (!name && !org) {
    bg.value = "";
    return;
  }
  // 跨天重绘日期（定时器兜底，长驻页面也能更新）
  if (bg.value && day === lastDay) return;
  lastDay = day;

  const tile = document.createElement("canvas");
  tile.width = 300;
  tile.height = 230;
  const c = tile.getContext("2d");
  if (!c) return;
  c.translate(tile.width / 2, tile.height / 2);
  c.rotate((-20 * Math.PI) / 180);
  c.font = "10.5px -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif";
  c.textAlign = "center";
  c.fillStyle = "rgba(110, 110, 110, 0.055)";
  // 每行自带上下文：被平铺裁切时单独一行也可溯源
  const lines = [uid ? `${name}#${uid}` : name, oid ? `${org}#${oid}` : org, day].filter(Boolean);
  lines.forEach((l, i) => c.fillText(l, 0, (i - (lines.length - 1) / 2) * 13));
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
  background-size: 300px 230px;
}
</style>
