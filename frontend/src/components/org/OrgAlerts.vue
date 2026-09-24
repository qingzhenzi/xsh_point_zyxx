<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { Plus, Edit, Delete, View } from "@element-plus/icons-vue";
import { orgApi, alertApi, type Alert, type AlertReadStats } from "@/api";

/**
 * 组织公告
 * canManage=false 时为只读展示（组织成员视角）。
 * 注意：后端 GET /org/alert 仅返回启用中的公告，因此管理端提供「编辑 / 删除」，
 * 不提供停用开关（停用后无法再从列表取回该记录）。
 */
const props = defineProps<{ orgId: string; canManage?: boolean }>();
const editable = computed(() => props.canManage !== false);

const list = ref<Alert[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const loading = ref(false);

/* 发布 */
const createVisible = ref(false);
const form = reactive({ content: "", isPopup: false });

/* 编辑 */
const editVisible = ref(false);
const editing = ref<Alert | null>(null);
const editForm = reactive({ content: "", isPopup: false });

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

async function load() {
  loading.value = true;
  try {
    const data = await orgApi.listAlerts(props.orgId, { page: page.value, pageSize });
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
    await orgApi.createAlert(props.orgId, form.content.trim(), { isPopup: form.isPopup });
    ElMessage.success("发布成功");
    createVisible.value = false;
    form.content = "";
    form.isPopup = false;
    page.value = 1;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "发布失败");
  }
}

function openEdit(a: Alert) {
  editing.value = a;
  editForm.content = a.content;
  editForm.isPopup = a.isPopup;
  editVisible.value = true;
}

async function saveEdit() {
  if (!editForm.content.trim()) {
    ElMessage.warning("内容不能为空");
    return;
  }
  if (!editing.value) return;
  try {
    await alertApi.update(editing.value.id, { content: editForm.content.trim(), isPopup: editForm.isPopup });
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

/* ---------- 已读统计（完整记录：应读/已读/未读名单） ---------- */
const readsVisible = ref(false);
const readsLoading = ref(false);
const readsData = ref<AlertReadStats | null>(null);
async function openReads(a: Alert) {
  readsVisible.value = true;
  readsLoading.value = true;
  readsData.value = null;
  try {
    readsData.value = await alertApi.reads(a.id);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "获取已读统计失败");
    readsVisible.value = false;
  } finally {
    readsLoading.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div>
    <div class="toolbar">
      <span class="hint">公告仅展示启用中的记录，全员可见</span>
      <div class="spacer" />
      <el-button
        v-if="editable"
        type="danger"
        plain
        :disabled="!selectedIds.length"
        @click="batchRemove"
      >
        批量删除（{{ selectedIds.length }}）
      </el-button>
      <el-button v-if="editable" type="primary" :icon="Plus" @click="createVisible = true">发布公告</el-button>
    </div>

    <el-empty v-if="!list.length && !loading" description="暂无公告" :image-size="90" />

    <div v-else v-loading="loading" class="alert-list">
      <div v-for="a in list" :key="a.id" class="alert-item">
        <el-checkbox
          v-if="editable"
          :model-value="selectedIds.includes(a.id)"
          class="alert-check"
          @change="(v: boolean | string | number) => toggleSelect(a.id, !!v)"
        />
        <div class="alert-body">
          <p class="alert-content"><el-tag v-if="a.isPopup" type="warning" size="small" class="popup-tag">弹窗</el-tag>{{ a.content }}</p>
          <p class="alert-time">{{ fmtTime(a.createdAt) }} 发布</p>
        </div>
        <div v-if="editable" class="alert-actions">
          <el-button size="small" :icon="View" @click="openReads(a)">已读</el-button>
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
      <el-checkbox v-model="form.isPopup">弹窗公告（成员进入组织时弹窗展示，关闭后记录已读）</el-checkbox>
      <template #footer>
        <el-button @click="createVisible = false">取消</el-button>
        <el-button type="primary" @click="create">发布</el-button>
      </template>
    </el-dialog>

    <!-- 编辑 -->
    <el-dialog v-model="editVisible" title="编辑公告" width="480px">
      <el-input v-model="editForm.content" type="textarea" :rows="5" maxlength="500" show-word-limit />
      <el-checkbox v-model="editForm.isPopup">弹窗公告（成员进入组织时弹窗展示，关闭后记录已读）</el-checkbox>
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" @click="saveEdit">保存</el-button>
      </template>
    </el-dialog>

    <!-- 已读统计 -->
    <el-dialog v-model="readsVisible" title="已读统计" width="600px">
      <div v-loading="readsLoading" style="min-height: 120px">
        <template v-if="readsData">
          <div class="reads-summary">
            <span>应读 <b>{{ readsData.total }}</b></span>
            <span class="ok">已读 <b>{{ readsData.readCount }}</b></span>
            <span class="warn">未读 <b>{{ readsData.unreadCount }}</b></span>
          </div>
          <div class="form-label">已读名单（{{ readsData.read.length }}）</div>
          <el-table :data="readsData.read" size="small" max-height="220">
            <el-table-column prop="name" label="姓名" width="130" show-overflow-tooltip />
            <el-table-column prop="email" label="邮箱" show-overflow-tooltip />
            <el-table-column label="已读时间" width="170">
              <template #default="{ row }">{{ fmtTime(row.readAt) }}</template>
            </el-table-column>
          </el-table>
          <div class="form-label">未读名单（{{ readsData.unread.length }}）</div>
          <el-table :data="readsData.unread" size="small" max-height="220">
            <el-table-column prop="name" label="姓名" width="130" show-overflow-tooltip />
            <el-table-column prop="email" label="邮箱" show-overflow-tooltip />
          </el-table>
        </template>
      </div>
      <template #footer>
        <el-button @click="readsVisible = false">关闭</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.hint {
  font-size: 13px;
  color: var(--app-text-muted);
}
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
  display: flex;
  gap: 0;
}
.reads-summary {
  display: flex;
  gap: 18px;
  font-size: 13px;
  margin-bottom: 4px;
}
.reads-summary b {
  font-size: 16px;
}
.reads-summary .ok b {
  color: #67c23a;
}
.reads-summary .warn b {
  color: #e6a23c;
}
.form-label {
  font-size: 13px;
  color: #909399;
  margin: 10px 0 6px;
}
</style>
