<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { Plus, Edit, Delete } from "@element-plus/icons-vue";
import { alertApi, type Alert } from "@/api";

/**
 * 系统公告管理（admin+）
 * 注意：后端 GET /alert 为公开接口，仅返回启用中的公告，
 * 因此提供「编辑 / 删除」，不提供停用开关（停用后无法再取回该记录）。
 */
const list = ref<Alert[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const loading = ref(false);

const createVisible = ref(false);
const form = reactive({ content: "" });

const editVisible = ref(false);
const editing = ref<Alert | null>(null);
const editForm = reactive({ content: "" });

async function load() {
  loading.value = true;
  try {
    const data = await alertApi.list({ page: page.value, pageSize });
    list.value = data.list;
    total.value = data.total;
  } finally {
    loading.value = false;
  }
}

async function create() {
  if (!form.content.trim()) {
    ElMessage.warning("请输入公告内容");
    return;
  }
  try {
    await alertApi.create(form.content.trim());
    ElMessage.success("发布成功");
    createVisible.value = false;
    form.content = "";
    page.value = 1;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "发布失败");
  }
}

function openEdit(a: Alert) {
  editing.value = a;
  editForm.content = a.content;
  editVisible.value = true;
}

async function saveEdit() {
  if (!editForm.content.trim()) {
    ElMessage.warning("内容不能为空");
    return;
  }
  if (!editing.value) return;
  try {
    await alertApi.update(editing.value.id, { content: editForm.content.trim() });
    ElMessage.success("已保存");
    editVisible.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "保存失败");
  }
}

async function remove(a: Alert) {
  try {
    await ElMessageBox.confirm("确定删除该公告吗？删除后不可恢复。", "删除公告", {
      type: "warning",
      confirmButtonText: "确定删除",
      cancelButtonText: "取消",
    });
  } catch {
    return;
  }
  try {
    await alertApi.remove(a.id);
    ElMessage.success("已删除");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "删除失败");
  }
}

function fmtTime(d: string) {
  return new Date(d).toLocaleString("zh-CN", { hour12: false });
}

/* 批量选择与删除 */
const selectedIds = ref<string[]>([]);
function toggleSelect(id: string, checked: boolean) {
  selectedIds.value = checked ? [...selectedIds.value, id] : selectedIds.value.filter((x) => x !== id);
}
async function batchRemove() {
  const count = selectedIds.value.length;
  if (!count) return;
  try {
    await ElMessageBox.confirm(`确定删除选中的 ${count} 条公告吗？删除后不可恢复。`, "批量删除公告", {
      type: "warning",
      confirmButtonText: "确定删除",
      cancelButtonText: "取消",
    });
  } catch {
    return;
  }
  let success = 0;
  let failed = 0;
  for (const id of [...selectedIds.value]) {
    try {
      await alertApi.remove(id);
      success++;
    } catch {
      failed++;
    }
  }
  selectedIds.value = [];
  load();
  if (failed) ElMessage.warning(`批量完成：成功 ${success} 条，失败 ${failed} 条`);
  else ElMessage.success(`已删除 ${success} 条公告`);
}

onMounted(load);
</script>

<template>
  <div class="page">
    <div class="page-header">
      <div>
        <h2 class="title">系统公告</h2>
        <p class="subtitle">向全体用户展示的公告，登录页与首页均可见，当前 {{ total }} 条</p>
      </div>
      <div class="actions">
        <el-button type="danger" plain :disabled="!selectedIds.length" @click="batchRemove">
          批量删除（{{ selectedIds.length }}）
        </el-button>
        <el-button type="primary" :icon="Plus" @click="createVisible = true">发布公告</el-button>
      </div>
    </div>

    <div class="page-card">
      <el-empty v-if="!list.length && !loading" description="暂无公告" :image-size="100" />

      <div v-else v-loading="loading" class="alert-list">
        <div v-for="a in list" :key="a.id" class="alert-item">
          <el-checkbox
            :model-value="selectedIds.includes(a.id)"
            class="alert-check"
            @change="(v: boolean | string | number) => toggleSelect(a.id, !!v)"
          />
          <div class="alert-body">
            <p class="alert-content">{{ a.content }}</p>
            <p class="alert-time">{{ fmtTime(a.createdAt) }} 发布</p>
          </div>
          <div class="alert-actions">
            <el-button size="small" :icon="Edit" @click="openEdit(a)">编辑</el-button>
            <el-button size="small" type="danger" plain :icon="Delete" @click="remove(a)">删除</el-button>
          </div>
        </div>
      </div>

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

    <!-- 发布 -->
    <el-dialog v-model="createVisible" title="发布公告" width="480px" @closed="form.content = ''">
      <el-input
        v-model="form.content"
        type="textarea"
        :rows="5"
        placeholder="请输入公告内容"
        maxlength="500"
        show-word-limit
      />
      <template #footer>
        <el-button @click="createVisible = false">取消</el-button>
        <el-button type="primary" @click="create">发布</el-button>
      </template>
    </el-dialog>

    <!-- 编辑 -->
    <el-dialog v-model="editVisible" title="编辑公告" width="480px">
      <el-input v-model="editForm.content" type="textarea" :rows="5" maxlength="500" show-word-limit />
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" @click="saveEdit">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.alert-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.alert-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid #eef0f5;
  border-radius: 10px;
  transition: border-color 0.15s;
}
.alert-check {
  margin-top: 2px;
  flex-shrink: 0;
}
.alert-item:hover {
  border-color: var(--el-color-primary-light-7);
}
.alert-body {
  min-width: 0;
  flex: 1;
}
.alert-content {
  margin: 0;
  font-size: 14px;
  line-height: 1.6;
  color: var(--app-text-primary);
  white-space: pre-wrap;
  word-break: break-word;
}
.alert-time {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--app-text-muted);
}
.alert-actions {
  flex-shrink: 0;
}
</style>
