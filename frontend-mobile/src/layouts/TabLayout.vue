<script setup lang="ts">
// 底部 TabBar 布局：路由模式高亮，safe-area 适配；顶部有全局路由切换进度条
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import SyncBadge from "@app/components/SyncBadge.vue";
import Watermark from "@app/components/Watermark.vue";

const route = useRoute();
const router = useRouter();
const routeLoading = ref(false);
let hideTimer: ReturnType<typeof setTimeout> | undefined;
let minShowTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * 只在四个主 Tab 显示底部导航。
 * 详情页/全屏表单不再被 TabBar 占掉底部空间，也避免底部操作栏与 TabBar 重叠、误触切页。
 */
const showTabbar = computed(() => route.meta.tabbar === true);

/** 每个 Tab 记住自己的滚动位置；详情页返回时恢复，而不是回到顶部/继承上一个页面的位置 */
const scrollPositions = new Map<string, number>();

/** 滚动时实时记录当前 Tab 的位置：路由切换后再读 window.scrollY 会被浏览器钳成 0 */
function rememberScroll() {
  if (route.meta.tabbar) scrollPositions.set(route.path, window.scrollY);
}
onMounted(() => window.addEventListener("scroll", rememberScroll, { passive: true }));

/**
 * 路由确认后恢复目标位置。不能放在 route.fullPath 的 watch 里：
 * 页面过渡/keep-alive 激活期间滚动会被浏览器重置，且切换瞬间读不到旧位置。
 */
const removeAfterEach = router.afterEach((to) => {
  const target = to.meta.tabbar ? (scrollPositions.get(to.path) ?? 0) : 0;
  // 等过渡与 keep-alive 激活完成；再补一次，兼容目标页首屏高度未展开
  setTimeout(() => window.scrollTo(0, target), 0);
  setTimeout(() => window.scrollTo(0, target), 220);
});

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

onBeforeUnmount(() => {
  clearTimeout(hideTimer);
  clearTimeout(minShowTimer);
  window.removeEventListener("scroll", rememberScroll);
  removeAfterEach();
});
</script>

<template>
  <div class="tab-layout" :class="{ 'no-tabbar': !showTabbar }">
    <!-- 路由切换顶部进度条 -->
    <transition name="bar-fade">
      <div v-if="routeLoading" class="route-progress"><span class="route-progress-inner" /></div>
    </transition>
    <!-- tab 页切换也用轻量淡入过渡（与 App.vue 全局过渡一致的 GPU 友好属性） -->
    <router-view v-slot="{ Component }">
      <transition name="page-fade" mode="out-in">
        <!-- 积分流水用 name 作 key：它的筛选条件会 router.replace 到 query，
             若 key 含 fullPath，每次筛选都会整页重建（丢勾选/滚动/重复请求）。
             其他非 TabBar 页仍按 fullPath 重建，保持原有“换参数即重置页面”的行为。 -->
        <keep-alive include="HomeView,ScheduleView,PointsView,ProfileView">
          <component :is="Component" :key="route.meta.tabbar || route.name === 'orgLogs' ? String(route.name) : route.fullPath" />
        </keep-alive>
      </transition>
    </router-view>
    <!-- 全局同步状态角标（同步中 / 离线缓存 / 已同步时间）；全屏助手页不显示，避免压住输入框 -->
    <SyncBadge v-if="!route.meta.fullscreen" :bottom="showTabbar ? 'tabbar' : 'page'" />
    <!-- 全局水印（用户 · 组织 · 日期，覆盖页面与弹层） -->
    <Watermark />
    <van-tabbar v-if="showTabbar" route safe-area-inset-bottom>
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
  min-height: 100dvh;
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
