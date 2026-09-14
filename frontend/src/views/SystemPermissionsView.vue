<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { ElMessage } from "element-plus";
import { Search } from "@element-plus/icons-vue";
import { userApi, systemApi, type User, type PermissionCatalog, type PermTemplate } from "@/api";
import PermissionEditor from "@/components/PermissionEditor.vue";

const list = ref<User[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 15;
const q = ref("");
const loading = ref(false);

const catalog = ref<PermissionCatalog | null>(null);
const sysTemplates = ref<PermTemplate[]>([]);

const editVisible = ref(false);
const editing = ref<User | null>(null);
const editLoading = ref(false);
const permModel = ref<string[]>([]);

const ROLE_TEXT: Record<string, string> = { superadmin: "超级管理员", admin: "管理员", user: "普通用户" };

async function load() {
  loading.value = true;
  try {
    const data = await userApi.list({ page: page.value, pageSize, q: q.value.trim() || undefined });
    list.value = data.list;
    total.value = data.total;
  } finally {
    loading.value = false;
  }
}

function search() {
  page.value = 1;
  load();
}

function parsePerms(json?: string | null): string[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function openEdit(u: User) {
  if (u.prems === "superadmin") {
    ElMessage.info("超级管理员拥有全部权限，无需设置");
    return;
  }
  editing.value = u;
  permModel.value = parsePerms(u.permissions);
  editVisible.value = true;
}

async function saveEdit() {
  if (!editing.value) return;
  editLoading.value = true;
  try {
    await userApi.update(editing.value.id, { permissions: permModel.value });
    ElMessage.success(`已更新「${editing.value.name}」的系统权限`);
    editVisible.value = false;
    await load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "保存失败");
  } finally {
    editLoading.value = false;
  }
}

function permText(u: User) {
  if (u.prems === "superadmin") return "全部权限（超管忽略权限表）";
  const perms = parsePerms(u.permissions);
  if (!perms.length) return "—";
  const labels = perms.map((k) => catalog.value?.system.find((p) => p.key === k)?.label ?? k);
  return labels.join("、");
}

function fmtDate(d: string) {
  return new Date(d).toLocaleDateString("zh-CN");
}

onMounted(async () => {
  load();
  try {
    catalog.value = await systemApi.getPermissions();
    sysTemplates.value = catalog.value.templates.system;
  } catch {
    /* 目录加载失败不影响列表 */
  }
});
</script>

<template>
  <div class="page">
    <div class="page-header">
      <div>
        <h2 class="title">用户权限</h2>
        <p class="subtitle">系统级 RBAC 权限 · 超级管理员忽略权限表，天然全有 · admin 角色保留原有能力</p>
      </div>
    </div>

    <!-- 权限目录 -->
    <div class="page-card" v-if="catalog">
      <div class="section-title" style="margin-bottom: 10px">系统权限目录</div>
      <div class="catalog-grid">
        <div v-for="p in catalog.system" :key="p.key" class="catalog-item">
          <div class="catalog-label">{{ p.label }}</div>
          <div class="catalog-desc">{{ p.desc }}</div>
          <div class="catalog-key">{{ p.key }}</div>
        </div>
      </div>
    </div>

    <!-- 搜索 -->
    <div class="page-card" style="padding: 14px 20px; margin-top: 16px">
      <el-input
        v-model="q"
        placeholder="搜索用户名/邮箱（回车确认）"
        :prefix-icon="Search"
        clearable
        style="max-width: 320px"
        @keyup.enter="search"
        @clear="search"
      />
    </div>

    <!-- 用户列表 -->
    <div class="page-card" v-loading="loading">
      <el-table :data="list" style="width: 100%">
        <el-table-column label="用户" min-width="180">
          <template #default="{ row }">
            <div class="user-name">{{ row.name }}</div>
            <div class="user-email">{{ row.email }}</div>
          </template>
        </el-table-column>
        <el-table-column label="角色" width="120">
          <template #default="{ row }">
            <el-tag :type="row.prems === 'superadmin' ? 'danger' : row.prems === 'admin' ? 'warning' : 'info'" size="small">
              {{ ROLE_TEXT[row.prems] ?? row.prems }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="系统权限" min-width="300">
          <template #default="{ row }">
            <span class="perm-text">{{ permText(row) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="80" align="center">
          <template #default="{ row }">
            <el-tag :type="row.active ? 'success' : 'info'" size="small">{{ row.active ? "启用" : "停用" }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="创建时间" width="110">
          <template #default="{ row }">{{ fmtDate(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="110" fixed="right">
          <template #default="{ row }">
            <el-button v-if="row.prems !== 'superadmin'" link type="primary" @click="openEdit(row)">设置权限</el-button>
            <span v-else style="color: #909399; font-size: 12px">全有</span>
          </template>
        </el-table-column>
      </el-table>
      <div class="pager" v-if="total > pageSize">
        <el-pagination
          layout="total, prev, pager, next"
          :total="total"
          :page-size="pageSize"
          v-model:current-page="page"
          @current-change="load"
        />
      </div>
    </div>

    <!-- 权限编辑 -->
    <el-dialog v-model="editVisible" :title="`系统权限 · ${editing?.name ?? ''}`" width="620px">
      <p class="edit-tip">
        勾选需要授予的系统权限；admin 角色原有能力不受影响，普通用户凭授予的权限即可访问对应功能。模板可一键套用。
      </p>
      <PermissionEditor v-if="catalog" v-model="permModel" :catalog="catalog.system" :templates="sysTemplates" />
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="editLoading" @click="saveEdit">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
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
.user-name {
  font-weight: 600;
}
.user-email {
  font-size: 12px;
  color: #909399;
}
.perm-text {
  font-size: 12.5px;
  color: #606266;
}
.edit-tip {
  margin: 0 0 12px;
  color: #909399;
  font-size: 12.5px;
  line-height: 1.6;
}
</style>
