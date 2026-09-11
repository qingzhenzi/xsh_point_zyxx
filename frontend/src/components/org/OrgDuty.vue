<template>
  <div>
    <!-- 筛选 + 操作 -->
    <div class="toolbar">
      <DateRangeQuick v-model="filterRange" width="250px" @change="load(1)" />
      <el-select v-model="filterSlot" placeholder="全部时段" clearable style="width: 130px" @change="load(1)">
        <el-option v-for="s in slots" :key="s.id" :label="s.name" :value="s.id" />
      </el-select>
      <el-select v-model="filterMember" placeholder="全部成员" clearable filterable style="width: 130px" @change="load(1)">
        <el-option v-for="m in members" :key="m.id" :label="m.name" :value="m.id" />
      </el-select>
      <el-select v-model="filterStatus" style="width: 110px" @change="load(1)">
        <el-option label="待完成" value="pending" />
        <el-option label="已完成" value="done" />
        <el-option label="全部状态" value="" />
      </el-select>
      <div class="grow" />
      <el-button type="primary" :icon="Calendar" @click="openBatch">批量编排</el-button>
    </div>

    <!-- 列表 -->
    <el-table :data="list" v-loading="loading" size="small" stripe>
      <el-table-column label="日期" width="108">
        <template #default="{ row }">
          <span :class="isToday(row.date) ? 'today' : ''">{{ row.date.slice(5) }}</span>
          <el-tag v-if="isToday(row.date)" size="small" type="primary" effect="light" style="margin-left: 4px">今天</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="时段" width="130">
        <template #default="{ row }">
          <span v-if="row.timeSlot">{{ row.timeSlot.name }}<span v-if="row.timeSlot.startTime" class="muted">（{{ row.timeSlot.startTime }}~{{ row.timeSlot.endTime }}）</span></span>
          <span v-else class="muted">未指定</span>
        </template>
      </el-table-column>
      <el-table-column label="值日人 / 实际执行" min-width="170">
        <template #default="{ row }">
          <span>{{ row.orgUser?.name ?? "?" }}</span>
          <template v-if="row.actualUserId !== row.orgUserId">
            <el-icon class="swap-arrow"><Right /></el-icon>
            <span class="swap-tag link" @click.stop="viewChanges(row)">{{ row.actualUser?.name ?? "?" }}</span>
            <el-tag size="small" type="warning" effect="light">临时顶班</el-tag>
          </template>
        </template>
      </el-table-column>
      <el-table-column label="积分模板" width="130">
        <template #default="{ row }">
          <template v-if="row.pointTemplate">
            <span class="delta" :class="row.pointTemplate.point >= 0 ? 'plus' : 'minus'">{{ fmtPoint(row.pointTemplate.point) }}</span>
            {{ row.pointTemplate.name }}
          </template>
          <span v-else class="muted">不加分</span>
        </template>
      </el-table-column>
      <el-table-column label="工作模板" width="110">
        <template #default="{ row }">
          <span v-if="row.workTemplate">{{ row.workTemplate.name }}</span>
          <span v-else class="muted">-</span>
        </template>
      </el-table-column>
      <el-table-column label="备注" min-width="110">
        <template #default="{ row }"><span :class="row.note ? '' : 'muted'">{{ row.note || "-" }}</span></template>
      </el-table-column>
      <el-table-column label="状态" width="92">
        <template #default="{ row }">
          <el-tag v-if="row.status === 'done'" type="success" effect="light" size="small">已完成</el-tag>
          <el-tag v-else type="warning" effect="light" size="small">待完成</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="150" fixed="right">
        <template #default="{ row }">
          <template v-if="row.status === 'pending'">
            <el-button link type="success" size="small" @click="openComplete(row)">完成</el-button>
            <el-button link type="warning" size="small" @click="openSwap(row)">换人</el-button>
            <el-button link type="primary" size="small" @click="openEdit(row)">编辑</el-button>
            <el-popconfirm title="删除该值日安排？" @confirm="removePlan(row)">
              <template #reference><el-button link type="danger" size="small">删除</el-button></template>
            </el-popconfirm>
          </template>
          <span v-else class="muted">{{ row.doneAt ? fmtTime(row.doneAt) + " 完成" : "已完成" }}</span>
        </template>
      </el-table-column>
    </el-table>
    <el-pagination
      v-if="total > pageSize"
      class="pager"
      background
      layout="total, prev, pager, next"
      :total="total"
      :page-size="pageSize"
      :current-page="page"
      @current-change="(p: number) => load(p)"
    />

    <!-- 批量编排 -->
    <el-dialog v-model="batchVisible" title="批量编排值日" width="520px">
      <el-form label-width="86px">
        <el-form-item label="日期范围" required>
          <el-date-picker
            v-model="batchDates"
            type="daterange"
            range-separator="至"
            start-placeholder="开始"
            end-placeholder="结束"
            value-format="YYYY-MM-DD"
            style="width: 100%"
          />
        </el-form-item>
        <el-form-item label="值日成员" required>
          <el-select v-model="batchMembers" multiple filterable placeholder="选择成员（可多选）" style="width: 100%">
            <el-option v-for="m in members" :key="m.id" :label="m.name" :value="m.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="时段">
          <el-select v-model="batchForm.timeSlotId" placeholder="全天 / 不指定时段" clearable style="width: 100%">
            <el-option v-for="s in slots" :key="s.id" :label="slotLabel(s)" :value="s.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="积分模板">
          <el-select v-model="batchForm.pointTemplateId" placeholder="完成后不产生积分" clearable style="width: 100%">
            <el-option v-for="t in templates" :key="t.id" :label="`${t.name}（${fmtPoint(t.point)}）`" :value="t.id" />
          </el-select>
          <div class="form-hint">值日完成后按此模板给执行人加分</div>
        </el-form-item>
        <el-form-item label="工作模板">
          <el-select v-model="batchForm.workTemplateId" placeholder="不记录工作模板" clearable style="width: 100%">
            <el-option v-for="w in works" :key="w.id" :label="w.name" :value="w.id" />
          </el-select>
          <div class="form-hint">完成后在流水中记录该项工作</div>
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="batchForm.note" placeholder="选填，如：9月轮值" maxlength="200" />
        </el-form-item>
      </el-form>
      <el-alert v-if="batchPreview" :title="batchPreview" type="info" :closable="false" />
      <template #footer>
        <el-button @click="batchVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitBatch">创建（{{ batchCount }} 条）</el-button>
      </template>
    </el-dialog>

    <!-- 完成 -->
    <el-dialog v-model="completeVisible" title="完成值日" width="460px">
      <el-descriptions :column="1" border size="small">
        <el-descriptions-item label="日期时段">{{ completeRow?.date }} {{ completeRow?.timeSlot?.name ?? "" }}</el-descriptions-item>
        <el-descriptions-item label="执行人">{{ completeRow?.actualUser?.name }}<el-tag v-if="completeRow && completeRow.actualUserId !== completeRow.orgUserId" size="small" type="warning" effect="light" style="margin-left: 6px">顶班（原 {{ completeRow?.orgUser?.name }}）</el-tag></el-descriptions-item>
        <el-descriptions-item label="积分">{{ completePointLabel }}</el-descriptions-item>
        <el-descriptions-item label="工作记录">{{ completeRow?.workTemplate?.name ?? "无" }}</el-descriptions-item>
      </el-descriptions>
      <el-form label-width="86px" style="margin-top: 12px">
        <el-form-item label="调整分值">
          <el-input-number v-model="completePoint" :step="1" :precision="0" style="width: 140px" />
          <span class="form-hint" style="margin-left: 8px">0 = 不产生积分，仅标记完成</span>
        </el-form-item>
        <el-form-item label="备注覆盖">
          <el-input v-model="completeNote" placeholder="留空使用默认备注" maxlength="200" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="completeVisible = false">取消</el-button>
        <el-button type="success" :loading="saving" @click="submitComplete">确认完成</el-button>
      </template>
    </el-dialog>

    <!-- 换人（临时替换） -->
    <el-dialog v-model="swapVisible" title="临时替换执行人" width="460px">
      <el-alert type="warning" :closable="false" style="margin-bottom: 12px" title="原值日人安排保持不变，仅本次由顶班人执行；可随时换回，全程留痕" />
      <el-form label-width="86px">
        <el-form-item label="当前执行">
          <span>{{ swapRow?.actualUser?.name }}（原值日人：{{ swapRow?.orgUser?.name }}）</span>
        </el-form-item>
        <el-form-item label="替换为" required>
          <el-select v-model="swapTo" filterable placeholder="选择顶班成员" style="width: 100%">
            <el-option v-for="m in members.filter((x) => x.id !== swapRow?.actualUserId)" :key="m.id" :label="m.name" :value="m.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="原因">
          <el-input v-model="swapReason" placeholder="选填，如：甲请假" maxlength="200" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="swapVisible = false">取消</el-button>
        <el-button type="warning" :loading="saving" @click="submitSwap">确认替换</el-button>
      </template>
    </el-dialog>

    <!-- 编辑 -->
    <el-dialog v-model="editVisible" title="编辑值日安排" width="460px">
      <el-form label-width="86px">
        <el-form-item label="日期">
          <el-date-picker v-model="editForm.date" type="date" value-format="YYYY-MM-DD" style="width: 100%" />
        </el-form-item>
        <el-form-item label="时段">
          <el-select v-model="editForm.timeSlotId" placeholder="全天 / 不指定时段" clearable style="width: 100%">
            <el-option v-for="s in slots" :key="s.id" :label="slotLabel(s)" :value="s.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="积分模板">
          <el-select v-model="editForm.pointTemplateId" placeholder="完成后不产生积分" clearable style="width: 100%">
            <el-option v-for="t in templates" :key="t.id" :label="`${t.name}（${fmtPoint(t.point)}）`" :value="t.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="工作模板">
          <el-select v-model="editForm.workTemplateId" placeholder="不记录工作模板" clearable style="width: 100%">
            <el-option v-for="w in works" :key="w.id" :label="w.name" :value="w.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="editForm.note" maxlength="200" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitEdit">保存</el-button>
      </template>
    </el-dialog>

    <!-- 替换记录 -->
    <el-dialog v-model="changesVisible" :title="`替换记录 · ${changesRow?.date ?? ''} ${changesRow?.timeSlot?.name ?? ''}`" width="560px">
      <el-timeline v-if="changesRow?.changes?.length" style="padding-left: 4px">
        <el-timeline-item v-for="c in changesRow.changes" :key="c.id" :timestamp="fmtTime(c.createdAt)" type="warning">
          <b>{{ c.fromUser?.name }}</b> → <b>{{ c.toUser?.name }}</b>
          <span v-if="c.reason" class="muted">（{{ c.reason }}）</span>
          <div class="muted" style="font-size: 12px">原值日人 {{ changesRow?.orgUser?.name }} 安排不变，本次为临时顶班</div>
        </el-timeline-item>
      </el-timeline>
      <el-empty v-else description="没有替换记录" :image-size="60" />
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { ElMessage } from "element-plus";
import { Calendar, Right } from "@element-plus/icons-vue";
import { orgApi, type DutyPlan, type OrgUser, type PointTemplate, type TimeSlot, type WorkTemplate } from "@/api";
import DateRangeQuick from "@/components/DateRangeQuick.vue";

