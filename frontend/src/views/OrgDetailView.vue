<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { ElMessage, ElMessageBox, type FormInstance } from "element-plus";
import { User, Files, Bell, Connection, Back, Edit, DataAnalysis, Hide, View } from "@element-plus/icons-vue";
import { useAuthStore } from "@/stores/auth";
import { orgApi, type Org } from "@/api";
import OrgMembers from "@/components/org/OrgMembers.vue";
import OrgPointLogs from "@/components/org/OrgPointLogs.vue";
import OrgAnalyze from "@/components/org/OrgAnalyze.vue";
import OrgTemplates from "@/components/org/OrgTemplates.vue";
import OrgWorks from "@/components/org/OrgWorks.vue";
import OrgGroups from "@/components/org/OrgGroups.vue";
import OrgTimeSlots from "@/components/org/OrgTimeSlots.vue";
import OrgArchived from "@/components/org/OrgArchived.vue";
import OrgAlerts from "@/components/org/OrgAlerts.vue";
import OrgSchedule from "@/components/org/OrgSchedule.vue";
import OrgScheduleTasks from "@/components/org/OrgScheduleTasks.vue";
import MailTargets from "@/components/system/MailTargets.vue";
import MySchedule from "@/components/org/MySchedule.vue";
import OrgAudit from "@/components/org/OrgAudit.vue";
import OrgPermissions from "@/components/org/OrgPermissions.vue";

const route = useRoute();
const router = useRouter();
const auth = useAuthStore();
const orgId = route.params.id as string;

const org = ref<Org | null>(null);
const loading = ref(true);
const failed = ref(false);
/** 当前激活的功能标签页（供跨组件跳转，如从积分操作空态跳到模板创建） */
const activeTab = ref("members");

/* 各 tab 组件实例：跨 tab 操作（如组预设改组员、归档页归档模板）后，
   tab 切换时刷新所有已挂载的 tab，避免 lazy pane 缓存旧数据 */
const membersRef = ref<InstanceType<typeof OrgMembers>>();
const logsRef = ref<InstanceType<typeof OrgPointLogs>>();
const analyzeRef = ref<InstanceType<typeof OrgAnalyze>>();
const templatesRef = ref<InstanceType<typeof OrgTemplates>>();
const worksRef = ref<InstanceType<typeof OrgWorks>>();
const slotsRef = ref<InstanceType<typeof OrgTimeSlots>>();
const groupsRef = ref<InstanceType<typeof OrgGroups>>();
const archivedRef = ref<InstanceType<typeof OrgArchived>>();
const scheduleRef = ref<InstanceType<typeof OrgSchedule>>();
const scheduleTasksRef = ref<InstanceType<typeof OrgScheduleTasks>>();
const myScheduleRef = ref<InstanceType<typeof MySchedule>>();
const auditRef = ref<InstanceType<typeof OrgAudit>>();

function onTabChange() {
  membersRef.value?.reload?.();
  logsRef.value?.reload?.();
  analyzeRef.value?.reload?.();
  templatesRef.value?.reload?.();
  worksRef.value?.reload?.();
  slotsRef.value?.reload?.();
  groupsRef.value?.reload?.();
  archivedRef.value?.reload?.();
  scheduleRef.value?.reload?.();
  scheduleTasksRef.value?.reload?.();
  myScheduleRef.value?.reload?.();
  auditRef.value?.reload?.();
}

/** 是否有管理权（superadmin 或 org owner）——与管理端接口权限一致 */
const canManage = computed(
  () => !!org.value && (auth.isSuperadmin || org.value.ownerUserId === auth.user?.id)
);

/* 顶部 4 个统计卡默认隐藏，按钮切换（记忆偏好） */
const STATS_KEY = "org-stats-visible";
const showStats = ref(localStorage.getItem(STATS_KEY) === "1");
function toggleStats() {
  showStats.value = !showStats.value;
  localStorage.setItem(STATS_KEY, showStats.value ? "1" : "0");
}

// 非管理者视角只有公告标签，回退激活状态避免空白内容区
watch(
  canManage,
  (v) => {
    if (!v && activeTab.value !== "alerts") activeTab.value = "alerts";
  },
  { immediate: true }
);

/* 编辑组织 */
const editVisible = ref(false);
const editRef = ref<FormInstance>();
const editForm = reactive({ name: "", description: "", active: true, publicStats: false, archiveReason: "", altchaStrength: null as number | null, publicVerifyTtlMin: null as number | null, accessCode: "" as string, accessCodeSet: false, accessHint: "" as string });
const STRENGTH_LABELS = ["1 · 极低（≈16次哈希，几乎无门槛）", "2 · 低（≈256次，瞬时）", "3 · 中（≈4千次，约半秒到2秒）", "4 · 高（≈6.5万次，约10-30秒）", "5 · 极高（≈100万次，分钟级）"];
const TTL_OPTIONS = [5, 15, 30, 60, 120, 360, 720, 1440];
const accessCodeClear = ref(false);

