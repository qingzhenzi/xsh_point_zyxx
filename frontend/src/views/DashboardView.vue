<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { OfficeBuilding, User, Bell, Plus, ArrowRight, ChatLineRound } from "@element-plus/icons-vue";
import { useAuthStore, ROLE_TEXT, type Role } from "@/stores/auth";
import { orgApi, alertApi, type Org, type Alert } from "@/api";

const auth = useAuthStore();
const router = useRouter();

const orgs = ref<Org[]>([]);
const orgTotal = ref(0);
const memberCount = computed(() => orgs.value.reduce((sum, o) => sum + (o._count?.orgUsers ?? 0), 0));
const alerts = ref<Alert[]>([]);
const loading = ref(true);
const alertsLoading = ref(true);

const roleText = computed(() =>
  auth.user ? ROLE_TEXT[auth.user.prems as Role] ?? auth.user.prems : ""
);

const greeting = computed(() => {
  const h = new Date().getHours();
  if (h < 6) return "夜深了";
  if (h < 12) return "早上好";
  if (h < 14) return "中午好";
  if (h < 18) return "下午好";
  return "晚上好";
});

function fmtDate(d: string) {
  return new Date(d).toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
}

onMounted(async () => {
  loading.value = true;
  try {
    const data = await orgApi.myOrgs({ page: 1, pageSize: 100 });
    orgs.value = data.list;
    orgTotal.value = data.total;
  } catch {
    /* 忽略 */
  } finally {
    loading.value = false;
  }

  // 系统公告（公开接口）
  alertsLoading.value = true;
  try {
    const data = await alertApi.list({ page: 1, pageSize: 5 });
    alerts.value = data.list;
  } catch {
    /* 忽略 */
  } finally {
    alertsLoading.value = false;
  }
});
</script>

<template>
  <div class="page">
    <!-- 欢迎语 -->
    <div class="page-header">
      <div>
        <h2 class="title">{{ greeting }}，{{ auth.user?.name }}</h2>
        <p class="subtitle">当前角色：{{ roleText }} · 今天是 {{ new Date().toLocaleDateString("zh-CN", { year: "numeric", month: "long", day: "numeric", weekday: "long" }) }}</p>
      </div>
      <div class="actions">
        <el-button type="primary" :icon="Plus" @click="router.push('/orgs')">创建组织</el-button>
      </div>
    </div>

    <!-- 统计 -->
    <el-row :gutter="16">
      <el-col :xs="24" :sm="8">
        <div class="stat-card">
          <div class="stat-icon icon-bg-primary"><el-icon><OfficeBuilding /></el-icon></div>
          <div>
            <div class="stat-value">{{ orgTotal }}</div>
            <div class="stat-label">我的组织</div>
          </div>
        </div>
      </el-col>
      <el-col :xs="24" :sm="8">
        <div class="stat-card">
          <div class="stat-icon icon-bg-success"><el-icon><User /></el-icon></div>
          <div>
            <div class="stat-value">{{ memberCount }}</div>
            <div class="stat-label">组织成员总数</div>
          </div>
        </div>
      </el-col>
      <el-col :xs="24" :sm="8">
        <div class="stat-card">
          <div class="stat-icon icon-bg-warning"><el-icon><Bell /></el-icon></div>
          <div>
            <div class="stat-value">{{ alerts.length }}</div>
            <div class="stat-label">进行中的系统公告</div>
          </div>
        </div>
      </el-col>
    </el-row>

    <!-- 我的组织 -->
    <div class="page-card" style="margin-top: 16px" v-loading="loading">
      <div class="section-header">
        <h3 class="section-title">我的组织</h3>
        <el-button link type="primary" @click="router.push('/orgs')">
          查看全部<el-icon><ArrowRight /></el-icon>
        </el-button>
      </div>

      <el-empty
        v-if="!orgs.length && !loading"
        description="还没有组织，去「我的组织」页创建一个吧"
        :image-size="90"
      >
        <el-button type="primary" @click="router.push('/orgs')">前往创建</el-button>
      </el-empty>

      <el-row v-else :gutter="16">
        <el-col v-for="o in orgs" :key="o.id" :xs="24" :sm="12" :lg="8" style="margin-bottom: 16px">
          <div class="org-card" @click="router.push(`/orgs/${o.id}`)">
            <div class="org-card-top">
              <div class="org-meta">
                <div class="org-name">{{ o.name }}</div>
                <div class="org-desc">{{ o.description || "暂无描述" }}</div>
              </div>
            </div>
            <div class="org-card-bottom">
              <span class="org-count"><el-icon><User /></el-icon>{{ o._count?.orgUsers ?? 0 }} 名成员</span>
              <span class="org-date">{{ fmtDate(o.createdAt) }} 创建</span>
            </div>
          </div>
        </el-col>
      </el-row>
    </div>

    <!-- 系统公告 -->
    <div class="page-card">
      <div class="section-header">
        <h3 class="section-title"><el-icon style="vertical-align: -2px"><ChatLineRound /></el-icon> 系统公告</h3>
        <el-button v-if="auth.hasRole('admin')" link type="primary" @click="router.push('/alerts')">
          管理公告<el-icon><ArrowRight /></el-icon>
        </el-button>
      </div>
      <el-empty v-if="!alerts.length && !alertsLoading" description="暂无公告" :image-size="80" />
      <div v-else v-loading="alertsLoading" class="alert-list">
        <div v-for="a in alerts" :key="a.id" class="alert-item">
          <el-icon class="alert-icon"><Bell /></el-icon>
          <span class="alert-content">{{ a.content }}</span>
          <span class="alert-date">{{ fmtDate(a.createdAt) }}</span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 16px;
}
.section-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
}

/* 组织卡片 */
.org-card {
  background: #fff;
  border: 1px solid #eef0f5;
  border-radius: 12px;
  padding: 16px;
  cursor: pointer;
  transition: all 0.2s ease;
}
.org-card:hover {
  border-color: var(--el-color-primary-light-5);
  box-shadow: 0 6px 16px rgba(79, 70, 229, 0.1);
  transform: translateY(-2px);
}
.org-card-top {
  display: flex;
  gap: 12px;
  align-items: flex-start;
}
.org-meta {
  min-width: 0;
}
.org-name {
  font-size: 15px;
  font-weight: 600;
  color: var(--app-text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.org-desc {
  font-size: 13px;
  color: var(--app-text-muted);
  margin-top: 2px;
  display: -webkit-box;
  -webkit-line-clamp: 1;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.org-card-bottom {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px dashed #eef0f5;
  font-size: 12px;
  color: var(--app-text-muted);
}
.org-count {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

/* 公告列表 */
.alert-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.alert-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border-radius: 8px;
  transition: background 0.15s;
}
.alert-item:hover {
  background: #f7f8fc;
}
.alert-icon {
  color: var(--el-color-warning);
  flex-shrink: 0;
}
.alert-content {
  flex: 1;
  font-size: 14px;
  color: var(--app-text-primary);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.alert-date {
  font-size: 12px;
  color: var(--app-text-muted);
  flex-shrink: 0;
}
</style>
