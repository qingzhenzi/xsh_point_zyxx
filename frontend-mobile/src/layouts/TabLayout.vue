<script setup lang="ts">
// 底部 TabBar 布局：路由模式高亮，safe-area 适配
</script>

<template>
  <div class="tab-layout">
    <router-view v-slot="{ Component }">
      <keep-alive include="HomeView,ScheduleView,PointsView,ProfileView">
        <component :is="Component" />
      </keep-alive>
    </router-view>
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
</style>
