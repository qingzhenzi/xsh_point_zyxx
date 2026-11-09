<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { ElMessage, ElMessageBox, type FormInstance, type TableInstance } from "element-plus";
import { Plus } from "@element-plus/icons-vue";
import { orgApi, type PointTemplate, type WorkTemplate } from "@/api";

const props = defineProps<{ orgId: string }>();

const list = ref<PointTemplate[]>([]);
const works = ref<WorkTemplate[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const loading = ref(false);

const dialogVisible = ref(false);
const dialogRef = ref<FormInstance>();
const editingId = ref("");
const form = reactive({
  name: "",
  /** fixed：固定分；range：范围分（加分时只能在范围内定分） */
  scoreMode: "fixed" as "fixed" | "range",
  point: 1,
  minPoint: 1,
  maxPoint: 10,
  description: "",
  workTemplateId: null as string | null,
  active: true,
});
const formRules = { name: [{ required: true, message: "请输入模板名称", trigger: "blur" }] };

function rangeHint() {
  return form.minPoint < 0 || form.point < 0
    ? "扣分模板请使用负数（如 -10 表示扣 10 分，范围为 -10 ~ -3 即扣 3~10 分）"
    : "加分模板为正数；扣分模板请使用负数";
}

async function load() {
  loading.value = true;
  try {
    const [data, workData] = await Promise.all([
      orgApi.listTemplates(props.orgId, { page: page.value, pageSize }),
      // 工作模板用于关联下拉（后端单页上限 100）
      orgApi.listWorks(props.orgId, { page: 1, pageSize: 100 }),
    ]);
    list.value = data.list;
    total.value = data.total;
    works.value = workData.list;
  } finally {
    loading.value = false;
  }
}

function openCreate() {
  editingId.value = "";
  Object.assign(form, {
    name: "",
    scoreMode: "fixed",
    point: 1,
    minPoint: 1,
    maxPoint: 10,
    description: "",
    workTemplateId: null,
    active: true,
  });
  dialogVisible.value = true;
}

function openEdit(t: PointTemplate) {
  editingId.value = t.id;
  const isRange = t.minPoint != null || t.maxPoint != null;
  Object.assign(form, {
    name: t.name,
    scoreMode: isRange ? "range" : "fixed",
    point: t.point,
    // 带符号存储（扣分为负区间，如 -10 ~ -3），与 point 输入习惯一致
    minPoint: isRange ? (t.minPoint ?? t.point) : 1,
    maxPoint: isRange ? (t.maxPoint ?? t.point) : 10,
    description: t.description ?? "",
    workTemplateId: t.workTemplateId,
    active: t.active,
  });
  dialogVisible.value = true;
}

async function save() {
  const valid = await dialogRef.value?.validate().catch(() => false);
  if (!valid) return;

  const isRange = form.scoreMode === "range";
  if (isRange && form.minPoint > form.maxPoint) {
    ElMessage.warning("范围下限不能大于上限");
    return;
  }
  if (isRange && (form.point < form.minPoint || form.point > form.maxPoint)) {
    ElMessage.warning("默认分值需在范围内，它将作为选择模板时的预填值");
    return;
  }

  const payload = {
    name: form.name.trim(),
    point: form.point,
    minPoint: isRange ? form.minPoint : null,
    maxPoint: isRange ? form.maxPoint : null,
    description: form.description.trim() || null,
    workTemplateId: form.workTemplateId || null,
    active: form.active,
  };
  try {
    if (editingId.value) {
      await orgApi.updateTemplate(editingId.value, payload);
      ElMessage.success("更新成功");
    } else {
      await orgApi.createTemplate({ orgId: props.orgId, ...payload });
      ElMessage.success("创建成功");
    }
    dialogVisible.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  }
}

async function remove(t: PointTemplate) {
  try {
    await ElMessageBox.confirm(`确定归档模板「${t.name}」吗？`, "归档模板", {
      type: "warning",
      confirmButtonText: "确定归档",
      cancelButtonText: "取消",
    });
  } catch {
    return;
  }
  try {
    await orgApi.updateTemplate(t.id, { active: false });
    ElMessage.success("已归档");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "归档失败");
  }
}

/* ---------- 批量归档 ---------- */
const tableRef = ref<TableInstance>();
const selection = ref<PointTemplate[]>([]);
function onSelectionChange(rows: PointTemplate[]) {
  selection.value = rows;
}
async function batchRemove() {
  const count = selection.value.length;
  if (!count) return;
  try {
    await ElMessageBox.confirm(`确定归档选中的 ${count} 个模板吗？归档后不再显示，可在归档数据页恢复。`, "批量归档模板", {
      type: "warning",
      confirmButtonText: "确定归档",
      cancelButtonText: "取消",
    });
  } catch {
    return;
  }
  let success = 0;
  let failed = 0;
  for (const t of [...selection.value]) {
    try {
      await orgApi.updateTemplate(t.id, { active: false });
      success++;
    } catch {
      failed++;
    }
  }
  selection.value = [];
  load();
  if (failed) ElMessage.warning(`批量完成：成功 ${success} 个，失败 ${failed} 个`);
  else ElMessage.success(`已归档 ${success} 个模板`);
}