const props = defineProps<{ orgId: string }>();

/* ---------- 基础数据 ---------- */
const members = ref<OrgUser[]>([]);
const slots = ref<TimeSlot[]>([]);
const templates = ref<PointTemplate[]>([]);
const works = ref<WorkTemplate[]>([]);

async function loadMeta() {
  const [ms, ss, ts, ws] = await Promise.all([
    orgApi.listUsers(props.orgId, { page: 1, pageSize: 500, active: true }),
    orgApi.listTimeSlots(props.orgId, { pageSize: 200 }),
    orgApi.listTemplates(props.orgId, { pageSize: 200 }),
    orgApi.listWorks(props.orgId, { pageSize: 200 }),
  ]);
  members.value = ms.list;
  slots.value = ss.list;
  templates.value = ts.list;
  works.value = ws.list;
}

/* ---------- 列表 ---------- */
const loading = ref(false);
const list = ref<DutyPlan[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 50;
const filterRange = ref<[string, string] | null>(null);
const filterSlot = ref("");
const filterMember = ref("");
const filterStatus = ref("pending");

async function load(p = 1) {
  loading.value = true;
  page.value = p;
  try {
    const [startDate, endDate] = filterRange.value ?? [];
    const data = await orgApi.duty.list(props.orgId, {
      startDate: startDate || undefined,
      endDate: endDate || undefined,
      timeSlotId: filterSlot.value || undefined,
      orgUserId: filterMember.value || undefined,
      status: (filterStatus.value || undefined) as "pending" | "done" | undefined,
      page: p,
      pageSize,
    });
    list.value = data.list;
    total.value = data.total;
  } finally {
    loading.value = false;
  }
}

const saving = ref(false);
const todayStr = new Date().toLocaleDateString("sv-SE");
const isToday = (d: string) => d === todayStr;
const fmtPoint = (n: number) => (n > 0 ? `+${n}` : `${n}`);
const slotLabel = (s: TimeSlot) => (s.startTime && s.endTime ? `${s.name}（${s.startTime}~${s.endTime}）` : s.name);
const fmtTime = (s: string) => new Date(s).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });

