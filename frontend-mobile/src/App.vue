<template>
  <!-- 路由切换淡入过渡：低性能设备上用 opacity/transform（GPU 加速），避免生硬白屏。
       这里不能按 route.path 给 layout 加 key：那会让 TabLayout 每次切 Tab 都重建，
       keep-alive、滚动位置、全局监听全部失效。页面级 key 由 TabLayout 内部处理。 -->
  <router-view v-slot="{ Component }">
    <transition name="page-fade" mode="out-in">
      <component :is="Component" />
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
