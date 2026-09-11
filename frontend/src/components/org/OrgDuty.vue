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
        <el-option label="已过期" value="expired" />
        <el-option label="已完成" value="done" />
        <el-option label="已移除" value="skipped" />
        <el-option label="全部状态" value="" />
      </el-select>
      <div class="grow" />
      <el-button :icon="Calendar" @click="openSingle">单条编排</el-button>
      <el-button type="primary" :icon="Calendar" @click="openBatch">批量编排</el-button>
    </div>

    <!-- 每周默认编排 -->
    <div class="rule-box">
      <div class="rule-head">
        <span class="rule-title">每周默认编排
          <el-tag size="small" effect="plain">{{ rules.length }} 条规则</el-tag>
        </span>
        <span class="muted rule-hint">按星期循环自动生成未来两周安排，过期未完成自动记录到人；特定日期请用批量编排</span>
        <el-button size="small" type="primary" plain :icon="Calendar" @click="ruleOpen()">新增规则</el-button>
      </div>
      <div v-if="rules.length" class="rule-grid">
        <div v-for="wd in [0, 1, 2, 3, 4, 5, 6]" :key="wd" class="rule-day">
          <div class="rule-day-head">周{{ WEEKDAY_NAMES[wd] }}</div>
          <div v-for="r in rulesOfDay(wd)" :key="r.id" class="rule-item">
            <div class="rule-item-name">
              <template v-if="r.group">{{ r.group.name }}<el-tag size="small" effect="plain" style="margin-left: 3px">组</el-tag></template>
              <template v-else>{{ r.orgUser?.name ?? "?" }}</template>
              <el-icon class="link" @click="ruleOpen(r)"><EditPen /></el-icon>
            </div>
            <div class="muted rule-item-sub">
              {{ r.timeSlot?.name ?? "全天" }}<template v-if="r.pointTemplate"> · {{ fmtPoint(r.pointTemplate.point) }}</template>
            </div>
          </div>
          <div v-if="!rulesOfDay(wd).length" class="muted rule-empty">—</div>
        </div>
      </div>
    </div>

    <!-- 列表 -->
    <el-table :data="list" v-loading="loading" size="small" stripe>
      <el-table-column label="日期" width="108">
        <template #default="{ row }">
          <span :class="isToday(row.date) ? 'today' : ''">{{ row.date.slice(5) }}</span>
          <el-tag v-if="isToday(row.date)" size="small" type="primary" effect="light" style="margin-left: 4px">今天</el-tag>
          <el-tag v-if="row.ruleId" size="small" effect="plain" style="margin-left: 4px">每周</el-tag>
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
          <el-tag v-else-if="row.status === 'expired'" type="danger" effect="light" size="small">已过期</el-tag>
          <el-tag v-else-if="row.status === 'skipped'" type="info" effect="light" size="small">已移除</el-tag>
          <el-tag v-else type="warning" effect="light" size="small">待完成</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="150" fixed="right">
        <template #default="{ row }">
          <template v-if="row.status === 'pending' || row.status === 'expired'">
            <el-button link type="success" size="small" @click="openComplete(row)">{{ row.status === 'expired' ? '补完成' : '完成' }}</el-button>
            <el-button v-if="row.status === 'pending'" link type="warning" size="small" @click="openSwap(row)">换人</el-button>
            <el-button v-if="row.status === 'pending'" link type="primary" size="small" @click="openEdit(row)">编辑</el-button>
            <el-popconfirm :title="row.ruleId ? '这是每周编排生成的，移除后不再自动生成该条，确定？' : '删除该值日安排？'" @confirm="removePlan(row)">
              <template #reference><el-button link type="danger" size="small">移除</el-button></template>
            </el-popconfirm>
          </template>
          <span v-else class="muted">{{ row.doneAt ? fmtTime(row.doneAt) + " 完成" : "-" }}</span>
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

    <!-- 单条编排（特定日期） -->
    <el-dialog v-model="singleVisible" title="单条编排值日" width="460px">
      <el-form label-width="86px">
        <el-form-item label="日期" required>
          <el-date-picker v-model="singleForm.date" type="date" value-format="YYYY-MM-DD" style="width: 100%" />
        </el-form-item>
        <el-form-item label="按组快选">
          <div class="group-chips">
            <el-tag
              v-for="g in groups"
              :key="g.id"
              :class="['group-chip', { on: groupChosen(g.id, singleMembers) }]"
              :effect="groupChosen(g.id, singleMembers) ? 'dark' : 'plain'"
              @click="toggleGroup(g.id, singleMembers)"
            >{{ g.name }}（{{ (groupMemberMap.get(g.id) ?? []).length }}）</el-tag>
            <span v-if="!groups.length" class="muted" style="font-size: 12px">暂无组预设</span>
          </div>
        </el-form-item>
        <el-form-item label="值日成员" required>
          <el-select v-model="singleMembers" multiple filterable placeholder="选择成员（可多选）" style="width: 100%">
            <el-option v-for="m in members" :key="m.id" :label="m.name" :value="m.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="时段">
          <el-select v-model="singleSlots" multiple placeholder="不选 = 全天 / 不指定时段" clearable style="width: 100%">
            <el-option v-for="s in slots" :key="s.id" :label="slotLabel(s)" :value="s.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="积分模板">
          <el-select v-model="singleForm.pointTemplateId" placeholder="完成后不产生积分" clearable style="width: 100%">
            <el-option v-for="t in templates" :key="t.id" :label="`${t.name}（${fmtPoint(t.point)}）`" :value="t.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="工作模板">
          <el-select v-model="singleForm.workTemplateId" placeholder="不记录工作模板" clearable style="width: 100%">
            <el-option v-for="w in works" :key="w.id" :label="w.name" :value="w.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="singleForm.note" placeholder="选填" maxlength="200" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="singleVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitSingle">创建（{{ Math.max(1, singleMembers.length * Math.max(1, singleSlots.length)) }} 条）</el-button>
      </template>
    </el-dialog>

    <!-- 每周编排规则 -->
    <el-dialog v-model="ruleVisible" :title="ruleEditing ? '编辑每周编排' : '新增每周编排'" width="460px">
      <el-form label-width="86px">
        <el-form-item label="星期" required>
          <el-select v-model="ruleForm.weekday" :disabled="!!ruleEditing" style="width: 100%">
            <el-option v-for="(n, wd) in WEEKDAY_NAMES" :key="wd" :label="`周${n}`" :value="Number(wd)" />
          </el-select>
        </el-form-item>
        <el-form-item label="编排对象" required>
          <el-radio-group v-model="ruleForm.type">
            <el-radio-button value="user">指定成员</el-radio-button>
            <el-radio-button value="group">按组（成员变动自动跟随）</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="ruleForm.type === 'user'" label="值日成员" required>
          <el-select v-model="ruleForm.orgUserId" filterable placeholder="选择成员" style="width: 100%">
            <el-option v-for="m in members" :key="m.id" :label="m.name" :value="m.id" />
          </el-select>
        </el-form-item>
        <el-form-item v-else label="选择组" required>
          <el-select v-model="ruleForm.groupId" filterable placeholder="选择组（组内在册成员每人一条）" style="width: 100%">
            <el-option v-for="g in groups" :key="g.id" :label="`${g.name}（${(groupMemberMap.get(g.id) ?? []).length} 人）`" :value="g.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="时段">
          <el-select v-model="ruleForm.timeSlotId" placeholder="全天 / 不指定时段" clearable style="width: 100%">
            <el-option v-for="s in slots" :key="s.id" :label="slotLabel(s)" :value="s.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="积分模板">
          <el-select v-model="ruleForm.pointTemplateId" placeholder="完成后不产生积分" clearable style="width: 100%">
            <el-option v-for="t in templates" :key="t.id" :label="`${t.name}（${fmtPoint(t.point)}）`" :value="t.id" />
          </el-select>
          <div class="form-hint">每周自动生成，完成后按此模板给执行人加分</div>
        </el-form-item>
        <el-form-item label="工作模板">
          <el-select v-model="ruleForm.workTemplateId" placeholder="不记录工作模板" clearable style="width: 100%">
            <el-option v-for="w in works" :key="w.id" :label="w.name" :value="w.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="ruleForm.note" placeholder="选填" maxlength="200" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button v-if="ruleEditing" type="danger" plain @click="removeRule">删除规则</el-button>
        <div class="grow" />
        <el-button @click="ruleVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitRule">保存</el-button>
      </template>
    </el-dialog>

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
        <el-form-item label="按组快选">
          <div class="group-chips">
            <el-tag
              v-for="g in groups"
              :key="g.id"
              :class="['group-chip', { on: groupChosen(g.id, batchMembers) }]"
              :effect="groupChosen(g.id, batchMembers) ? 'dark' : 'plain'"
              @click="toggleGroup(g.id, batchMembers)"
            >{{ g.name }}（{{ (groupMemberMap.get(g.id) ?? []).length }}）</el-tag>
            <span v-if="!groups.length" class="muted" style="font-size: 12px">暂无组预设</span>
          </div>
        </el-form-item>
        <el-form-item label="值日成员" required>
          <el-select v-model="batchMembers" multiple filterable placeholder="选择成员（可多选，可点上方组快选）" style="width: 100%">
            <el-option v-for="m in members" :key="m.id" :label="m.name" :value="m.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="时段">
          <el-select v-model="batchSlots" multiple placeholder="不选 = 全天 / 不指定时段" clearable style="width: 100%">
            <el-option v-for="s in slots" :key="s.id" :label="slotLabel(s)" :value="s.id" />
          </el-select>
          <div class="form-hint">可多选：每人每天每个时段各一条安排</div>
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
      <el-alert v-if="completeIsExpired" title="该值日已过期，将补完成入账；过期记录已完成结清" type="warning" :closable="false" style="margin-bottom: 10px" />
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
import { ElMessage, ElMessageBox } from "element-plus";
import { Calendar, EditPen, Right } from "@element-plus/icons-vue";
import { orgApi, type DutyPlan, type DutyRule, type GroupPreset, type OrgUser, type PointTemplate, type TimeSlot, type WorkTemplate } from "@/api";
import DateRangeQuick from "@/components/DateRangeQuick.vue";

