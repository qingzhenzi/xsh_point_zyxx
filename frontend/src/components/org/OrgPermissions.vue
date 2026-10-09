<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { Search } from "@element-plus/icons-vue";
import { orgApi, systemApi, type OrgUser, type PermissionCatalog, type PermTemplate, type User } from "@/api";
import { useAuthStore } from "@/stores/auth";
import PermissionEditor from "@/components/PermissionEditor.vue";

const props = defineProps<{ orgId: string; ownerUserId?: string; canEdit?: boolean }>();

const auth = useAuthStore();

const list = ref<OrgUser[]>([]);
const total = ref(0);
const loading = ref(false);
const catalog = ref<PermissionCatalog | null>(null);
const orgTemplates = ref<PermTemplate[]>([]);

const editVisible = ref(false);
const editing = ref<OrgUser | null>(null);
const editLoading = ref(false);
const permModel = ref<string[]>([]);

const inviteVisible = ref(false);
const inviteQ = ref("");
const inviteResults = ref<User[]>([]);
const inviteSearching = ref(false);
const invitePermissions = ref<string[]>([]);
const inviteLoading = ref(false);

const isOwner = computed(() => !!props.ownerUserId && props.ownerUserId === auth.user?.id);

function parsePerms(json?: string | null): string[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function permChips(u: OrgUser) {
  return parsePerms(u.permissions).map((k) => catalog.value?.org.find((p) => p.key === k)?.label ?? k);
}

async function load() {
  loading.value = true;
  try {
    const data = await orgApi.listOrgUsers(props.orgId, { page: 1, pageSize: 100 });
    list.value = data.list;
    total.value = data.total;
  } finally {
    loading.value = false;
  }
}

/* ── 邀请 ── */
async function searchUsers() {
  inviteSearching.value = true;
  try {
    const data = await orgApi.candidates(props.orgId, inviteQ.value.trim() || undefined);
    inviteResults.value = data.list as unknown as User[];
  } finally {
    inviteSearching.value = false;
  }
}

function openInvite() {
  inviteQ.value = "";
  invitePermissions.value = [];
  inviteVisible.value = true;
  searchUsers();
}

async function confirmInvite(u: User) {
  inviteLoading.value = true;
  try {
    await orgApi.inviteOrgUser(props.orgId, u.id, invitePermissions.value);
    ElMessage.success(`已邀请「${u.name}」加入组织`);
    inviteVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "邀请失败");
  } finally {
    inviteLoading.value = false;
  }
}

/* ── 权限编辑 ── */
function openEdit(u: OrgUser) {
  editing.value = u;
  permModel.value = parsePerms(u.permissions);
  editVisible.value = true;
}

async function saveEdit() {
  if (!editing.value) return;
  editLoading.value = true;
  try {
    await orgApi.updateOrgUser(editing.value.id, { permissions: permModel.value });
    ElMessage.success(`已更新「${editing.value.user.name}」的组织权限`);
    editVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "保存失败");
  } finally {
    editLoading.value = false;
  }
}

/* ── 启停 / 移除 ── */
async function toggleActive(u: OrgUser) {
  try {
    await orgApi.updateOrgUser(u.id, { active: !u.active });
    ElMessage.success(u.active ? "已停用" : "已启用");
    await load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  }
}

async function removeOne(u: OrgUser) {
  try {
    await ElMessageBox.confirm(`确定移除组织用户「${u.user.name}」？移除后其权限立即失效。`, "移除组织用户", { type: "warning" });
  } catch {
    return;
  }
  try {
    await orgApi.removeOrgUser(u.id);
    ElMessage.success("已移除");
    await load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "移除失败");
  }
}

onMounted(async () => {
  load();
  try {
    catalog.value = await systemApi.getPermissions();
    orgTemplates.value = catalog.value.templates.org;
  } catch {
    /* 目录加载失败不影响列表 */
  }
});
</script>