onMounted(load);

/** 分值展示：正数带 + 号 */
function fmtPoint(v: number) {
  return v > 0 ? `+${v}` : `${v}`;
}
/* 供父组件在 tab 切换时刷新数据（跨 tab 操作保证一致性） */
defineExpose({ reload: load });
</script>

<template>
  <div>
    <div class="toolbar">
      <span class="hint">预设常用积分操作，发放积分时可直接套用</span>
      <div class="spacer" />
      <el-button type="warning" plain :disabled="!selection.length" @click="batchRemove">
        批量归档（{{ selection.length }}）
      </el-button>
      <el-button type="primary" :icon="Plus" @click="openCreate">新建模板</el-button>
    </div>

    <el-table ref="tableRef" :data="list" v-loading="loading" stripe @selection-change="onSelectionChange">
      <el-table-column type="selection" width="42" />
      <el-table-column prop="name" label="名称" min-width="140">
        <template #default="{ row }">
          <span class="tpl-name">{{ row.name }}</span>
        </template>
      </el-table-column>
      <el-table-column label="积分" min-width="140">
        <template #default="{ row }">
          <span :class="row.point >= 0 ? 'delta plus' : 'delta minus'">
            {{ row.minPoint != null || row.maxPoint != null
              ? `${fmtPoint(row.minPoint ?? row.point)} ~ ${fmtPoint(row.maxPoint ?? row.point)}`
              : fmtPoint(row.point) }}
          </span>
          <el-tag v-if="row.minPoint != null || row.maxPoint != null" size="small" effect="plain" style="margin-left: 4px">范围</el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="description" label="描述" min-width="160">
        <template #default="{ row }">
          <span class="td-muted">{{ row.description || "-" }}</span>
        </template>
      </el-table-column>
      <el-table-column label="关联工作模板" min-width="130">
        <template #default="{ row }">
          <el-tag v-if="row.workTemplate" size="small" effect="plain">{{ row.workTemplate.name }}</el-tag>
          <span v-else class="td-muted">-</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="90">
        <template #default="{ row }">
          <el-tag :type="row.active ? 'success' : 'info'" size="small" effect="light">
            {{ row.active ? "启用" : "停用" }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="160" fixed="right">
        <template #default="{ row }">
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
      :title="editingId ? '编辑模板' : '新建模板'"
      width="460px"
      @closed="dialogRef?.resetFields()"
    >
      <el-form ref="dialogRef" :model="form" :rules="formRules" label-position="top" @submit.prevent="save">
        <el-form-item label="模板名称" prop="name">
          <el-input v-model="form.name" placeholder="如：活动主持" maxlength="30" />
        </el-form-item>
        <el-form-item label="分数模式">
          <el-radio-group v-model="form.scoreMode">
            <el-radio-button value="fixed">固定分数</el-radio-button>
            <el-radio-button value="range">范围分数</el-radio-button>
          </el-radio-group>
          <div class="mode-tip">
            {{ form.scoreMode === "range"
              ? "发放积分时只能在范围内定分，默认值作为预填"
              : "发放积分时按固定分数发放" }}
          </div>
        </el-form-item>
        <template v-if="form.scoreMode === 'range'">
          <el-form-item label="分数范围">
            <div class="range-row">
              <el-input-number v-model="form.minPoint" :min="-100000" :max="100000" :step="0.1" />
              <span class="range-sep">~</span>
              <el-input-number v-model="form.maxPoint" :min="-100000" :max="100000" :step="0.1" />
            </div>
          </el-form-item>
          <el-form-item label="默认分值">
            <el-input-number v-model="form.point" :min="-100000" :max="100000" :step="0.1" style="width: 160px" />
            <div class="mode-tip">需在范围内，选择模板时预填该值（仍可调整）</div>
          </el-form-item>
        </template>
        <el-form-item v-else label="积分值">
          <el-input-number v-model="form.point" :min="-100000" :max="100000" :step="0.1" style="width: 160px" />
        </el-form-item>
        <el-alert type="info" :closable="false" :title="rangeHint()" style="margin-bottom: 16px" />
        <el-form-item label="描述">
          <el-input v-model="form.description" type="textarea" :rows="3" placeholder="可选" maxlength="200" show-word-limit />
        </el-form-item>
        <el-form-item label="关联工作模板">
          <el-select v-model="form.workTemplateId" clearable placeholder="可选，选择关联的工作模板" style="width: 100%">
            <el-option v-for="w in works" :key="w.id" :label="w.name" :value="w.id" />
          </el-select>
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
.mode-tip {
  font-size: 12px;
  color: var(--app-text-muted);
  line-height: 1.5;
  margin-top: 4px;
  width: 100%;
}
.range-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.range-sep {
  color: var(--app-text-muted);
}
.tpl-name {
  font-weight: 500;
}
.delta {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.delta.plus {
  color: #22a05c;
}
.delta.minus {
  color: #e5484d;
}
</style>
