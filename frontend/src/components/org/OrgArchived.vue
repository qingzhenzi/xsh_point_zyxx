<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage, ElMessageBox, type TableInstance } from "element-plus";
import { Refresh } from "@element-plus/icons-vue";
import { orgApi, type OrgUser, type PointTemplate, type WorkTemplate, type TimeSlot, type GroupPreset } from "@/api";

const props = defineProps<{ orgId: string }>();

const loading = ref(false);
const members = ref<OrgUser[]>([]);
const templates = ref<PointTemplate[]>([]);
const works = ref<WorkTemplate[]>([]);
const timeSlots = ref<TimeSlot[]>([]);
const groups = ref<GroupPreset[]>([]);

const total = computed(() => members.value.length + templates.value.length + works.value.length + timeSlots.value.length + groups.value.length);

const memberTable = ref<TableInstance>();
const selection = ref<OrgUser[]>([]);
function onSelectionChange(rows: OrgUser[]) {
  selection.value = rows;
}

async function loadAll() {
  loading.value = true;
  try {
    const [m, t, w, s, g] = await Promise.all([
      orgApi.listUsers(props.orgId, { pageSize: 200, active: false, sort: "name", order: "asc" }),
      orgApi.listTemplates(props.orgId, { pageSize: 200, active: false }),
      orgApi.listWorks(props.orgId, { pageSize: 200, active: false }),
      orgApi.listTimeSlots(props.orgId, { pageSize: 200, active: false }),
      orgApi.listGroups(props.orgId, { pageSize: 200, active: false }),
    ]);
    members.value = m.list;
    templates.value = t.list;
    works.value = w.list;
    timeSlots.value = s.list;
    groups.value = g.list;
  } finally {
    loading.value = false;
  }
}

async function restoreMember(m: OrgUser) {
  await orgApi.updateUser(m.id, { active: true });
  members.value = members.value.filter((x) => x.id !== m.id);
  ElMessage.success(`已恢复成员「${m.name}」`);
}
async function restoreTemplate(t: PointTemplate) {
  await orgApi.updateTemplate(t.id, { active: true });
  templates.value = templates.value.filter((x) => x.id !== t.id);
  ElMessage.success(`已恢复积分模板「${t.name}」`);
}
async function restoreWork(w: WorkTemplate) {
  await orgApi.updateWork(w.id, { active: true });
  works.value = works.value.filter((x) => x.id !== w.id);
  ElMessage.success(`已恢复工作模板「${w.name}」`);
}
async function restoreTimeSlot(s: TimeSlot) {
  await orgApi.updateTimeSlot(s.id, { active: true });
  timeSlots.value = timeSlots.value.filter((x) => x.id !== s.id);
  ElMessage.success(`已恢复时段「${s.name}」`);
}
async function restoreGroup(g: GroupPreset) {
  await orgApi.updateGroup(g.id, { active: true });
  groups.value = groups.value.filter((x) => x.id !== g.id);
  ElMessage.success(`已恢复组「${g.name}」`);
}

async function batchRestore() {
  const rows = [...selection.value];
  if (!rows.length) return;
  try {
    await ElMessageBox.confirm(`确定恢复选中的 ${rows.length} 名成员吗？`, "批量恢复成员", { type: "warning" });
  } catch {
    return;
  }
  let ok = 0;
  let failed = 0;
  for (const r of rows) {
    try {
      await orgApi.updateUser(r.id, { active: true });
      ok++;
    } catch {
      failed++;
    }
  }
  selection.value = [];
  if (failed) ElMessage.warning(`批量完成：成功 ${ok} 人，失败 ${failed} 人`);
  else ElMessage.success(`已恢复 ${ok} 名成员`);
  loadAll();
}

function fmtPoint(p?: number) {
  return p === undefined ? "-" : p;
}

onMounted(loadAll);
/* 供父组件在 tab 切换时刷新数据（跨 tab 操作保证一致性） */
defineExpose({ reload: loadAll });
</script>