/* ---------- 批量编排 ---------- */
const batchVisible = ref(false);
const batchDates = ref<[string, string] | null>(null);
const batchMembers = ref<string[]>([]);
const batchForm = ref({ timeSlotId: "", pointTemplateId: "", workTemplateId: "", note: "" });

const batchDays = computed(() => {
  if (!batchDates.value) return [] as string[];
  const [s, e] = batchDates.value;
  const out: string[] = [];
  const cur = new Date(`${s}T00:00:00`);
  const end = new Date(`${e}T00:00:00`);
  while (cur <= end && out.length < 62) {
    out.push(cur.toLocaleDateString("sv-SE"));
    cur.setDate(cur.getDate() + 1);
  }
  return out;
});
const batchCount = computed(() => batchDays.value.length * batchMembers.value.length);
const batchPreview = computed(() => {
  if (!batchDays.value.length || !batchMembers.value.length) return "";
  return `将为 ${batchDays.value[0]} ~ ${batchDays.value[batchDays.value.length - 1]} 共 ${batchDays.value.length} 天 × ${batchMembers.value.length} 名成员创建值日安排（当天同时段已有安排的自动跳过）`;
});

function openBatch() {
  batchDates.value = [todayStr, todayStr];
  batchMembers.value = [];
  batchForm.value = { timeSlotId: "", pointTemplateId: "", workTemplateId: "", note: "" };
  batchVisible.value = true;
}
async function submitBatch() {
  if (!batchDates.value || !batchMembers.value.length) return ElMessage.warning("请选择日期范围和成员");
  saving.value = true;
  try {
    const res = await orgApi.duty.batch({
      orgId: props.orgId,
      dates: batchDays.value,
      orgUserIds: batchMembers.value,
      timeSlotId: batchForm.value.timeSlotId || null,
      pointTemplateId: batchForm.value.pointTemplateId || null,
      workTemplateId: batchForm.value.workTemplateId || null,
      note: batchForm.value.note || null,
    });
    batchVisible.value = false;
    ElMessage.success(`已创建 ${res.created} 条${res.skipped ? `，跳过重复 ${res.skipped} 条` : ""}`);
    filterStatus.value = "pending";
    load(1);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "创建失败");
  } finally {
    saving.value = false;
  }
}