async function load() {
  loading.value = true;
  failed.value = false;
  try {
    org.value = await orgApi.detail(orgId);
  } catch {
    failed.value = true;
  } finally {
    loading.value = false;
  }
}

function copyPublicLink() {
  const url = `${window.location.origin}/public/org/${orgId}`;
  navigator.clipboard
    .writeText(url)
    .then(() => ElMessage.success("公示链接已复制"))
    .catch(() => {
      ElMessageBox.alert(url, "公示链接", { confirmButtonText: "知道了" });
    });
}

/** 大屏在新标签页打开（投屏常开场景，当前页继续操作） */
function openBigScreen() {
  const { href } = router.resolve({ name: "org-analyze", params: { orgId: org.value!.id } });
  window.open(href, "_blank");
}

function openEdit() {
  if (!org.value) return;
  editForm.name = org.value.name;
  editForm.description = org.value.description ?? "";
  editForm.active = org.value.active;
  editForm.archiveReason = "";
  editForm.publicStats = org.value.publicStats;
  editForm.altchaStrength = org.value.altchaStrength ?? null;
  editForm.publicVerifyTtlMin = org.value.publicVerifyTtlMin ?? null;
  editForm.accessCode = "";
  editForm.accessCodeSet = !!org.value.publicAccessCodeSet;
  editForm.accessHint = org.value.publicAccessHint ?? "";
  editVisible.value = true;
}

async function saveEdit() {
  const valid = await editRef.value?.validate().catch(() => false);
  if (!valid) return;
  // 归档（启用 → 停用）必须填原因
  if (editForm.active === false && org.value?.active && !editForm.archiveReason.trim()) {
    ElMessage.warning("归档必须填写归档原因");
    return;
  }
  try {
    org.value = await orgApi.update(orgId, {
      name: editForm.name.trim(),
      description: editForm.description.trim() || null,
      active: editForm.active,
      ...(editForm.active === false && org.value?.active ? { archiveReason: editForm.archiveReason.trim() } : {}),
      publicStats: editForm.publicStats,
      altchaStrength: editForm.altchaStrength,
      publicVerifyTtlMin: editForm.publicVerifyTtlMin,
      ...(editForm.accessCode.trim() && !accessCodeClear.value ? { publicAccessCode: editForm.accessCode.trim() } : accessCodeClear.value || !editForm.accessCodeSet ? { publicAccessCode: null } : {}),
      publicAccessHint: editForm.accessHint.trim() || null,
    });
    ElMessage.success("已保存");
    editVisible.value = false;
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "保存失败");
  }
}

function fmtDate(d: string) {
  return new Date(d).toLocaleDateString("zh-CN");
}

onMounted(load);
</script>

