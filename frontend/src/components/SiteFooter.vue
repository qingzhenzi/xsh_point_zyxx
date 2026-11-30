<script setup lang="ts">
/**
 * 全局版权/许可声明（桌面端与移动端共用）。
 * AGPL-3.0 要求交互式界面展示版权与许可证信息，并提供获取源代码的入口。
 */
const year = new Date().getFullYear();
const repo = "https://github.com/qingzhenzi/xsh_point_zyxx";
const licenseUrl = `${repo}/blob/main/LICENSE`;
</script>

<template>
  <footer class="site-footer">
    <div class="site-footer-line">
      © {{ year }} qingzhenzi ·
      <a :href="licenseUrl" target="_blank" rel="noopener noreferrer">AGPL-3.0</a>
      开源
    </div>
    <div class="site-footer-line site-footer-sub">
      <a :href="repo" target="_blank" rel="noopener noreferrer">获取源代码</a>
      <span class="dot">·</span>
      <span>修改后分发须以同一许可证开放源代码</span>
    </div>
  </footer>
</template>

<style scoped>
.site-footer {
  padding: 18px 16px 14px;
  text-align: center;
  color: #909399;
  font-size: 12px;
  line-height: 1.8;
  user-select: none;
}
.site-footer a {
  color: inherit;
  text-decoration: underline;
  text-underline-offset: 2px;
}
.site-footer a:hover {
  color: var(--el-color-primary, #409eff);
}
.site-footer-sub {
  opacity: 0.85;
}
.dot {
  margin: 0 6px;
}
</style>
