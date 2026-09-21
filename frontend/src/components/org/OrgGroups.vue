<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { ElMessage, ElMessageBox, type FormInstance, type TableInstance } from "element-plus";
import { Plus, Close, EditPen } from "@element-plus/icons-vue";
import { orgApi, type GroupMember, type GroupPreset, type WorkTemplate } from "@/api";
import MemberSelect from "./MemberSelect.vue";

const props = defineProps<{ orgId: string }>();

const list = ref<GroupPreset[]>([]);
const works = ref<WorkTemplate[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const loading = ref(false);

/* 组编辑 */
const groupDialog = ref(false);
const groupRef = ref<FormInstance>();
const editingGroupId = ref("");
const groupForm = reactive({ name: "", description: "" });
const groupRules = { name: [{ required: true, message: "请输入组名", trigger: "blur" }] };

/* 加成员 */
const memberDialog = ref(false);
const memberGroupId = ref("");
const memberForm = reactive({ orgMemberId: "", workTemplateId: "" });

/* ---------- 组员编辑 / 迁移 ---------- */
const editDialog = ref(false);
const editRef = ref<FormInstance>();
const editForm = reactive({
  memberId: "",
  sourceGroupId: "",
  memberName: "",
  groupId: "", // 目标组（变化即迁移）
  workTemplateId: "",
});
const editRules = {
  groupId: [{ required: true, message: "请选择所在组", trigger: "change" }],
  workTemplateId: [{ required: true, message: "请选择工作模板", trigger: "change" }],
};
const editIsTransfer = computed(() => !!editForm.groupId && editForm.groupId !== editForm.sourceGroupId);

function openEditMember(g: GroupPreset, m: GroupMember) {
  editForm.memberId = m.id;
  editForm.sourceGroupId = g.id;
  editForm.memberName = m.orgMember?.name ?? "该成员";
  editForm.groupId = g.id;
  editForm.workTemplateId = m.workTemplateId;
  editDialog.value = true;
}

async function saveMemberEdit() {
  const valid = await editRef.value?.validate().catch(() => false);
  if (!valid) return;
  try {
    await orgApi.updateGroupMember(editForm.sourceGroupId, editForm.memberId, {
      groupId: editForm.groupId,
      workTemplateId: editForm.workTemplateId,
    });
    ElMessage.success(editIsTransfer.value ? "已迁移" : "已更新");
    editDialog.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  }
}

/* ---------- 批量迁移 ---------- */
const selectedMemberIds = ref<string[]>([]);
/** 组员 id → 所在组 id（跨组多选用） */
const memberGroupMap = ref<Record<string, string>>({});
function toggleMemberSelect(id: string, checked: boolean, groupId: string) {
  if (checked) {
    memberGroupMap.value[id] = groupId;
    selectedMemberIds.value = [...selectedMemberIds.value, id];
  } else {
    delete memberGroupMap.value[id];
    selectedMemberIds.value = selectedMemberIds.value.filter((x) => x !== id);
  }
}

const transferDialog = ref(false);
const transferRef = ref<FormInstance>();
const transferForm = reactive({ groupId: "", workTemplateId: "" });
const transferRules = {
  groupId: [{ required: true, message: "请选择目标组", trigger: "change" }],
  workTemplateId: [{ required: true, message: "请选择工作模板", trigger: "change" }],
};

function openBatchTransfer() {
  if (!selectedMemberIds.value.length) return;
  transferForm.groupId = "";
  transferForm.workTemplateId = "";
  transferDialog.value = true;
}

async function batchTransfer() {
  const valid = await transferRef.value?.validate().catch(() => false);
  if (!valid) return;
  const items = selectedMemberIds.value.map((id) => ({ id, from: memberGroupMap.value[id] }));
  try {
    await ElMessageBox.confirm(
      `将选中的 ${items.length} 条组员记录迁移到「${list.value.find((g) => g.id === transferForm.groupId)?.name ?? "目标组"}」并设置工作，原组关系将被移除。继续？`,
      "批量迁移",
      { type: "warning", confirmButtonText: "开始迁移", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  let success = 0;
  let failed = 0;
  for (const it of items) {
    try {
      await orgApi.updateGroupMember(it.from, it.id, {
        groupId: transferForm.groupId,
        workTemplateId: transferForm.workTemplateId,
      });
      success++;
    } catch {
      failed++;
    }
  }
  selectedMemberIds.value = [];
  transferDialog.value = false;
  load();
  if (failed) ElMessage.warning(`迁移完成：成功 ${success} 条，失败 ${failed} 条`);
  else ElMessage.success(`已迁移 ${success} 条组员记录`);
}

async function load() {
  loading.value = true;
  try {
    const [data, worksData] = await Promise.all([
      orgApi.listGroups(props.orgId, { page: page.value, pageSize }),
      orgApi.listWorks(props.orgId, { page: 1, pageSize: 100 }),
    ]);
    list.value = data.list;
    total.value = data.total;
    works.value = worksData.list;
    selectedMemberIds.value = []; // 组员数据已刷新，清空跨组选中
  } finally {
    loading.value = false;
  }
}

function openCreateGroup() {
  editingGroupId.value = "";
  groupForm.name = "";
  groupForm.description = "";
  groupDialog.value = true;
}

function openEditGroup(g: GroupPreset) {
  editingGroupId.value = g.id;
  groupForm.name = g.name;
  groupForm.description = g.description ?? "";
  groupDialog.value = true;
}

async function saveGroup() {
  const valid = await groupRef.value?.validate().catch(() => false);
  if (!valid) return;
  const payload = { name: groupForm.name.trim(), description: groupForm.description.trim() || null };
  try {
    if (editingGroupId.value) {
      await orgApi.updateGroup(editingGroupId.value, payload);
      ElMessage.success("更新成功");
    } else {
      await orgApi.createGroup({ orgId: props.orgId, ...payload });
      ElMessage.success("创建成功");
    }
    groupDialog.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  }
}

async function removeGroup(g: GroupPreset) {
  try {
    await ElMessageBox.confirm(`确定归档组「${g.name}」吗？归档后不再显示，组内成员关系保留，可在归档数据页恢复。`, "归档组", {
      type: "warning",
      confirmButtonText: "确定归档",
      cancelButtonText: "取消",
    });
  } catch {
    return;
  }
  try {
    await orgApi.updateGroup(g.id, { active: false });
    ElMessage.success("已归档");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "归档失败");
  }
}

/* ---------- 批量归档 ---------- */
const tableRef = ref<TableInstance>();
const selection = ref<GroupPreset[]>([]);
function onSelectionChange(rows: GroupPreset[]) {
  selection.value = rows;
}
async function batchRemoveGroups() {
  const count = selection.value.length;
  if (!count) return;
  try {
    await ElMessageBox.confirm(
      `确定归档选中的 ${count} 个组吗？归档后不再显示，组内成员关系保留，可在归档数据页恢复。`,
      "批量归档组",
      { type: "warning", confirmButtonText: "确定归档", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  let success = 0;
  let failed = 0;
  for (const g of [...selection.value]) {
    try {
      await orgApi.updateGroup(g.id, { active: false });
      success++;
    } catch {
      failed++;
    }
  }
  selection.value = [];
  load();
  if (failed) ElMessage.warning(`批量完成：成功 ${success} 个，失败 ${failed} 个`);
  else ElMessage.success(`已归档 ${success} 个组`);
}

function openAddMember(groupId: string) {
  memberGroupId.value = groupId;
  memberForm.orgMemberId = "";
  memberForm.workTemplateId = "";
  memberDialog.value = true;
}

async function addMember() {
  if (!memberForm.orgMemberId || !memberForm.workTemplateId) {
    ElMessage.warning("请选择成员和工作模板");
    return;
  }
  try {
    await orgApi.addGroupMember(memberGroupId.value, memberForm.orgMemberId, memberForm.workTemplateId);
    ElMessage.success("添加成功");
    memberDialog.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "添加失败");
  }
}

async function removeMember(groupId: string, memberId: string, name: string) {
  try {
    await ElMessageBox.confirm(`确定将「${name}」移出该组吗？`, "移出成员", { type: "warning" });
  } catch {
    return;
  }
  try {
    await orgApi.removeGroupMember(groupId, memberId);
    ElMessage.success("已移除");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "移除失败");
  }
}

onMounted(load);
/* 供父组件在 tab 切换时刷新数据（跨 tab 操作保证一致性） */
defineExpose({ reload: load });
</script>

<template>
  <div>
    <div class="toolbar">
      <span class="hint">组预设按「成员 + 工作模板」编排，用于批量描述人员分工</span>
      <div class="spacer" />
      <el-button type="warning" plain :disabled="!selectedMemberIds.length" @click="openBatchTransfer">
        批量迁移（{{ selectedMemberIds.length }}）
      </el-button>
      <el-button type="warning" plain :disabled="!selection.length" @click="batchRemoveGroups">
        批量归档（{{ selection.length }}）
      </el-button>
      <el-button type="primary" :icon="Plus" @click="openCreateGroup">新建组</el-button>
    </div>

    <el-table ref="tableRef" :data="list" v-loading="loading" stripe @selection-change="onSelectionChange">
      <el-table-column type="selection" width="42" />
      <el-table-column prop="name" label="组名" width="130">
        <template #default="{ row }">
          <span class="group-name">{{ row.name }}</span>
        </template>
      </el-table-column>
      <el-table-column prop="description" label="描述" width="150">
        <template #default="{ row }">
          <span class="td-muted">{{ row.description || "-" }}</span>
        </template>
      </el-table-column>
      <el-table-column label="成员（姓名 · 工作）" min-width="300">
        <template #default="{ row }">
          <div v-if="!row.groupMembers?.length" class="td-muted">暂无成员</div>
          <div v-else class="tag-wrap">
            <span v-for="m in row.groupMembers" :key="m.id" class="member-chip">
              <el-checkbox
                :model-value="selectedMemberIds.includes(m.id)"
                class="chip-check"
                @change="(v: boolean | string | number) => toggleMemberSelect(m.id, !!v, row.id)"
              />
              <span class="chip-name" @click="openEditMember(row, m)">
                {{ m.orgMember?.name ?? "?" }} · {{ m.workTemplate?.name ?? "?" }}
              </span>
              <el-icon class="chip-edit" title="编辑/迁移" @click="openEditMember(row, m)"><EditPen /></el-icon>
              <el-icon class="chip-close" title="移出" @click="removeMember(row.id, m.id, m.orgMember?.name ?? '该成员')"><Close /></el-icon>
            </span>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="220" fixed="right">
        <template #default="{ row }">
          <el-button size="small" type="primary" plain @click="openAddMember(row.id)">加成员</el-button>
          <el-button size="small" @click="openEditGroup(row)">编辑</el-button>
          <el-button size="small" type="warning" plain @click="removeGroup(row)">归档</el-button>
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

    <!-- 组编辑 -->
    <el-dialog
      v-model="groupDialog"
      :title="editingGroupId ? '编辑组' : '新建组'"
      width="440px"
      @closed="groupRef?.resetFields()"
    >
      <el-form ref="groupRef" :model="groupForm" :rules="groupRules" label-position="top" @submit.prevent="saveGroup">
        <el-form-item label="组名" prop="name">
          <el-input v-model="groupForm.name" placeholder="如：周日班会组" maxlength="30" />
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="groupForm.description" type="textarea" :rows="3" placeholder="可选" maxlength="200" show-word-limit />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="groupDialog = false">取消</el-button>
        <el-button type="primary" @click="saveGroup">保存</el-button>
      </template>
    </el-dialog>

    <!-- 加成员 -->
    <el-dialog v-model="memberDialog" title="添加组成员" width="440px">
      <el-form label-position="top" @submit.prevent="addMember">
        <el-form-item label="成员" required>
          <MemberSelect v-model="memberForm.orgMemberId" :org-id="props.orgId" />
        </el-form-item>
        <el-form-item label="工作模板" required>
          <el-select v-model="memberForm.workTemplateId" placeholder="选择该成员在本组承担的工作" filterable style="width: 100%">
            <el-option v-for="w in works" :key="w.id" :label="w.name" :value="w.id" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="memberDialog = false">取消</el-button>
        <el-button type="primary" @click="addMember">添加</el-button>
      </template>
    </el-dialog>

    <!-- 编辑/迁移组员 -->
    <el-dialog
      v-model="editDialog"
      :title="editIsTransfer ? '迁移组员' : '编辑组员'"
      width="440px"
      @closed="editRef?.resetFields()"
    >
      <el-form ref="editRef" :model="editForm" :rules="editRules" label-position="top" @submit.prevent="saveMemberEdit">
        <el-form-item label="成员">
          <span class="edit-member-name">{{ editForm.memberName }}</span>
        </el-form-item>
        <el-form-item label="所在组" prop="groupId">
          <el-select v-model="editForm.groupId" filterable style="width: 100%">
            <el-option v-for="g in list" :key="g.id" :label="g.name" :value="g.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="组内工作" prop="workTemplateId">
          <el-select v-model="editForm.workTemplateId" filterable style="width: 100%">
            <el-option v-for="w in works" :key="w.id" :label="w.name" :value="w.id" />
          </el-select>
        </el-form-item>
        <p v-if="editIsTransfer" class="transfer-tip">
          将从「{{ list.find((g) => g.id === editForm.sourceGroupId)?.name }}」移出并加入所选组。
        </p>
      </el-form>
      <template #footer>
        <el-button @click="editDialog = false">取消</el-button>
        <el-button type="primary" @click="saveMemberEdit">{{ editIsTransfer ? '迁移' : '保存' }}</el-button>
      </template>
    </el-dialog>

    <!-- 批量迁移 -->
    <el-dialog v-model="transferDialog" title="批量迁移组员" width="440px" @closed="transferRef?.resetFields()">
      <el-form ref="transferRef" :model="transferForm" :rules="transferRules" label-position="top" @submit.prevent="batchTransfer">
        <el-form-item label="目标组" prop="groupId">
          <el-select v-model="transferForm.groupId" placeholder="选择目标组" filterable style="width: 100%">
            <el-option v-for="g in list" :key="g.id" :label="g.name" :value="g.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="组内工作" prop="workTemplateId">
          <el-select v-model="transferForm.workTemplateId" placeholder="选择目标组内的工作" filterable style="width: 100%">
            <el-option v-for="w in works" :key="w.id" :label="w.name" :value="w.id" />
          </el-select>
        </el-form-item>
        <p class="transfer-tip">选中的 {{ selectedMemberIds.length }} 条组员记录将迁入目标组，原组关系移除；留在原组的按相同内容计入成功。</p>
      </el-form>
      <template #footer>
        <el-button @click="transferDialog = false">取消</el-button>
        <el-button type="warning" @click="batchTransfer">开始迁移</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.hint {
  font-size: 13px;
  color: var(--app-text-muted);
}
.group-name {
  font-weight: 500;
}
.tag-wrap {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.member-chip {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 1px 6px 1px 2px;
  border: 1px solid var(--el-border-color);
  border-radius: 12px;
  font-size: 12px;
  line-height: 20px;
  background: var(--el-fill-color-lighter);
}
.chip-check {
  height: 18px;
}
.chip-check :deep(.el-checkbox__inner) {
  width: 13px;
  height: 13px;
}
.chip-name {
  cursor: pointer;
}
.chip-name:hover {
  text-decoration: underline;
}
.chip-edit,
.chip-close {
  cursor: pointer;
  color: var(--app-text-muted);
  font-size: 13px;
}
.chip-edit:hover {
  color: var(--el-color-primary);
}
.chip-close:hover {
  color: var(--el-color-danger);
}
.edit-member-name {
  font-weight: 500;
}
.transfer-tip {
  margin: 0;
  font-size: 12px;
  color: var(--app-text-muted);
}
</style>