/* ---------- 完成 ---------- */
const completeVisible = ref(false);
const completeRow = ref<DutyPlan | null>(null);
const completePoint = ref(0);
const completeNote = ref("");
const completePointLabel = computed(() => {
  const row = completeRow.value;
  if (!row) return "-";
  const tpl = row.pointTemplate;
  return tpl ? `${tpl.name}（${fmtPoint(tpl.point)}）` : "未绑定模板（默认 0 分）";
});
function openComplete(row: DutyPlan) {
  completeRow.value = row;
  completePoint.value = row.pointTemplate?.point ?? 0;
  completeNote.value = "";
  completeVisible.value = true;
}
async function submitComplete() {
  if (!completeRow.value) return;
  saving.value = true;
  try {
    const res = await orgApi.duty.complete(completeRow.value.id, {
      point: completePoint.value,
      ...(completeNote.value ? { note: completeNote.value } : {}),
    });
    completeVisible.value = false;
    ElMessage.success(res.hasLog ? `已完成，${completeRow.value.actualUser?.name} ${fmtPoint(res.point)} 分已入账` : "已完成（未产生积分）");
    load(page.value);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  } finally {
    saving.value = false;
  }
}

/* ---------- 临时替换 ---------- */
const swapVisible = ref(false);
const swapRow = ref<DutyPlan | null>(null);
const swapTo = ref("");
const swapReason = ref("");
function openSwap(row: DutyPlan) {
  swapRow.value = row;
  swapTo.value = "";
  swapReason.value = "";
  swapVisible.value = true;
}
async function submitSwap() {
  if (!swapRow.value || !swapTo.value) return ElMessage.warning("请选择顶班成员");
  saving.value = true;
  try {
    const updated = await orgApi.duty.swap(swapRow.value.id, { toUserId: swapTo.value, reason: swapReason.value || undefined });
    swapVisible.value = false;
    ElMessage.success(`已替换：${updated.actualUser?.name} 顶班`);
    load(page.value);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "替换失败");
  } finally {
    saving.value = false;
  }
}

