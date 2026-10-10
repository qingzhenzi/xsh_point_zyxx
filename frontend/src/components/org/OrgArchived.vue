<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { ElMessage, ElMessageBox, type TableInstance } from "element-plus";
import { Refresh } from "@element-plus/icons-vue";
import { attendanceApi, orgApi, type OrgMember, type PointTemplate, type WorkTemplate, type TimeSlot, type GroupPreset, type Schedule, type ScheduleChangeRequest, type ScheduledTask, type AttendanceRecord } from "@/api";

const props = defineProps<{ orgId: string }>();

const loading = ref(false);
const PAGE_SIZE = 20;

/* 各归档节：服务端分页 */
function newSection<T>() {
  return reactive({ list: [] as T[], total: 0, page: 1 });
}
const members = newSection<OrgMember>();
const templates = newSection<PointTemplate>();
const works = newSection<WorkTemplate>();
const timeSlots = newSection<TimeSlot>();
const groups = newSection<GroupPreset>();
const schedules = newSection<Schedule>();
const scheduleRequests = newSection<ScheduleChangeRequest>();
const tasks = newSection<ScheduledTask>();
/** 归档考勤记录：接口非分页，一次全量；无考勤权限时置 denied 提示 */
const attendance = reactive({ list: [] as AttendanceRecord[], total: 0, page: 1 });
const attendanceDenied = ref(false);
const attendanceSelection = ref<AttendanceRecord[]>([]);
const total = computed(
  () => members.total + templates.total + works.total + timeSlots.total + groups.total + schedules.total + scheduleRequests.total + tasks.total + attendance.total
);

const ATT_STATUS_TEXT: Record<string, string> = { normal: "正常", late: "迟到", early: "早退", late_early: "迟到+早退" };
const ATT_REVIEW_TEXT: Record<string, string> = { pending: "待审核", done: "完成", questioned: "未完成" };

const memberTable = ref<TableInstance>();
const selection = ref<OrgMember[]>([]);
function onSelectionChange(rows: OrgMember[]) {
  selection.value = rows;
}

const loaders = {
  members: async (page: number) => {
    const r = await orgApi.listUsers(props.orgId, { page, pageSize: PAGE_SIZE, active: false, sort: "name", order: "asc" });
    Object.assign(members, { list: r.list, total: r.total, page });
  },
  templates: async (page: number) => {
    const r = await orgApi.listTemplates(props.orgId, { page, pageSize: PAGE_SIZE, active: false });
    Object.assign(templates, { list: r.list, total: r.total, page });
  },
  works: async (page: number) => {
    const r = await orgApi.listWorks(props.orgId, { page, pageSize: PAGE_SIZE, active: false });
    Object.assign(works, { list: r.list, total: r.total, page });
  },
  timeSlots: async (page: number) => {
    const r = await orgApi.listTimeSlots(props.orgId, { page, pageSize: PAGE_SIZE, active: false });
    Object.assign(timeSlots, { list: r.list, total: r.total, page });
  },
  groups: async (page: number) => {
    const r = await orgApi.listGroups(props.orgId, { page, pageSize: PAGE_SIZE, active: false });
    Object.assign(groups, { list: r.list, total: r.total, page });
  },
  schedules: async (page: number) => {
    const r = await orgApi.schedule.list(props.orgId, { page, pageSize: PAGE_SIZE, active: "false" });
    Object.assign(schedules, { list: r.list, total: r.total, page });
  },
  scheduleRequests: async (page: number) => {
    const r = await orgApi.scheduleRequest.list(props.orgId, { page, pageSize: PAGE_SIZE, active: "false", status: "all" });
    Object.assign(scheduleRequests, { list: r.list, total: r.total, page });
  },
  tasks: async (page: number) => {
    const r = await orgApi.scheduleTask.list(props.orgId, { page, pageSize: PAGE_SIZE, active: "false" });
    Object.assign(tasks, { list: r.list, total: r.total, page });
  },
  attendance: async (_page?: number) => {
    // 归档打卡不限日期全量（后端：archived=true 且无日期范围 → 全部归档记录）
    const r = await attendanceApi.records(props.orgId, { archived: true });
    Object.assign(attendance, { list: r.records, total: r.records.length, page: 1 });
  },
} as const;

type Kind = keyof typeof loaders;

async function loadSection(kind: Kind, page?: number) {
  const target = { members, templates, works, timeSlots, groups, schedules, scheduleRequests, tasks, attendance }[kind];
  const p = page ?? target.page;
  try {
    await loaders[kind](p);
    if (kind === "attendance") attendanceDenied.value = false;
  } catch {
    /* 保持原数据；考勤无权限时置提示 */
    if (kind === "attendance") attendanceDenied.value = true;
  }
}

