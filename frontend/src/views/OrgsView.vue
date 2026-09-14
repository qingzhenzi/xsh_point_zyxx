<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { useRouter } from "vue-router";
import { ElMessage, type FormInstance } from "element-plus";
import { Plus, Search, User, OfficeBuilding } from "@element-plus/icons-vue";
import { orgApi, type Org } from "@/api";
import { useAuthStore } from "@/stores/auth";

const router = useRouter();
const auth = useAuthStore();

const list = ref<Org[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 12;
const keyword = ref("");
const loading = ref(false);

/* ---------- 全部组织（仅超管） ---------- */
const showTabs = auth.isSuperadmin;
const activeTab = ref("mine");
const allList = ref<Org[]>([]);
const allTotal = ref(0);
const allPage = ref(1);
const allPageSize = 15;
const allKeyword = ref("");
const allActive = ref<"" | "1" | "0">("");
const allLoading = ref(false);

async function loadAll() {
  allLoading.value = true;
  try {
    const data = await orgApi.allOrgs({
      keyword: allKeyword.value.trim() || undefined,
      active: allActive.value || undefined,
      page: allPage.value,
      pageSize: allPageSize,
    });
    allList.value = data.list;
    allTotal.value = data.total;
  } finally {
    allLoading.value = false;
  }
}

function searchAll() {
  allPage.value = 1;
  loadAll();
}

function switchTab(tab: string) {
  // 首次切到「全部组织」时才拉取，避免多余请求
  if (tab === "all" && !allList.value.length) loadAll();
}

/* 新建对话框 */
const dialogVisible = ref(false);
const formRef = ref<FormInstance>();
const form = reactive({ name: "", description: "" });
const formRules = {
  name: [{ required: true, message: "请输入组织名称", trigger: "blur" }],
};

async function load() {
  loading.value = true;
  try {
    const data = await orgApi.myOrgs({ page: page.value, pageSize });
    list.value = data.list;
    total.value = data.total;
  } finally {
    loading.value = false;
  }
}

function fmtDateTime(d: string) {
  return new Date(d).toLocaleString("zh-CN", { hour12: false });
}

function search() {
  page.value = 1;
  load();
}

async function create() {
  const valid = await formRef.value?.validate().catch(() => false);
  if (!valid) return;
  try {
    await orgApi.create(form.name.trim(), form.description.trim() || undefined);
    ElMessage.success("创建成功");
    dialogVisible.value = false;
    form.name = "";
    form.description = "";
    search();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "创建失败");
  }
}

function fmtDate(d: string) {
  return new Date(d).toLocaleDateString("zh-CN");
}

onMounted(load);
</script>