const props = defineProps<{ orgId: string }>();

/* ---------- 基础数据 ---------- */
const members = ref<OrgUser[]>([]);
const slots = ref<TimeSlot[]>([]);
const templates = ref<PointTemplate[]>([]);
const works = ref<WorkTemplate[]>([]);
const groups = ref<GroupPreset[]>([]);
const groupMemberMap = ref<Map<string, string[]>>(new Map());

async function loadMeta() {
  const [ms, ss, ts, ws, gs] = await Promise.all([
    orgApi.listUsers(props.orgId, { page: 1, pageSize: 500, active: true }),
    orgApi.listTimeSlots(props.orgId, { pageSize: 200 }),
    orgApi.listTemplates(props.orgId, { pageSize: 200 }),
    orgApi.listWorks(props.orgId, { pageSize: 200 }),
    orgApi.listGroups(props.orgId, { pageSize: 200 }),
  ]);
  members.value = ms.list;
  slots.value = ss.list;
  templates.value = ts.list;
  works.value = ws.list;
  groups.value = gs.list;
  groupMemberMap.value = new Map(gs.list.map((g) => [g.id, (g.groupMembers ?? []).map((m) => m.orgUserId)]));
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

/* ---------- 每周默认编排（规则） ---------- */
const WEEKDAY_NAMES = ["日", "一", "二", "三", "四", "五", "六"] as const;
const rules = ref<DutyRule[]>([]);
async function loadRules() {
  rules.value = await orgApi.duty.ruleList(props.orgId);
}
const rulesOfDay = (wd: number) => rules.value.filter((r) => r.weekday === wd);

const ruleVisible = ref(false);
const ruleEditing = ref<DutyRule | null>(null);
const ruleForm = ref({ type: "user" as "user" | "group", weekday: 1, orgUserId: "", groupId: "", timeSlotId: "", pointTemplateId: "", workTemplateId: "", note: "" });

function ruleOpen(rule?: DutyRule) {
  ruleEditing.value = rule ?? null;
  ruleForm.value = rule
    ? {
        type: rule.groupId ? "group" : "user",
        weekday: rule.weekday,
        orgUserId: rule.orgUserId ?? "",
        groupId: rule.groupId ?? "",
        timeSlotId: rule.timeSlotId ?? "",
        pointTemplateId: rule.pointTemplateId ?? "",
        workTemplateId: rule.workTemplateId ?? "",
        note: rule.note ?? "",
      }
    : { type: "user", weekday: new Date().getDay(), orgUserId: "", groupId: "", timeSlotId: "", pointTemplateId: "", workTemplateId: "", note: "" };
  ruleVisible.value = true;
}

async function submitRule() {
  const f = ruleForm.value;
  if (f.type === "user" && !f.orgUserId) return ElMessage.warning("请选择值日成员");
  if (f.type === "group" && !f.groupId) return ElMessage.warning("请选择组");
  saving.value = true;
  try {
    const payload = {
      weekday: f.weekday,
      orgUserId: f.type === "user" ? f.orgUserId || null : null,
      groupId: f.type === "group" ? f.groupId || null : null,
      timeSlotId: f.timeSlotId || null,
      pointTemplateId: f.pointTemplateId || null,
      workTemplateId: f.workTemplateId || null,
      note: f.note || null,
    };
    if (ruleEditing.value) await orgApi.duty.ruleUpdate(ruleEditing.value.id, payload);
    else await orgApi.duty.ruleCreate({ orgId: props.orgId, ...payload });
    ElMessage.success(ruleEditing.value ? "规则已更新（已生成实例不变，此后按新规则生成）" : "规则已新增，未来两周已自动生成");
    ruleVisible.value = false;
    await Promise.all([loadRules(), load(1)]);
  } finally {
    saving.value = false;
  }
}

async function removeRule() {
  const r = ruleEditing.value;
  if (!r) return;
  try {
    await ElMessageBox.confirm(`删除后不再自动生成「周${WEEKDAY_NAMES[r.weekday]} ${r.orgUser?.name ?? ""}」的编排，已生成的实例保留。`, "删除每周编排", { type: "warning" });
  } catch {
    return;
  }
  await orgApi.duty.ruleRemove(r.id);
  ElMessage.success("规则已删除");
  ruleVisible.value = false;
  await Promise.all([loadRules(), load(1)]);
}

/* ---------- 单条编排（特定日期） ---------- */
const singleVisible = ref(false);
const singleForm = ref({ date: todayStr, pointTemplateId: "", workTemplateId: "", note: "" });
const singleMembers = ref<string[]>([]);
const singleSlots = ref<string[]>([]);
function openSingle() {
  singleForm.value = { date: todayStr, pointTemplateId: "", workTemplateId: "", note: "" };
  singleMembers.value = [];
  singleSlots.value = [];
  singleVisible.value = true;
}
async function submitSingle() {
  const f = singleForm.value;
  if (!f.date || !singleMembers.value.length) return ElMessage.warning("请选择日期和值日成员");
  saving.value = true;
  try {
    await orgApi.duty.batch({
      orgId: props.orgId,
      dates: [f.date],
      orgUserIds: singleMembers.value,
      timeSlotIds: singleSlots.value.length ? singleSlots.value : undefined,
      pointTemplateId: f.pointTemplateId || null,
      workTemplateId: f.workTemplateId || null,
      note: f.note || null,
    });
    ElMessage.success("已创建值日安排");
    singleVisible.value = false;
    load(1);
  } finally {
    saving.value = false;
  }
}

/* ---------- 批量编排 ---------- */
const batchVisible = ref(false);
const batchDates = ref<[string, string] | null>(null);
const batchMembers = ref<string[]>([]);
const batchSlots = ref<string[]>([]);
const batchForm = ref({ pointTemplateId: "", workTemplateId: "", note: "" });

/** 组快选：点击把组内在册成员加入/移出选择列表 */
type MemberList = typeof batchMembers;
function toggleGroup(gid: string, list: MemberList) {
  const ids = groupMemberMap.value.get(gid) ?? [];
  const allIn = ids.length > 0 && ids.every((id) => list.value.includes(id));
  list.value = allIn ? list.value.filter((id) => !ids.includes(id)) : [...new Set([...list.value, ...ids])];
}
const groupChosen = (gid: string, list: MemberList) => {
  const ids = groupMemberMap.value.get(gid) ?? [];
  return ids.length > 0 && ids.every((id) => list.value.includes(id));
};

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
const batchCount = computed(() => batchDays.value.length * Math.max(1, batchMembers.value.length) * Math.max(1, batchSlots.value.length));
const batchPreview = computed(() => {
  if (!batchDays.value.length || !batchMembers.value.length) return "";
  return `将为 ${batchDays.value[0]} ~ ${batchDays.value[batchDays.value.length - 1]} 共 ${batchDays.value.length} 天 × ${batchMembers.value.length} 名成员${batchSlots.value.length ? ` × ${batchSlots.value.length} 个时段` : "（全天）"}创建值日安排（当天同时段已有安排的自动跳过）`;
});

function openBatch() {
  batchDates.value = [todayStr, todayStr];
  batchMembers.value = [];
  batchSlots.value = [];
  batchForm.value = { pointTemplateId: "", workTemplateId: "", note: "" };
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
      timeSlotIds: batchSlots.value.length ? batchSlots.value : undefined,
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
const completeIsExpired = computed(() => completeRow.value?.status === "expired");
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
    const res = await orgApi.duty.remove(row.id);
    ElMessage.success(res.soft ? "已移除（每周编排不再生成该条）" : "已删除");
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
  await Promise.all([loadRules(), load(1)]);
});

