<script setup lang="ts">
// 底部 TabBar 布局：路由模式高亮，safe-area 适配；顶部有全局路由切换进度条
import { ref, watch } from "vue";
import { useRoute } from "vue-router";
import SyncBadge from "@app/components/SyncBadge.vue";
import Watermark from "@app/components/Watermark.vue";

const route = useRoute();
const routeLoading = ref(false);
let hideTimer: ReturnType<typeof setTimeout> | undefined;
let minShowTimer: ReturnType<typeof setTimeout> | undefined;

// 路由切换时顶部显示加载进度条（明显可见：渐变流动动画，最短展示 350ms 避免闪烁）
watch(
  () => route.fullPath,
  () => {
    clearTimeout(hideTimer);
    clearTimeout(minShowTimer);
    routeLoading.value = true;
    minShowTimer = setTimeout(() => {
      hideTimer = setTimeout(() => (routeLoading.value = false), 50);
    }, 350);
  },
  { immediate: false }
);
</script>

<template>
  <div class="tab-layout">
    <!-- 路由切换顶部进度条 -->
    <transition name="bar-fade">
      <div v-if="routeLoading" class="route-progress"><span class="route-progress-inner" /></div>
    </transition>
    <!-- tab 页切换也用轻量淡入过渡（与 App.vue 全局过渡一致的 GPU 友好属性） -->
    <router-view v-slot="{ Component }">
      <transition name="page-fade" mode="out-in">
        <keep-alive include="HomeView,ScheduleView,PointsView,ProfileView">
          <component :is="Component" />
        </keep-alive>
      </transition>
    </router-view>
    <!-- 全局同步状态角标（同步中 / 离线缓存 / 已同步时间） -->
    <SyncBadge />
    <!-- 全局水印（用户 · 组织 · 日期，覆盖页面与弹层） -->
    <Watermark />
    <van-tabbar route safe-area-inset-bottom>
      <van-tabbar-item replace to="/home" icon="wap-home-o">首页</van-tabbar-item>
      <van-tabbar-item replace to="/schedule" icon="calendar-o">日程</van-tabbar-item>
      <van-tabbar-item replace to="/points" icon="gold-coin-o">积分</van-tabbar-item>
      <van-tabbar-item replace to="/profile" icon="user-o">我的</van-tabbar-item>
    </van-tabbar>
  </div>
</template>

<style scoped>
.tab-layout {
  min-height: 100vh;
}
.route-progress {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  z-index: 9999;
  pointer-events: none;
  overflow: hidden;
  background: rgba(25, 137, 250, 0.12);
}
.route-progress-inner {
  display: block;
  height: 100%;
  width: 40%;
  border-radius: 3px;
  background: linear-gradient(90deg, #1989fa, #36d399);
  animation: route-progress-slide 0.9s ease-in-out infinite;
}
@keyframes route-progress-slide {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(350%);
  }
}
.bar-fade-leave-active {
  transition: opacity 0.2s;
}
.bar-fade-leave-to {
  opacity: 0;
}
</style>
