<script setup lang="ts">
import { onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import { orgApi, systemApi, type OrgUser, type PermissionCatalog, type PermTemplate } from "@/api";
import { useAuthStore } from "@/stores/auth";
import PermissionEditor from "@/components/PermissionEditor.vue";

const props = defineProps<{ orgId: string; canEdit?: boolean }>();

const auth = useAuthStore();

const list = ref<OrgUser[]>([]);
const loading = ref(false);
const catalog = ref<PermissionCatalog | null>(null);
const orgTemplates = ref<PermTemplate[]>([]);

const editVisible = ref(false);
const editing = ref<OrgUser | null>(null);
const editLoading = ref(false);
const permModel = ref<string[]>([]);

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
  const perms = parsePerms(u.permissions);
  return perms.map((k) => catalog.value?.org.find((p) => p.key === k)?.label ?? k);
}

async function load() {
  loading.value = true;
  try {
    // 仅展示绑定账号的成员（未绑定账号的成员无法登录，权限无意义）
    const data = await orgApi.listUsers(props.orgId, { page: 1, pageSize: 100, bound: "yes", active: "all" });
    list.value = data.list;
  } finally {
    loading.value = false;
  }
}

function openEdit(u: OrgUser) {
  editing.value = u;
  permModel.value = parsePerms(u.permissions);
  editVisible.value = true;
}

async function saveEdit() {
  if (!editing.value) return;
  editLoading.value = true;
  try {
    await orgApi.updateUser(editing.value.id, { permissions: permModel.value });
    ElMessage.success(`已更新「${editing.value.name}」的组织权限`);
    editVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "保存失败");
  } finally {
    editLoading.value = false;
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
        <p>组织级权限授予绑定账号的成员；组织所有者与超级管理员忽略权限表，天然全有。</p>
        <p>权限编辑仅所有者可操作（成员管理权限不能为自己或他人授权，防止越权）。</p>
      </el-alert>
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

    <el-table :data="list" style="width: 100%; margin-top: 12px">
      <el-table-column label="成员" min-width="140">
        <template #default="{ row }">
          <div class="member-name">{{ row.name }}</div>
          <div class="member-email">{{ row.user?.email ?? "未绑定账号" }}</div>
        </template>
      </el-table-column>
      <el-table-column label="组织权限" min-width="320">
        <template #default="{ row }">
          <template v-if="permChips(row).length">
            <el-tag v-for="c in permChips(row)" :key="c" size="small" effect="plain" class="perm-chip">{{ c }}</el-tag>
          </template>
          <span v-else style="color: #909399; font-size: 12px">仅基础成员（无管理权限）</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="80" align="center">
        <template #default="{ row }">
          <el-tag :type="row.active ? 'success' : 'info'" size="small">{{ row.active ? "启用" : "停用" }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="110" fixed="right">
        <template #default="{ row }">
          <el-button v-if="canEdit" link type="primary" @click="openEdit(row)">设置权限</el-button>
          <span v-else style="color: #909399; font-size: 12px">仅查看</span>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog v-model="editVisible" :title="`组织权限 · ${editing?.name ?? ''}`" width="640px">
      <p class="edit-tip">为该成员勾选可使用的管理功能；模板可一键套用（如「积分操作员」「日程审核员」「审计员」）。</p>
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
.perm-catalog {
  margin-top: 4px;
}
.section-title {
  font-weight: 600;
  margin-bottom: 10px;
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
.edit-tip {
  margin: 0 0 12px;
  color: #909399;
  font-size: 12.5px;
  line-height: 1.6;
}
</style>