/* 供父组件在 tab 切换时刷新（重拉成员/模板/时段/规则与列表） */
defineExpose({
  reload: async () => {
    await loadMeta();
    await Promise.all([loadRules(), load(1)]);
  },
});
</script>

<style scoped>
.rule-box {
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 10px;
  padding: 12px 14px;
  margin-bottom: 14px;
  background: var(--el-fill-color-extra-light);
}
.rule-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.rule-title {
  font-size: 14px;
  font-weight: 600;
}
.rule-hint {
  font-size: 12px;
  flex: 1;
  min-width: 200px;
}
.rule-grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 8px;
}
.rule-day {
  background: #fff;
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  padding: 8px;
  min-height: 52px;
}
.rule-day-head {
  font-size: 12px;
  font-weight: 600;
  color: var(--el-text-color-secondary);
  margin-bottom: 6px;
}
.rule-item {
  font-size: 12px;
  padding: 4px 6px;
  background: var(--el-color-primary-light-9);
  border-radius: 6px;
  margin-bottom: 4px;
}
.rule-item-name {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-weight: 500;
}
.rule-item-sub {
  font-size: 11px;
}
.rule-empty {
  text-align: center;
  line-height: 28px;
}
@media (max-width: 900px) {
  .rule-grid {
    grid-template-columns: repeat(4, 1fr);
  }
}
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
.group-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.group-chip {
  cursor: pointer;
  user-select: none;
}
.group-chip.on {
  border-color: var(--el-color-primary);
}
.pager {
  margin-top: 12px;
  justify-content: flex-end;
}
</style>