/** 恢复后重载所在节：当前页取空且不在第一页时回退一页 */
async function reloadAfterRestore(kind: Kind) {
  const target = { members, templates, works, timeSlots, groups, schedules, scheduleRequests, tasks, attendance }[kind];
  await loadSection(kind);
  if (!target.list.length && target.page > 1) {
    target.page -= 1;
    await loadSection(kind);
  }
}

async function loadAll() {
  loading.value = true;
  try {
    await Promise.all((Object.keys(loaders) as Kind[]).map((k) => loadSection(k, 1)));
  } finally {
    loading.value = false;
  }
}

async function restoreMember(m: OrgMember) {
  await orgApi.updateUser(m.id, { active: true });
  await reloadAfterRestore("members");
  ElMessage.success(`已恢复成员「${m.name}」`);
}
async function restoreTemplate(t: PointTemplate) {
  await orgApi.updateTemplate(t.id, { active: true });
  await reloadAfterRestore("templates");
  ElMessage.success(`已恢复积分模板「${t.name}」`);
}
async function restoreWork(w: WorkTemplate) {
  await orgApi.updateWork(w.id, { active: true });
  await reloadAfterRestore("works");
  ElMessage.success(`已恢复工作模板「${w.name}」`);
}
async function restoreTimeSlot(s: TimeSlot) {
  await orgApi.updateTimeSlot(s.id, { active: true });
  await reloadAfterRestore("timeSlots");
  ElMessage.success(`已恢复时段「${s.name}」`);
}
async function restoreGroup(g: GroupPreset) {
  await orgApi.updateGroup(g.id, { active: true });
  await reloadAfterRestore("groups");
  ElMessage.success(`已恢复组「${g.name}」`);
}
async function restoreSchedule(s: Schedule) {
  await orgApi.schedule.archive(s.id, true);
  await reloadAfterRestore("schedules");
  ElMessage.success(`已恢复日程「${s.title}」`);
}
async function restoreScheduleRequest(r: ScheduleChangeRequest) {
  await orgApi.scheduleRequest.archive(r.id, true);
  await reloadAfterRestore("scheduleRequests");
  ElMessage.success("已恢复申请");
}
async function restoreTask(t: ScheduledTask) {
  await orgApi.scheduleTask.archive(t.id, true);
  await reloadAfterRestore("tasks");
  ElMessage.success(`已恢复任务「${t.name}」`);
}

/** 恢复归档考勤记录（恢复原因必填，同步恢复其积分流水） */
async function restoreAttendance(r: AttendanceRecord) {
  let reason = "恢复";
  try {
    const { value } = await ElMessageBox.prompt("恢复后记录回显并同步恢复其关联积分流水，请输入恢复原因", `恢复 ${r.orgMember?.name ?? ""} ${r.date} 的考勤记录`, {
      confirmButtonText: "恢复",
      cancelButtonText: "取消",
      inputPattern: /\S+/,
      inputErrorMessage: "原因必填",
      inputValue: reason,
    });
    reason = (value || "恢复").trim().slice(0, 100);
  } catch {
    return;
  }
  let res;
  try {
    res = await attendanceApi.recordBatch({ orgId: props.orgId, recordIds: [r.id!], active: true, reason });
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "恢复失败");
    return;
  }
  if (res.failCount) {
    ElMessage.error(res.results[0]?.error || "恢复失败");
    return;
  }
  await reloadAfterRestore("attendance");
  ElMessage.success(`已恢复 ${r.orgMember?.name ?? ""} ${r.date} 的考勤记录`);
}

/** 批量恢复勾选的归档考勤记录 */
async function batchRestoreAttendance() {
  const rows = [...attendanceSelection.value];
  if (!rows.length) return;
  let reason = "批量恢复";
  try {
    const { value } = await ElMessageBox.prompt(`将恢复选中的 ${rows.length} 条考勤记录并同步恢复其积分流水，请输入恢复原因`, "批量恢复考勤记录", {
      confirmButtonText: "恢复",
      cancelButtonText: "取消",
      inputPattern: /\S+/,
      inputErrorMessage: "原因必填",
      inputValue: reason,
    });
    reason = (value || "批量恢复").trim().slice(0, 100);
  } catch {
    return;
  }
  let res;
  try {
    res = await attendanceApi.recordBatch({ orgId: props.orgId, recordIds: rows.map((r) => r.id!), active: true, reason });
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "批量恢复失败");
    return;
  }
  attendanceSelection.value = [];
  if (res.failCount) ElMessage.warning(`批量完成：成功 ${res.okCount} 条，失败 ${res.failCount} 条`);
  else ElMessage.success(`已恢复 ${res.okCount} 条考勤记录`);
  await reloadAfterRestore("attendance");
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

