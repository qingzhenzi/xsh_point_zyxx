<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, type Component } from "vue";
import { useRouter } from "vue-router";
import { OfficeBuilding, User, Bell, Plus, ArrowRight, ChatLineRound, Monitor, DataLine, Refresh } from "@element-plus/icons-vue";
import { useAuthStore, ROLE_TEXT, type Role } from "@/stores/auth";
import { orgApi, alertApi, systemApi, type SystemStatus } from "@/api";

const auth = useAuthStore();
const router = useRouter();

const orgs = ref<Org[]>([]);
const orgTotal = ref(0);
const memberCount = computed(() => orgs.value.reduce((sum, o) => sum + (o._count?.orgMembers ?? 0), 0));
const alerts = ref<Alert[]>([]);
const loading = ref(true);
const alertsLoading = ref(true);

/* ---------- 系统状态（仅超管；服务端 DB 统计 60s 缓存，30s 轮询无压力） ---------- */
const sys = ref<SystemStatus | null>(null);
const sysLoading = ref(false);
let sysTimer: ReturnType<typeof setInterval> | null = null;

async function loadSys() {
  sysLoading.value = true;
  try {
    sys.value = await systemApi.getStatus();
  } catch {
    /* 面板失败不影响首页其余部分 */
  } finally {
    sysLoading.value = false;
  }
}

/** 秒 → 「X天X小时X分」 */
function fmtUptime(sec: number) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d} 天 ${h} 小时 ${m} 分`;
  if (h > 0) return `${h} 小时 ${m} 分`;
  return `${m} 分钟`;
}
function fmtDateTime(d: string) {
  return new Date(d).toLocaleString("zh-CN", { hour12: false });
}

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
  if (auth.isSuperadmin) {
    loadSys();
    sysTimer = setInterval(loadSys, 30_000);
  }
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

onUnmounted(() => {
  if (sysTimer) clearInterval(sysTimer);
});

/** 四块概览面板（依赖 sys 数据，计算属性保证刷新后同步） */
interface SysItem { label: string; value: string | number; danger?: boolean }
interface SysPanel { title: string; icon: Component; to?: string; items: SysItem[] }
const sysPanels = computed<SysPanel[]>(() => {
  if (!sys.value) return [];
  const { runtime, requests, logins, stats } = sys.value;
  const mem = runtime.memory;
  return [
    {
      title: "运行环境",
      icon: Monitor,
      items: [
        { label: "Node 版本", value: runtime.nodeVersion },
        { label: "平台 / CPU", value: `${runtime.platform} × ${runtime.cpuCount}` },
        { label: "进程内存", value: `RSS ${mem.rssMB} MB · 堆 ${mem.heapUsedMB} MB` },
        { label: "系统内存", value: `可用 ${mem.freeMB} / ${mem.totalMB} MB` },
        { label: "负载（1/5/15分钟）", value: runtime.loadavg.join(" / ") },
      ],
    },
    {
      title: "请求统计（自启动）",
      icon: DataLine,
      items: [
        { label: "总请求数", value: requests.total },
        { label: "成功（<400）", value: requests.ok },
        { label: "客户端错误（4xx）", value: requests.clientError },
        { label: "服务端错误（5xx）", value: requests.serverError, danger: requests.serverError > 0 },
      ],
    },
    {
      title: "登录统计",
      icon: User,
      items: [
        { label: "本次运行成功", value: logins.success },
        { label: "本次运行失败", value: logins.failed, danger: logins.failed > 0 },
        { label: "历史成功（审计累计）", value: stats.loginAudit },
      ],
    },
    {
      title: "数据统计",
      icon: OfficeBuilding,
      to: "/orgs?tab=all",
      items: [
        { label: "用户（活跃）", value: `${stats.users}（${stats.activeUsers}）` },
        { label: "组织（活跃）", value: `${stats.orgs}（${stats.activeOrgs}）` },
        { label: "成员（活跃）", value: `${stats.orgMembers}（${stats.activeOrgMembers}）` },
        { label: "积分流水（有效）", value: `${stats.pointLogs}（${stats.activePointLogs}）` },
        { label: "日程 / 审计日志", value: `${stats.schedules} / ${stats.auditLogs}` },
      ],
    },
  ];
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
        <el-button v-if="auth.canCreateOrg" type="primary" :icon="Plus" @click="router.push('/orgs')">创建组织</el-button>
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

    <!-- 系统状态（仅超管） -->
    <div v-if="auth.isSuperadmin" class="page-card" style="margin-top: 16px" v-loading="sysLoading">
      <div class="section-header">
        <h3 class="section-title"><el-icon style="vertical-align: -2px"><Monitor /></el-icon> 系统状态</h3>
        <el-button link type="primary" :icon="Refresh" @click="loadSys">刷新</el-button>
      </div>
      <template v-if="sys">
        <div class="sys-uptime">
          <span class="sys-uptime-value">{{ fmtUptime(sys.runtime.uptimeSec) }}</span>
          <span class="sys-uptime-label">运行时长 · 自 {{ fmtDateTime(sys.runtime.startedAt) }} 起</span>
        </div>
        <el-row :gutter="16">
          <el-col :xs="24" :sm="12" :lg="6" v-for="panel in sysPanels" :key="panel.title" style="margin-bottom: 12px">
            <div class="sys-panel">
              <div class="sys-panel-title">
                <el-icon><component :is="panel.icon" /></el-icon>
                {{ panel.title }}
                <el-link v-if="panel.to" type="primary" :underline="false" class="sys-panel-link" @click="router.push(panel.to)">
                  管理全部<el-icon><ArrowRight /></el-icon>
                </el-link>
              </div>
              <div v-for="it in panel.items" :key="it.label" class="sys-item">
                <span class="sys-label">{{ it.label }}</span>
                <span class="sys-value" :class="it.danger ? 'sys-danger' : ''">{{ it.value }}</span>
              </div>
            </div>
          </el-col>
        </el-row>
      </template>
      <el-empty v-else description="暂无数据" :image-size="70" />
    </div>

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
              <span class="org-count"><el-icon><User /></el-icon>{{ o._count?.orgMembers ?? 0 }} 名成员</span>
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

/* 系统状态面板（超管） */
.sys-uptime {
  display: flex;
  align-items: baseline;
  gap: 12px;
  margin-bottom: 16px;
}
.sys-uptime-value {
  font-size: 26px;
  font-weight: 700;
  color: var(--el-color-primary);
}
.sys-uptime-label {
  color: #909399;
  font-size: 13px;
}
.sys-panel {
  background: #f8f9fc;
  border: 1px solid #eef0f5;
  border-radius: 10px;
  padding: 12px 14px;
  height: 100%;
}
.sys-panel-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: #606266;
  margin-bottom: 10px;
}
.sys-panel-link {
  margin-left: auto;
  font-size: 12px;
  font-weight: 400;
}
.sys-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 3px 0;
  font-size: 12.5px;
}
.sys-label {
  color: #909399;
}
.sys-value {
  font-weight: 600;
  color: #303133;
  text-align: right;
}
.sys-danger {
  color: var(--el-color-danger);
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
