<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { ElMessage, ElMessageBox, type FormInstance, type TableInstance } from "element-plus";
import { Plus } from "@element-plus/icons-vue";
import { orgApi, type TimeSlot } from "@/api";

/**
 * 时段配置管理（上午/中午/下午等，组织自定义）
 * 发放积分时可选择时段，流水按时段记录与筛选
 */
const props = defineProps<{ orgId: string }>();

const list = ref<TimeSlot[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const loading = ref(false);

const dialogVisible = ref(false);
const dialogRef = ref<FormInstance>();
const editingId = ref("");
const form = reactive({ name: "", time: ["", ""] as [string, string], sort: 0, active: true });
const formRules = { name: [{ required: true, message: "请输入时段名称", trigger: "blur" }] };

function slotTime(slot: TimeSlot) {
  return slot.startTime && slot.endTime ? `${slot.startTime} ~ ${slot.endTime}` : "全天";
}

async function load() {
  loading.value = true;
  try {
    const data = await orgApi.listTimeSlots(props.orgId, { page: page.value, pageSize });
    list.value = data.list;
    total.value = data.total;
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  editingId.value = "";
  Object.assign(form, { name: "", time: ["", ""], sort: 0, active: true });
  dialogVisible.value = true;
}

function openEdit(slot: TimeSlot) {
  editingId.value = slot.id;
  Object.assign(form, {
    name: slot.name,
    time: [slot.startTime ?? "", slot.endTime ?? ""] as [string, string],
    sort: slot.sort,
    active: slot.active,
  });
  dialogVisible.value = true;
}

async function save() {
  const valid = await dialogRef.value?.validate().catch(() => false);
  if (!valid) return;
  const [startTime, endTime] = form.time;
  if (startTime && endTime && startTime >= endTime) {
    ElMessage.warning("开始时间需早于结束时间");
    return;
  }
  const payload = {
    name: form.name.trim(),
    startTime: startTime || null,
    endTime: endTime || null,
    sort: form.sort,
    active: form.active,
  };
  try {
    if (editingId.value) {
      await orgApi.updateTimeSlot(editingId.value, payload);
      ElMessage.success("更新成功");
    } else {
      await orgApi.createTimeSlot({ orgId: props.orgId, ...payload });
      ElMessage.success("创建成功");
    }
    dialogVisible.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  }
}

async function toggle(slot: TimeSlot) {
  try {
    await orgApi.updateTimeSlot(slot.id, { active: !slot.active });
    ElMessage.success(slot.active ? "已停用" : "已启用");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  }
}

async function remove(slot: TimeSlot) {
  try {
    await ElMessageBox.confirm(
      `确定归档时段「${slot.name}」吗？历史流水保留，仅解除关联。`,
      "归档时段",
      { type: "warning", confirmButtonText: "确定归档", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  try {
    await orgApi.updateTimeSlot(slot.id, { active: false });
    ElMessage.success("已归档");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "归档失败");
  }
}

/* ---------- 批量归档 ---------- */
const tableRef = ref<TableInstance>();
const selection = ref<TimeSlot[]>([]);
function onSelectionChange(rows: TimeSlot[]) {
  selection.value = rows;
}
async function batchRemove() {
  const count = selection.value.length;
  if (!count) return;
  try {
    await ElMessageBox.confirm(
      `确定归档选中的 ${count} 个时段吗？历史流水保留，仅解除关联。`,
      "批量归档时段",
      { type: "warning", confirmButtonText: "确定归档", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  let success = 0;
  let failed = 0;
  for (const s of [...selection.value]) {
    try {
      await orgApi.updateTimeSlot(slot.id, { active: false });
      success++;
    } catch {
      failed++;
    }
  }
  selection.value = [];
  load();
  if (failed) ElMessage.warning(`批量完成：成功 ${success} 个，失败 ${failed} 个`);
  else ElMessage.success(`已归档 ${success} 个时段`);
}

onMounted(load);
/* 供父组件在 tab 切换时刷新数据（跨 tab 操作保证一致性） */
defineExpose({ reload: load });
</script>

<template>
  <div>
    <div class="toolbar">
      <span class="hint">时段用于发放积分时标记来源时间段，流水可按时段筛选</span>
      <div class="spacer" />
      <el-button type="warning" plain :disabled="!selection.length" @click="batchRemove">
        批量归档（{{ selection.length }}）
      </el-button>
      <el-button type="primary" :icon="Plus" @click="openCreate">新建时段</el-button>
    </div>

    <el-table ref="tableRef" :data="list" v-loading="loading" stripe @selection-change="onSelectionChange">
      <el-table-column type="selection" width="42" />
      <el-table-column prop="name" label="时段名称" min-width="140">
        <template #default="{ row }">
          <span class="slot-name">{{ row.name }}</span>
        </template>
      </el-table-column>
      <el-table-column label="时间范围" min-width="160">
        <template #default="{ row }">
          <span class="td-muted">{{ slotTime(row) }}</span>
        </template>
      </el-table-column>
      <el-table-column prop="sort" label="排序" width="80" align="center" />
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
      :title="editingId ? '编辑时段' : '新建时段'"
      width="440px"
      @closed="dialogRef?.resetFields()"
    >
      <el-form ref="dialogRef" :model="form" :rules="formRules" label-position="top" @submit.prevent="save">
        <el-form-item label="时段名称" prop="name">
          <el-input v-model="form.name" placeholder="如：上午 / 中午 / 下午" maxlength="20" />
        </el-form-item>
        <el-form-item label="时间范围">
          <div class="time-row">
            <el-time-picker
              v-model="form.time[0]"
              format="HH:mm"
              value-format="HH:mm"
              placeholder="开始（可选）"
              class="time-input"
            />
            <span class="time-sep">~</span>
            <el-time-picker
              v-model="form.time[1]"
              format="HH:mm"
              value-format="HH:mm"
              placeholder="结束（可选）"
              class="time-input"
            />
          </div>
        </el-form-item>
        <el-form-item label="排序">
          <el-input-number v-model="form.sort" :min="0" :max="999" controls-position="right" />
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
.slot-name {
  font-weight: 500;
}
.time-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}
.time-input {
  flex: 1;
}
.time-sep {
  color: var(--app-text-muted);
}
</style>