/** HH:MM（打卡时刻 → 简洁展示） */
function hm(v: string | null): string {
  if (!v) return "—";
  const d = new Date(v);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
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
        成员（{{ members.total }}）
        <el-button v-if="selection.length" size="small" type="success" plain @click="batchRestore">
          批量恢复（{{ selection.length }}）
        </el-button>
      </div>
      <el-table v-if="members.total" :data="members.list" size="small" stripe ref="memberTable" @selection-change="onSelectionChange">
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
      <el-pagination
        v-if="members.total > PAGE_SIZE"
        class="pager"
        small
        background
        layout="total, prev, pager, next"
        :total="members.total"
        :page-size="PAGE_SIZE"
        :current-page="members.page"
        @current-change="(p) => loadSection('members', p)"
      />
      <p v-else class="empty">无归档成员</p>
    </div>

    <!-- 归档积分模板 -->
    <div class="section">
      <div class="section-title">积分模板（{{ templates.total }}）</div>
      <el-table v-if="templates.total" :data="templates.list" size="small" stripe>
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
      <el-pagination
        v-if="templates.total > PAGE_SIZE"
        class="pager"
        small
        background
        layout="total, prev, pager, next"
        :total="templates.total"
        :page-size="PAGE_SIZE"
        :current-page="templates.page"
        @current-change="(p) => loadSection('templates', p)"
      />
      <p v-else class="empty">无归档积分模板</p>
    </div>

    <!-- 归档工作模板 -->
    <div class="section">
      <div class="section-title">工作模板（{{ works.total }}）</div>
      <el-table v-if="works.total" :data="works.list" size="small" stripe>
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
      <el-pagination
        v-if="works.total > PAGE_SIZE"
        class="pager"
        small
        background
        layout="total, prev, pager, next"
        :total="works.total"
        :page-size="PAGE_SIZE"
        :current-page="works.page"
        @current-change="(p) => loadSection('works', p)"
      />
      <p v-else class="empty">无归档工作模板</p>
    </div>

    <!-- 归档时段 -->
    <div class="section">
      <div class="section-title">时段（{{ timeSlots.total }}）</div>
      <el-table v-if="timeSlots.total" :data="timeSlots.list" size="small" stripe>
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
      <el-pagination
        v-if="timeSlots.total > PAGE_SIZE"
        class="pager"
        small
        background
        layout="total, prev, pager, next"
        :total="timeSlots.total"
        :page-size="PAGE_SIZE"
        :current-page="timeSlots.page"
        @current-change="(p) => loadSection('timeSlots', p)"
      />
      <p v-else class="empty">无归档时段</p>
    </div>

    <!-- 归档组 -->
    <div class="section">
      <div class="section-title">组（{{ groups.total }}）</div>
      <el-table v-if="groups.total" :data="groups.list" size="small" stripe>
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
      <el-pagination
        v-if="groups.total > PAGE_SIZE"
        class="pager"
        small
        background
        layout="total, prev, pager, next"
        :total="groups.total"
        :page-size="PAGE_SIZE"
        :current-page="groups.page"
        @current-change="(p) => loadSection('groups', p)"
      />
      <p v-else class="empty">无归档组</p>
    </div>

    <!-- 归档日程 -->
    <div class="section">
      <div class="section-title">日程（{{ schedules.total }}）</div>
      <el-table v-if="schedules.total" :data="schedules.list" size="small" stripe>
        <el-table-column prop="title" label="标题" min-width="150" show-overflow-tooltip />
        <el-table-column label="成员" min-width="100">
          <template #default="{ row }"><span class="muted">{{ row.orgMember?.name ?? "-" }}</span></template>
        </el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <el-tag size="small" effect="light" :type="row.status === 'done' ? 'success' : row.status === 'failed' ? 'danger' : 'warning'">
              {{ row.status === "done" ? "已完成" : row.status === "failed" ? "未完成" : "进行中" }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="归档原因" min-width="140">
          <template #default="{ row }"><span class="muted">{{ row.archiveReason || "-" }}</span></template>
        </el-table-column>
        <el-table-column label="操作" width="90">
          <template #default="{ row }">
            <el-button size="small" type="success" plain @click="restoreSchedule(row)">恢复</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-pagination
        v-if="schedules.total > PAGE_SIZE"
        class="pager"
        small
        background
        layout="total, prev, pager, next"
        :total="schedules.total"
        :page-size="PAGE_SIZE"
        :current-page="schedules.page"
        @current-change="(p) => loadSection('schedules', p)"
      />
      <p v-else class="empty">无归档日程</p>
    </div>

    <!-- 归档状态申请 -->
    <div class="section">
      <div class="section-title">日程状态申请（{{ scheduleRequests.total }}）</div>
      <el-table v-if="scheduleRequests.total" :data="scheduleRequests.list" size="small" stripe>
        <el-table-column label="日程" min-width="150" show-overflow-tooltip>
          <template #default="{ row }">{{ row.schedule?.title ?? "-" }}</template>
        </el-table-column>
        <el-table-column label="成员" min-width="100">
          <template #default="{ row }"><span class="muted">{{ row.schedule?.orgMember?.name ?? "-" }}</span></template>
        </el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{ row }">
            <el-tag size="small" effect="light" :type="row.status === 'open' ? 'warning' : 'info'">
              {{ row.status === "open" ? "受理中" : "已关闭" }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="归档原因" min-width="140">
          <template #default="{ row }"><span class="muted">{{ row.archiveReason || "-" }}</span></template>
        </el-table-column>
        <el-table-column label="操作" width="90">
          <template #default="{ row }">
            <el-button size="small" type="success" plain @click="restoreScheduleRequest(row)">恢复</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-pagination
        v-if="scheduleRequests.total > PAGE_SIZE"
        class="pager"
        small
        background
        layout="total, prev, pager, next"
        :total="scheduleRequests.total"
        :page-size="PAGE_SIZE"
        :current-page="scheduleRequests.page"
        @current-change="(p) => loadSection('scheduleRequests', p)"
      />
      <p v-else class="empty">无归档申请</p>
    </div>

    <!-- 归档定时任务 -->
    <div class="section">
      <div class="section-title">定时任务（{{ tasks.total }}）</div>
      <el-table v-if="tasks.total" :data="tasks.list" size="small" stripe>
        <el-table-column prop="name" label="名称" min-width="140" />
        <el-table-column label="动作" min-width="120">
          <template #default="{ row }"><span class="muted">{{ row.actionType === "schedule" ? "创建日程" : "发放积分" }}</span></template>
        </el-table-column>
        <el-table-column label="归档原因" min-width="140">
          <template #default="{ row }"><span class="muted">{{ row.archiveReason || "-" }}</span></template>
        </el-table-column>
        <el-table-column label="操作" width="90">
          <template #default="{ row }">
            <el-button size="small" type="success" plain @click="restoreTask(row)">恢复</el-button>
          </template>
        </el-table-column>
      </el-table>
      <el-pagination
        v-if="tasks.total > PAGE_SIZE"
        class="pager"
        small
        background
        layout="total, prev, pager, next"
        :total="tasks.total"
        :page-size="PAGE_SIZE"
        :current-page="tasks.page"
        @current-change="(p) => loadSection('tasks', p)"
      />
      <p v-else class="empty">无归档任务</p>
    </div>

    <!-- 归档考勤记录 -->
    <div class="section">
      <div class="section-title">
        考勤记录（{{ attendance.total }}）
        <el-button v-if="attendanceSelection.length" size="small" type="success" plain @click="batchRestoreAttendance">
          批量恢复（{{ attendanceSelection.length }}）
        </el-button>
      </div>
      <el-alert
        v-if="attendanceDenied"
        type="warning"
        :closable="false"
        show-icon
        title="无权查看归档考勤（需考勤管理/考勤审核/上班代打卡权限）"
      />
      <el-table
        v-else-if="attendance.total"
        :data="attendance.list"
        size="small"
        stripe
        @selection-change="(rows: AttendanceRecord[]) => (attendanceSelection = rows)"
      >
        <el-table-column type="selection" width="42" />
        <el-table-column prop="date" label="日期" width="110" />
        <el-table-column label="成员" min-width="110">
          <template #default="{ row }">{{ row.orgMember?.name ?? "-" }}</template>
        </el-table-column>
        <el-table-column label="时段" min-width="110">
          <template #default="{ row }"><span class="muted">{{ row.slotName || "固定班次" }}</span></template>
        </el-table-column>
        <el-table-column label="上班" width="80">
          <template #default="{ row }"><span class="muted">{{ hm(row.clockInAt) }}</span></template>
        </el-table-column>
        <el-table-column label="下班" width="80">
          <template #default="{ row }"><span class="muted">{{ hm(row.clockOutAt) }}</span></template>
        </el-table-column>
        <el-table-column label="状态" width="90">
          <template #default="{ row }">{{ ATT_STATUS_TEXT[row.status] ?? row.status }}</template>
        </el-table-column>
        <el-table-column label="审核" width="80">
          <template #default="{ row }"><span class="muted">{{ ATT_REVIEW_TEXT[row.reviewStatus ?? ""] ?? "-" }}</span></template>
        </el-table-column>
        <el-table-column label="归档原因" min-width="140">
          <template #default="{ row }"><span class="muted">{{ row.archiveReason || "-" }}</span></template>
        </el-table-column>
        <el-table-column label="操作" width="90">
          <template #default="{ row }">
            <el-button size="small" type="success" plain @click="restoreAttendance(row)">恢复</el-button>
          </template>
        </el-table-column>
      </el-table>
      <p v-else class="empty">无归档考勤记录</p>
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
.pager {
  margin-top: 10px;
  justify-content: flex-end;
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
