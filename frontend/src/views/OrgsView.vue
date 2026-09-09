<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { useRouter } from "vue-router";
import { ElMessage, type FormInstance } from "element-plus";
import { Plus, Search, User, OfficeBuilding } from "@element-plus/icons-vue";
import { orgApi, type Org } from "@/api";

const router = useRouter();

const list = ref<Org[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 12;
const keyword = ref("");
const loading = ref(false);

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
        <h2 class="title">我的组织</h2>
        <p class="subtitle">我负责或参与的组织，共 {{ total }} 个</p>
      </div>
      <div class="actions">
        <el-button type="primary" :icon="Plus" @click="dialogVisible = true">新建组织</el-button>
      </div>
    </div>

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