/* ---------- 编辑 / 删除 ---------- */
const editVisible = ref(false);
const editRow = ref<DutyPlan | null>(null);
const editForm = ref({ date: "", timeSlotId: "", pointTemplateId: "", workTemplateId: "", note: "" });
function openEdit(row: DutyPlan) {
  editRow.value = row;
  editForm.value = {
    date: row.date,
    timeSlotId: row.timeSlotId ?? "",
    pointTemplateId: row.pointTemplateId ?? "",
    workTemplateId: row.workTemplateId ?? "",
    note: row.note ?? "",
  };
  editVisible.value = true;
}
async function submitEdit() {
  if (!editRow.value) return;
  saving.value = true;
  try {
    await orgApi.duty.update(editRow.value.id, {
      date: editForm.value.date,
      timeSlotId: editForm.value.timeSlotId || null,
      pointTemplateId: editForm.value.pointTemplateId || null,
      workTemplateId: editForm.value.workTemplateId || null,
      note: editForm.value.note || null,
    });
    editVisible.value = false;
    ElMessage.success("已保存");
    load(page.value);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "保存失败");
  } finally {
    saving.value = false;
  }
}
async function removePlan(row: DutyPlan) {
  try {
    await orgApi.duty.remove(row.id);
    ElMessage.success("已删除");
    load(page.value);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "删除失败");
  }
}

/* ---------- 替换记录 ---------- */
const changesVisible = ref(false);
const changesRow = ref<DutyPlanDetail | null>(null);
async function viewChanges(row: DutyPlan) {
  changesRow.value = await orgApi.duty.detail(row.id);
  changesVisible.value = true;
}

onMounted(async () => {
  await loadMeta();
  load(1);
});

/* 供父组件在 tab 切换时刷新（重拉成员/模板/时段与列表） */
defineExpose({
  reload: async () => {
    await loadMeta();
    load(1);
  },
});
</script>

<style scoped>
.toolbar {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.grow {
  flex: 1;
}
.today {
  font-weight: 700;
  color: #409eff;
}
.muted {
  color: #909399;
}
.swap-arrow {
  margin: 0 4px;
  color: #e6a23c;
  vertical-align: -2px;
}
.swap-tag {
  color: #e6a23c;
  font-weight: 600;
  margin-right: 4px;
}
.swap-tag.link {
  cursor: pointer;
  text-decoration: underline dotted;
}
.delta {
  font-weight: 600;
  margin-right: 2px;
}
.delta.plus {
  color: #67c23a;
}
.delta.minus {
  color: #f56c6c;
}
.form-hint {
  font-size: 12px;
  color: #909399;
  line-height: 1.4;
  margin-top: 2px;
}
.pager {
  margin-top: 12px;
  justify-content: flex-end;
}
</style>