<template>
  <div v-loading="loading">
    <div class="perm-hint">
      <el-alert type="info" :closable="false" show-icon>
        <p>组织用户 = 邀请加入的系统用户，按授予的权限参与管理（发分、审核、代打卡、导出等），不参与成员记分。</p>
        <p>组织成员（被记分者）在「成员与积分」页管理，其成员级权限（上班代打卡、日程创建/审核等）在编辑成员时勾选（仅绑定账号的成员生效）。</p>
        <p>同一权限键对组织用户和组织成员都生效，叠加判定；组织用户的邀请与授权仅组织所有者可操作。</p>
      </el-alert>
    </div>

    <!-- 组织所有者 -->
    <div v-if="ownerUserId" class="owner-card">
      <el-tag type="danger" effect="dark" size="small">所有者</el-tag>
      <span class="owner-name">组织所有者</span>
      <span class="owner-desc">拥有本组织全部管理权限（含组织用户管理、组织归档），不受权限表限制</span>
    </div>

    <!-- 权限目录 -->
    <div v-if="catalog" class="perm-catalog">
      <div class="section-title">组织权限目录</div>
      <div class="catalog-grid">
        <div v-for="p in catalog.org" :key="p.key" class="catalog-item">
          <div class="catalog-label">{{ p.label }}</div>
          <div class="catalog-desc">{{ p.desc }}</div>
          <div class="catalog-key">{{ p.key }}</div>
        </div>
      </div>
    </div>

    <div class="toolbar">
      <div class="section-title" style="margin: 0">组织用户（{{ total }}）</div>
      <el-button v-if="canEdit" type="primary" size="small" @click="openInvite">邀请系统用户</el-button>
    </div>

    <el-table :data="list" style="width: 100%">
      <el-table-column label="用户" min-width="180">
        <template #default="{ row }">
          <div class="member-name">{{ row.user.name }}</div>
          <div class="member-email">{{ row.user.email }}</div>
        </template>
      </el-table-column>
      <el-table-column label="角色" width="110" align="center">
        <template #default="{ row }">
          <el-tag size="small" :type="row.user.prems === 'superadmin' ? 'danger' : row.user.prems === 'admin' ? 'warning' : 'info'">
            {{ row.user.prems === "superadmin" ? "超管" : row.user.prems === "admin" ? "管理员" : "用户" }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="组织权限" min-width="300">
        <template #default="{ row }">
          <template v-if="permChips(row).length">
            <el-tag v-for="c in permChips(row)" :key="c" size="small" effect="plain" class="perm-chip">{{ c }}</el-tag>
          </template>
          <span v-else style="color: #909399; font-size: 12px">无管理权限</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="80" align="center">
        <template #default="{ row }">
          <el-tag :type="row.active ? 'success' : 'info'" size="small">{{ row.active ? "启用" : "停用" }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column v-if="canEdit" label="操作" width="190" fixed="right">
        <template #default="{ row }">
          <el-button link type="primary" @click="openEdit(row)">设置权限</el-button>
          <el-button link :type="row.active ? 'warning' : 'success'" @click="toggleActive(row)">{{ row.active ? "停用" : "启用" }}</el-button>
          <el-button link type="danger" @click="removeOne(row)">移除</el-button>
        </template>
      </el-table-column>
    </el-table>

    <!-- 邀请 -->
    <el-dialog v-model="inviteVisible" title="邀请系统用户" width="640px">
      <el-input v-model="inviteQ" placeholder="搜索用户名/邮箱（回车确认）" :prefix-icon="Search" clearable @keyup.enter="searchUsers" @clear="searchUsers" style="margin-bottom: 10px" />
      <div v-loading="inviteSearching" class="invite-list">
        <div v-for="u in inviteResults" :key="u.id" class="invite-item">
          <div>
            <div class="member-name">{{ u.name }}</div>
            <div class="member-email">{{ u.email }}</div>
          </div>
          <el-button type="primary" size="small" :loading="inviteLoading" @click="confirmInvite(u)">邀请</el-button>
        </div>
        <div v-if="!inviteResults.length" style="color: #909399; font-size: 13px; padding: 8px 0">无匹配用户</div>
      </div>
      <div class="invite-perms" v-if="catalog">
        <div class="perm-row-label">授予初始权限（可留空，之后可再设置）</div>
        <PermissionEditor v-model="invitePermissions" :catalog="catalog.org" :templates="orgTemplates" />
      </div>
    </el-dialog>

    <!-- 权限编辑 -->
    <el-dialog v-model="editVisible" :title="`组织权限 · ${editing?.user.name ?? ''}`" width="640px">
      <p class="edit-tip">为该组织用户勾选可使用的管理功能；模板可一键套用（日程提交员/组编辑/核查员/积分操作员等）。</p>
      <PermissionEditor v-if="catalog" v-model="permModel" :catalog="catalog.org" :templates="orgTemplates" />
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="editLoading" @click="saveEdit">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.perm-hint {
  margin-bottom: 14px;
}
.perm-hint p {
  margin: 2px 0;
  font-size: 12.5px;
  line-height: 1.6;
}
.owner-card {
  display: flex;
  align-items: center;
  gap: 10px;
  background: #fdf3f3;
  border: 1px solid #f5dcdc;
  border-radius: 8px;
  padding: 10px 14px;
  margin-bottom: 14px;
}
.owner-name {
  font-weight: 600;
}
.owner-desc {
  color: #909399;
  font-size: 12.5px;
}
.section-title {
  font-weight: 600;
  margin-bottom: 10px;
}
.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin: 16px 0 10px;
}
.catalog-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 10px;
}
.catalog-item {
  background: #f8f9fc;
  border: 1px solid #eef0f5;
  border-radius: 8px;
  padding: 10px 12px;
}
.catalog-label {
  font-weight: 600;
  font-size: 13px;
}
.catalog-desc {
  color: #909399;
  font-size: 12px;
  margin: 4px 0;
  line-height: 1.5;
}
.catalog-key {
  font-family: monospace;
  font-size: 11px;
  color: #b0b3ba;
}
.member-name {
  font-weight: 600;
}
.member-email {
  font-size: 12px;
  color: #909399;
}
.perm-chip {
  margin: 2px 4px 2px 0;
}
.invite-list {
  max-height: 260px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.invite-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  border: 1px solid #eef0f5;
  border-radius: 8px;
  padding: 8px 12px;
}
.invite-perms {
  margin-top: 14px;
  border-top: 1px solid #eef0f5;
  padding-top: 12px;
}
.perm-row-label {
  font-size: 12px;
  color: #909399;
  margin-bottom: 8px;
}
.edit-tip {
  margin: 0 0 12px;
  color: #909399;
  font-size: 12.5px;
  line-height: 1.6;
}
</style>
