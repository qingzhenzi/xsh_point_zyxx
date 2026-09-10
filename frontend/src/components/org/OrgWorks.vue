<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { ElMessage, ElMessageBox, type FormInstance, type TableInstance } from "element-plus";
import { Plus } from "@element-plus/icons-vue";
import { orgApi, type WorkTemplate } from "@/api";

/**
 * 工作模板管理（描述人员是做什么工作的）
 * 积分模板与组成员都会关联到工作模板
 */
const props = defineProps<{ orgId: string }>();

const list = ref<WorkTemplate[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const loading = ref(false);

const dialogVisible = ref(false);
const dialogRef = ref<FormInstance>();
const editingId = ref("");
const form = reactive({ name: "", description: "", active: true });
const formRules = { name: [{ required: true, message: "请输入工作名称", trigger: "blur" }] };

async function load() {
  loading.value = true;
  try {
    const data = await orgApi.listWorks(props.orgId, { page: page.value, pageSize });
    list.value = data.list;
    total.value = data.total;
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  editingId.value = "";
  Object.assign(form, { name: "", description: "", active: true });
  dialogVisible.value = true;
}

function openEdit(w: WorkTemplate) {
  editingId.value = w.id;
  Object.assign(form, {
    name: w.name,
    description: w.description ?? "",
    active: w.active,
  });
  dialogVisible.value = true;
}

async function save() {
  const valid = await dialogRef.value?.validate().catch(() => false);
  if (!valid) return;
  const payload = { name: form.name.trim(), description: form.description.trim() || null, active: form.active };
  try {
    if (editingId.value) {
      await orgApi.updateWork(editingId.value, payload);
      ElMessage.success("更新成功");
    } else {
      await orgApi.createWork({ orgId: props.orgId, ...payload });
      ElMessage.success("创建成功");
    }
    dialogVisible.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  }
}

async function toggle(w: WorkTemplate) {
  try {
    await orgApi.updateWork(w.id, { active: !w.active });
    ElMessage.success(w.active ? "已停用" : "已启用");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  }
}

async function remove(w: WorkTemplate) {
  try {
    await ElMessageBox.confirm(
      `确定归档工作模板「${w.name}」吗？关联的积分模板将解除关联，组成员将被移除。`,
      "归档工作模板",
      { type: "warning", confirmButtonText: "确定归档", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  try {
    await orgApi.updateWork(w.id, { active: false });
    ElMessage.success("已归档");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "归档失败");
  }
}

/* ---------- 批量归档 ---------- */
const tableRef = ref<TableInstance>();
const selection = ref<WorkTemplate[]>([]);
function onSelectionChange(rows: WorkTemplate[]) {
  selection.value = rows;
}
async function batchRemove() {
  const count = selection.value.length;
  if (!count) return;
  try {
    await ElMessageBox.confirm(
      `确定归档选中的 ${count} 个工作模板吗？关联的积分模板将解除关联，组成员将被移除。`,
      "批量归档工作模板",
      { type: "warning", confirmButtonText: "确定归档", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  let success = 0;
  let failed = 0;
  for (const w of [...selection.value]) {
    try {
      await orgApi.updateWork(w.id, { active: false });
      success++;
    } catch {
      failed++;
    }
  }
  selection.value = [];
  load();
  if (failed) ElMessage.warning(`批量完成：成功 ${success} 个，失败 ${failed} 个`);
  else ElMessage.success(`已归档 ${success} 个工作模板`);
}

onMounted(load);
/* 供父组件在 tab 切换时刷新数据（跨 tab 操作保证一致性） */
defineExpose({ reload: load });
</script>

<template>
  <div>
    <div class="toolbar">
      <span class="hint">工作模板描述成员承担的工作，可被积分模板与组预设引用</span>
      <div class="spacer" />
      <el-button type="warning" plain :disabled="!selection.length" @click="batchRemove">
        批量归档（{{ selection.length }}）
      </el-button>
      <el-button type="primary" :icon="Plus" @click="openCreate">新建工作模板</el-button>
    </div>

    <el-table ref="tableRef" :data="list" v-loading="loading" stripe @selection-change="onSelectionChange">
      <el-table-column type="selection" width="42" />
      <el-table-column prop="name" label="名称" min-width="140">
        <template #default="{ row }">
          <span class="wt-name">{{ row.name }}</span>
        </template>
      </el-table-column>
      <el-table-column prop="description" label="描述" min-width="200">
        <template #default="{ row }">
          <span class="td-muted">{{ row.description || "-" }}</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="90">
        <template #default="{ row }">
          <el-tag :type="row.active ? 'success' : 'info'" size="small" effect="light">
            {{ row.active ? "启用" : "停用" }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="210" fixed="right">
        <template #default="{ row }">
          <el-button size="small" @click="toggle(row)">{{ row.active ? "停用" : "启用" }}</el-button>
          <el-button size="small" @click="openEdit(row)">编辑</el-button>
          <el-button size="small" type="warning" plain @click="remove(row)">归档</el-button>
        </template>
      </el-table-column>
    </el-table>

    <div class="pager">
      <el-pagination
        layout="total, prev, pager, next"
        :total="total"
        :page-size="pageSize"
        v-model:current-page="page"
        @current-change="load"
      />
    </div>

    <el-dialog
      v-model="dialogVisible"
      :title="editingId ? '编辑工作模板' : '新建工作模板'"
      width="440px"
      @closed="dialogRef?.resetFields()"
    >
      <el-form ref="dialogRef" :model="form" :rules="formRules" label-position="top" @submit.prevent="save">
        <el-form-item label="工作名称" prop="name">
          <el-input v-model="form.name" placeholder="如：主讲 / 助教 / 场务" maxlength="30" />
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="form.description" type="textarea" :rows="3" placeholder="可选" maxlength="200" show-word-limit />
        </el-form-item>
        <el-form-item label="状态">
          <el-text type="info" size="small">新建默认启用（归档请用列表中的「归档」按钮）</el-text>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.hint {
  font-size: 13px;
  color: var(--app-text-muted);
}
.wt-name {
  font-weight: 500;
}
</style>
