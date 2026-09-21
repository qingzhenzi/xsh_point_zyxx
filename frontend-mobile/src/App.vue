<template>
  <!-- 路由切换淡入过渡：低性能设备上用 opacity/transform（GPU 加速），避免生硬白屏 -->
  <router-view v-slot="{ Component, route }">
    <transition name="page-fade" mode="out-in">
      <component :is="Component" :key="route.path" />
    </transition>
  </router-view>
</template>

<style>
/* 路由过渡：轻量（只动 opacity/transform），低性能设备不卡 */
.page-fade-enter-active {
  transition: opacity 0.16s ease-out, transform 0.16s ease-out;
}
.page-fade-leave-active {
  transition: opacity 0.1s ease-in;
}
.page-fade-enter-from {
  opacity: 0;
  transform: translateY(6px);
}
.page-fade-leave-to {
  opacity: 0;
}
</style>