<template>
  <div class="page">
    <!-- 返回 -->
    <div class="back-row">
      <el-button link :icon="Back" @click="router.push('/orgs')">返回组织列表</el-button>
    </div>

    <div v-if="failed" class="page-card">
      <el-empty description="组织不存在，或你无权查看该组织" :image-size="100">
        <el-button type="primary" @click="router.push('/orgs')">返回</el-button>
      </el-empty>
    </div>

    <div v-else v-loading="loading">
      <!-- 组织概览 -->
      <div class="page-card org-head" v-if="org">
        <div class="org-head-main">
          <div class="org-head-meta">
            <div class="org-head-name-row">
              <h2 class="org-head-name">{{ org.name }}</h2>
              <el-tooltip v-if="!org.active && org.archiveReason" :content="`归档原因：${org.archiveReason}`" placement="top">
                <el-tag type="danger" effect="light">已归档</el-tag>
              </el-tooltip>
              <el-tag v-else :type="org.active ? 'success' : 'info'" effect="light">
                {{ org.active ? "启用" : "停用" }}
              </el-tag>
              <el-tag v-if="org.publicStats" type="success" effect="plain">公示中</el-tag>
              <el-tag v-if="!canManage" type="warning" effect="plain">只读模式</el-tag>
            </div>
            <p class="org-head-desc">{{ org.description || "暂无描述" }}</p>
            <p class="org-head-sub">
              负责人：{{ org.owner?.name ?? "-" }}（{{ org.owner?.email ?? "-" }}） ·
              {{ fmtDate(org.createdAt) }} 创建
            </p>
          </div>
        </div>
        <div class="org-head-actions">
          <el-button :icon="showStats ? Hide : View" @click="toggleStats">{{ showStats ? "隐藏统计" : "显示统计" }}</el-button>
          <el-button v-if="canManage" type="primary" plain :icon="DataAnalysis" @click="openBigScreen">分析大屏</el-button>
          <el-button v-if="canManage && org.publicStats" @click="copyPublicLink">复制公示链接</el-button>
          <el-button v-if="canManage" :icon="Edit" @click="openEdit">编辑信息</el-button>
        </div>
      </div>

      <!-- 统计（默认隐藏，可从右上角按钮展开） -->
      <el-row v-if="org && showStats" :gutter="16" style="margin-top: 16px">
        <el-col :xs="12" :sm="6">
          <div class="stat-card">
            <div class="stat-icon icon-bg-primary"><el-icon><User /></el-icon></div>
            <div>
              <div class="stat-value">{{ org._count?.orgMembers ?? 0 }}</div>
              <div class="stat-label">组织成员</div>
            </div>
          </div>
        </el-col>
        <el-col :xs="12" :sm="6">
          <div class="stat-card">
            <div class="stat-icon icon-bg-info"><el-icon><Files /></el-icon></div>
            <div>
              <div class="stat-value">{{ org._count?.workTemplates ?? 0 }}</div>
              <div class="stat-label">工作模板</div>
            </div>
          </div>
        </el-col>
        <el-col :xs="12" :sm="6">
          <div class="stat-card">
            <div class="stat-icon icon-bg-success"><el-icon><Connection /></el-icon></div>
            <div>
              <div class="stat-value">{{ org._count?.groupPresets ?? 0 }}</div>
              <div class="stat-label">组预设</div>
            </div>
          </div>
        </el-col>
        <el-col :xs="12" :sm="6">
          <div class="stat-card">
            <div class="stat-icon icon-bg-warning"><el-icon><Bell /></el-icon></div>
            <div>
              <div class="stat-value">{{ org._count?.alerts ?? 0 }}</div>
              <div class="stat-label">组织公告</div>
            </div>
          </div>
        </el-col>
      </el-row>

      <!-- 功能标签页 -->
      <div class="page-card" style="margin-top: 16px" v-if="org">
        <el-tabs v-model="activeTab" @tab-change="onTabChange">
          <template v-if="canManage">
            <el-tab-pane name="members" label="成员与积分" lazy>
              <OrgMembers ref="membersRef" :org-id="orgId" @create-template="activeTab = 'templates'" />
            </el-tab-pane>
            <el-tab-pane name="logs" label="积分流水" lazy><OrgPointLogs ref="logsRef" :org-id="orgId" /></el-tab-pane>
            <el-tab-pane name="analyze" label="流水分析" lazy><OrgAnalyze ref="analyzeRef" :org-id="orgId" /></el-tab-pane>
            <el-tab-pane name="templates" label="积分模板" lazy><OrgTemplates ref="templatesRef" :org-id="orgId" /></el-tab-pane>
            <el-tab-pane name="works" label="工作模板" lazy><OrgWorks ref="worksRef" :org-id="orgId" /></el-tab-pane>
            <el-tab-pane name="timeslots" label="时段配置" lazy><OrgTimeSlots ref="slotsRef" :org-id="orgId" /></el-tab-pane>
            <el-tab-pane name="groups" label="组预设" lazy><OrgGroups ref="groupsRef" :org-id="orgId" /></el-tab-pane>
            <el-tab-pane name="schedule" label="日程" lazy><OrgSchedule ref="scheduleRef" :org-id="orgId" /></el-tab-pane>
            <el-tab-pane name="scheduleTasks" label="定时任务" lazy><OrgScheduleTasks ref="scheduleTasksRef" :org-id="orgId" /></el-tab-pane>
            <el-tab-pane name="mySchedule" label="我的日程" lazy><MySchedule ref="myScheduleRef" :org-id="orgId" /></el-tab-pane>
            <el-tab-pane v-if="canManage" name="archived" label="归档数据" lazy><OrgArchived ref="archivedRef" :org-id="orgId" /></el-tab-pane>
            <el-tab-pane v-if="canManage" name="mailtarget" label="邮件投递" lazy><MailTargets :org-id="orgId" /></el-tab-pane>
            <el-tab-pane v-if="canManage" name="audit" label="操作日志" lazy><OrgAudit ref="auditRef" :org-id="orgId" /></el-tab-pane>
            <el-tab-pane v-if="canManage" name="orgusers" label="组织用户" lazy><OrgPermissions :org-id="orgId" :owner-user-id="org?.ownerUserId" :can-edit="canManage" /></el-tab-pane>
            <el-tab-pane name="alerts" label="公告" lazy>
              <OrgAlerts :org-id="orgId" :can-manage="canManage" />
            </el-tab-pane>
          </template>
          <template v-else>
            <el-tab-pane name="mySchedule" label="我的日程" lazy><MySchedule ref="myScheduleRef" :org-id="orgId" /></el-tab-pane>
            <el-tab-pane name="alerts" label="组织公告" lazy>
              <OrgAlerts :org-id="orgId" :can-manage="canManage" />
            </el-tab-pane>
          </template>
        </el-tabs>
      </div>
    </div>

    <!-- 编辑组织 -->
    <el-dialog v-model="editVisible" title="编辑组织" width="460px">
      <el-form ref="editRef" :model="editForm" label-position="top" @submit.prevent="saveEdit">
        <el-form-item label="组织名称" required>
          <el-input v-model="editForm.name" maxlength="30" show-word-limit />
        </el-form-item>
        <el-form-item label="组织描述">
          <el-input v-model="editForm.description" type="textarea" :rows="3" maxlength="200" show-word-limit />
        </el-form-item>
        <el-form-item label="状态">
          <el-switch v-model="editForm.active" active-text="启用" inactive-text="归档" />
          <div v-if="editForm.active === false" style="width: 100%; margin-top: 8px">
            <el-input
              v-model="editForm.archiveReason"
              type="textarea"
              :rows="2"
              placeholder="归档原因（必填，≤100 字），归档后组织内所有写操作将被禁止"
              maxlength="100"
              show-word-limit
            />
          </div>
        </el-form-item>
        <el-form-item label="公示完整分析页">
          <div class="public-switch-box">
            <el-switch v-model="editForm.publicStats" active-text="公开" inactive-text="不公开" />
            <el-text type="info" size="small">开启后，任何人可通过链接免登录查看组织积分分析（成员积分榜、趋势、分布）</el-text>
          </div>
        </el-form-item>
        <el-form-item label="公示页验证强度">
          <div class="public-switch-box">
            <el-select v-model="editForm.altchaStrength" style="width: 220px" :disabled="!editForm.publicStats">
              <el-option label="跟随系统设置" :value="null" />
              <el-option v-for="n in 5" :key="n" :value="n" :label="STRENGTH_LABELS[n - 1]" />
            </el-select>
            <el-text type="info" size="small">公示页防刷验证的工作量强度：访客需完成一次验证后才能查看</el-text>
          </div>
        </el-form-item>
        <el-form-item label="验证有效期">
          <div class="public-switch-box">
            <el-select v-model="editForm.publicVerifyTtlMin" style="width: 220px" :disabled="!editForm.publicStats">
              <el-option label="跟随系统设置" :value="null" />
              <el-option v-for="m in TTL_OPTIONS" :key="m" :value="m" :label="m >= 60 && m % 60 === 0 ? `${m / 60} 小时` : `${m} 分钟`" />
            </el-select>
            <el-text type="info" size="small">访客完成一次验证后的免重复验证时长，过期后需重新验证</el-text>
          </div>
        </el-form-item>
        <el-form-item label="访问密码">
          <div class="public-switch-box">
            <div class="access-code-row">
              <el-input
                v-model="editForm.accessCode"
                type="password"
                show-password
                style="width: 220px"
                maxlength="64"
                :placeholder="editForm.accessCodeSet ? '已设置 · 输入可修改，留空不变' : '4-64 位，留空 = 不启用'"
                :disabled="!editForm.publicStats"
                clearable
              />
              <el-checkbox v-if="editForm.accessCodeSet" v-model="accessCodeClear" :disabled="!editForm.publicStats">清除密码</el-checkbox>
            </div>
            <el-text type="info" size="small">启用后访客需输入密码才能查看公示内容（防误传播；配合防刷验证一起生效）</el-text>
          </div>
        </el-form-item>
        <el-form-item label="访问提示">
          <div class="public-switch-box">
            <el-input
              v-model="editForm.accessHint"
              type="textarea"
              :rows="2"
              maxlength="200"
              show-word-limit
              style="width: 360px"
              placeholder="访客端验证页展示的自定义提示（如：密码请联系管理员获取），留空 = 默认文案"
              :disabled="!editForm.publicStats"
            />
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" @click="saveEdit">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.public-switch-box {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.access-code-row {
  display: flex;
  align-items: center;
  gap: 12px;
}
.back-row {
  margin-bottom: 12px;
}
.org-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
}
.org-head-main {
  display: flex;
  gap: 16px;
  min-width: 0;
}
.org-head-meta {
  min-width: 0;
}
.org-head-name-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.org-head-name {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
}
.org-head-desc {
  margin: 6px 0 0;
  color: var(--app-text-secondary);
  font-size: 14px;
}
.org-head-sub {
  margin: 4px 0 0;
  color: var(--app-text-muted);
  font-size: 13px;
}
</style>