<template>
  <div v-loading="loading">
    <el-alert
      type="info"
      :closable="false"
      show-icon
      title="归档数据默认不在各列表中显示，历史积分流水与组内关系完整保留，可随时恢复。"
      style="margin-bottom: 14px"
    />

    <div class="archived-head">
      <span class="archived-count">共 {{ total }} 条归档记录</span>
      <el-button :icon="Refresh" size="small" @click="loadAll">刷新</el-button>
    </div>

    <!-- 归档成员 -->
    <div class="section">
      <div class="section-title">
        成员（{{ members.length }}）
        <el-button v-if="selection.length" size="small" type="success" plain @click="batchRestore">
          批量恢复（{{ selection.length }}）
        </el-button>
      </div>
      <el-table v-if="members.length" :data="members" size="small" stripe ref="memberTable" @selection-change="onSelectionChange">
        <el-table-column type="selection" width="42" />
        <el-table-column prop="name" label="姓名" min-width="120" />
        <el-table-column prop="description" label="描述" min-width="140">
          <template #default="{ row }"><span class="muted">{{ row.description || "-" }}</span></template>
        </el-table-column>
        <el-table-column label="绑定账号" min-width="170">
          <template #default="{ row }"><span class="muted">{{ row.user?.email ?? "未绑定" }}</span></template>
        </el-table-column>
        <el-table-column label="操作" width="90">
          <template #default="{ row }">
            <el-button size="small" type="success" plain @click="restoreMember(row)">恢复</el-button>
          </template>
        </el-table-column>
      </el-table>
      <p v-else class="empty">无归档成员</p>
    </div>

    <!-- 归档积分模板 -->
    <div class="section">
      <div class="section-title">积分模板（{{ templates.length }}）</div>
      <el-table v-if="templates.length" :data="templates" size="small" stripe>
        <el-table-column prop="name" label="名称" min-width="140" />
        <el-table-column label="分值" width="90" align="right">
          <template #default="{ row }">
            <span :class="row.point >= 0 ? 'plus' : 'minus'">{{ row.point > 0 ? `+${row.point}` : row.point }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="description" label="描述" min-width="160">
          <template #default="{ row }"><span class="muted">{{ row.description || "-" }}</span></template>
        </el-table-column>
        <el-table-column label="操作" width="90">
          <template #default="{ row }">
            <el-button size="small" type="success" plain @click="restoreTemplate(row)">恢复</el-button>
          </template>
        </el-table-column>
      </el-table>
      <p v-else class="empty">无归档积分模板</p>
    </div>

    <!-- 归档工作模板 -->
    <div class="section">
      <div class="section-title">工作模板（{{ works.length }}）</div>
      <el-table v-if="works.length" :data="works" size="small" stripe>
        <el-table-column prop="name" label="名称" min-width="140" />
        <el-table-column prop="description" label="描述" min-width="160">
          <template #default="{ row }"><span class="muted">{{ row.description || "-" }}</span></template>
        </el-table-column>
        <el-table-column label="操作" width="90">
          <template #default="{ row }">
            <el-button size="small" type="success" plain @click="restoreWork(row)">恢复</el-button>
          </template>
        </el-table-column>
      </el-table>
      <p v-else class="empty">无归档工作模板</p>
    </div>

    <!-- 归档时段 -->
    <div class="section">
      <div class="section-title">时段（{{ timeSlots.length }}）</div>
      <el-table v-if="timeSlots.length" :data="timeSlots" size="small" stripe>
        <el-table-column prop="name" label="名称" min-width="140" />
        <el-table-column label="时间" min-width="140">
          <template #default="{ row }"><span class="muted">{{ row.startTime }} - {{ row.endTime }}</span></template>
        </el-table-column>
        <el-table-column label="操作" width="90">
          <template #default="{ row }">
            <el-button size="small" type="success" plain @click="restoreTimeSlot(row)">恢复</el-button>
          </template>
        </el-table-column>
      </el-table>
      <p v-else class="empty">无归档时段</p>
    </div>

    <!-- 归档组 -->
    <div class="section">
      <div class="section-title">组（{{ groups.length }}）</div>
      <el-table v-if="groups.length" :data="groups" size="small" stripe>
        <el-table-column prop="name" label="名称" min-width="140" />
        <el-table-column prop="description" label="描述" min-width="160">
          <template #default="{ row }"><span class="muted">{{ row.description || "-" }}</span></template>
        </el-table-column>
        <el-table-column label="操作" width="90">
          <template #default="{ row }">
            <el-button size="small" type="success" plain @click="restoreGroup(row)">恢复</el-button>
          </template>
        </el-table-column>
      </el-table>
      <p v-else class="empty">无归档组</p>
    </div>
  </div>
</template>

<style scoped>
.archived-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}
.archived-count {
  font-size: 13px;
  color: var(--app-text-muted);
}
.section {
  margin-bottom: 18px;
}
.section-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 14px;
  font-weight: 600;
  margin-bottom: 8px;
}
.empty {
  font-size: 13px;
  color: var(--app-text-muted);
  background: var(--el-fill-color-lighter);
  border-radius: 8px;
  padding: 12px;
  text-align: center;
}
.muted {
  color: var(--app-text-muted);
}
.plus {
  color: #22a05c;
}
.minus {
  color: #e5484d;
}
</style>