<template>
  <div class="page">
    <div class="page-header">
      <div>
        <h2 class="title">组织管理</h2>
        <p class="subtitle">
          {{ activeTab === "all" ? `系统内全部组织，共 ${allTotal} 个` : `我负责或参与的组织，共 ${total} 个` }}
        </p>
      </div>
      <div class="actions">
        <el-button type="primary" :icon="Plus" @click="dialogVisible = true">新建组织</el-button>
      </div>
    </div>

    <!-- 超管：页签切换（页签条独立于内容，避免模板重复） -->
    <div v-if="showTabs" class="page-card" style="padding: 0 20px">
      <el-tabs v-model="activeTab" @tab-change="switchTab">
        <el-tab-pane label="我的组织" name="mine" />
        <el-tab-pane label="全部组织" name="all" />
      </el-tabs>
    </div>

    <template v-if="!showTabs || activeTab === 'mine'">
    <!-- 搜索 -->
    <div class="page-card" style="padding: 14px 20px">
      <el-input
        v-model="keyword"
        placeholder="筛选组织名称（回车确认）"
        :prefix-icon="Search"
        clearable
        style="max-width: 320px"
        @keyup.enter="search"
        @clear="search"
      />
    </div>

    <!-- 组织卡片 -->
    <div class="page-card" v-loading="loading">
      <el-empty v-if="!list.length && !loading" description="暂无组织" :image-size="100">
        <el-button type="primary" :icon="Plus" @click="dialogVisible = true">创建第一个组织</el-button>
      </el-empty>

      <el-row v-else :gutter="16">
        <el-col v-for="o in list" :key="o.id" :xs="24" :sm="12" :lg="6" style="margin-bottom: 16px">
          <div class="org-card" @click="router.push(`/orgs/${o.id}`)">
            <div class="org-card-top">
              <div class="org-meta">
                <div class="org-name" :title="o.name">{{ o.name }}</div>
                <el-tag :type="o.active ? 'success' : 'info'" size="small" effect="light">
                  {{ o.active ? "启用" : "停用" }}
                </el-tag>
              </div>
            </div>
            <div class="org-desc" :title="o.description ?? ''">{{ o.description || "暂无描述" }}</div>
            <div class="org-card-bottom">
              <span class="org-count"><el-icon><User /></el-icon>{{ o._count?.orgUsers ?? 0 }} 名成员</span>
              <span class="org-owner">{{ o.owner?.name ?? "-" }}</span>
            </div>
            <div class="org-card-footer">
              <span class="org-date">{{ fmtDate(o.createdAt) }} 创建</span>
              <span class="org-enter">进入管理 →</span>
            </div>
          </div>
        </el-col>
      </el-row>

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
    </template>

    <!-- 全部组织（仅超管） -->
    <template v-if="showTabs && activeTab === 'all'">
      <div class="page-card" style="padding: 14px 20px; margin-top: 16px">
        <div style="display: flex; gap: 12px; flex-wrap: wrap">
          <el-input
            v-model="allKeyword"
            placeholder="搜索名称/描述（回车确认）"
            :prefix-icon="Search"
            clearable
            style="max-width: 280px"
            @keyup.enter="searchAll"
            @clear="searchAll"
          />
          <el-select v-model="allActive" style="width: 130px" @change="searchAll">
            <el-option label="全部状态" value="" />
            <el-option label="仅启用" value="1" />
            <el-option label="仅停用" value="0" />
          </el-select>
        </div>
      </div>

      <div class="page-card" v-loading="allLoading">
        <el-table :data="allList" style="width: 100%">
          <el-table-column label="组织名称" min-width="200">
            <template #default="{ row }">
              <el-link type="primary" @click="router.push(`/orgs/${row.id}`)">{{ row.name }}</el-link>
            </template>
          </el-table-column>
          <el-table-column label="描述" min-width="180" show-overflow-tooltip>
            <template #default="{ row }">{{ row.description || "—" }}</template>
          </el-table-column>
          <el-table-column label="负责人" width="140">
            <template #default="{ row }">{{ row.owner?.name ?? "—" }}</template>
          </el-table-column>
          <el-table-column label="成员数" width="90" align="center">
            <template #default="{ row }">{{ row._count?.orgUsers ?? 0 }}</template>
          </el-table-column>
          <el-table-column label="状态" width="80" align="center">
            <template #default="{ row }">
              <el-tag :type="row.active ? 'success' : 'info'" size="small">{{ row.active ? "启用" : "停用" }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="公示" width="80" align="center">
            <template #default="{ row }">
              <el-tag v-if="row.publicStats" type="warning" size="small">已开启</el-tag>
              <span v-else>—</span>
            </template>
          </el-table-column>
          <el-table-column label="创建时间" width="170">
            <template #default="{ row }">{{ fmtDateTime(row.createdAt) }}</template>
          </el-table-column>
          <el-table-column label="操作" width="110" fixed="right">
            <template #default="{ row }">
              <el-button link type="primary" @click="router.push(`/orgs/${row.id}`)">进入管理</el-button>
            </template>
          </el-table-column>
        </el-table>
        <div class="pager" v-if="allTotal > allPageSize">
          <el-pagination
            layout="total, prev, pager, next"
            :total="allTotal"
            :page-size="allPageSize"
            v-model:current-page="allPage"
            @current-change="loadAll"
          />
        </div>
      </div>
    </template>

    <!-- 新建组织 -->
    <el-dialog v-model="dialogVisible" title="新建组织" width="460px" @closed="formRef?.resetFields()">
      <el-form ref="formRef" :model="form" :rules="formRules" label-position="top" @submit.prevent="create">
        <el-form-item label="组织名称" prop="name">
          <el-input v-model="form.name" placeholder="如：技术研发部" maxlength="30" show-word-limit />
        </el-form-item>
        <el-form-item label="组织描述">
          <el-input v-model="form.description" type="textarea" :rows="3" placeholder="可选，简单介绍这个组织" maxlength="200" show-word-limit />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" @click="create">创建</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.org-card {
  background: #fff;
  border: 1px solid #eef0f5;
  border-radius: 12px;
  padding: 16px;
  cursor: pointer;
  transition: all 0.2s ease;
  height: 100%;
  display: flex;
  flex-direction: column;
}
.org-card:hover {
  border-color: var(--el-color-primary-light-5);
  box-shadow: 0 6px 16px rgba(79, 70, 229, 0.1);
  transform: translateY(-2px);
}
.org-card-top {
  display: flex;
  gap: 12px;
  align-items: center;
}
.org-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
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
  margin-top: 10px;
  min-height: 20px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.org-card-bottom {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 12px;
  font-size: 12px;
  color: var(--app-text-muted);
}
.org-count {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.org-card-footer {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed #eef0f5;
  font-size: 12px;
}
.org-date {
  color: var(--app-text-muted);
}
.org-enter {
  color: var(--el-color-primary);
  font-weight: 500;
}
</style>
