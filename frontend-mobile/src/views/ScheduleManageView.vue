<script setup lang="ts">
/** 日程管理：创建（多时段+多选池+覆盖模板）/编辑/归档/恢复/直接结评 */
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { orgApi, type Schedule, type TimeSlot, type PointTemplate, type WorkTemplate } from "@/api";
import { useOrgCtx } from "@app/stores/orgctx";
import TargetPicker, { type PoolItem } from "@app/components/TargetPicker.vue";

const router = useRouter();
const ctx = useOrgCtx();

const list = ref<Schedule[]>([]);
const page = ref(1);
const total = ref(0);
const loading = ref(false);
const finished = ref(false);
const refreshing = ref(false);
const active = ref(true);
const status = ref("");
const statusOptions = [
  { text: "全部状态", value: "" },
  { text: "待完成", value: "pending" },
  { text: "已完成", value: "done" },
  { text: "已失败", value: "failed" },
  { text: "异常", value: "error" },
];

async function loadPage(reset = false) {
  if (!ctx.orgId) return;
  if (reset) {
    page.value = 1;
    finished.value = false;
  }
  loading.value = true;
  try {
    const d = await orgApi.schedule.list(ctx.orgId, {
      page: page.value,
      pageSize: 20,
      active: active.value ? "true" : "false",
      status: status.value || undefined,
    });
    total.value = d.total;
    list.value = reset ? d.list : [...list.value, ...d.list];
    if (list.value.length >= d.total || d.list.length < 20) finished.value = true;
    else page.value += 1;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
    finished.value = true;
  } finally {
    loading.value = false;
    refreshing.value = false; // 下拉刷新收尾，避免一直显示"刷新中"
  }
}

/* ---------- 基础数据 ---------- */
const slots = ref<TimeSlot[]>([]);
const templates = ref<PointTemplate[]>([]);
const works = ref<WorkTemplate[]>([]);
async function loadBase() {
  const [s, t, w] = await Promise.all([
    orgApi.listTimeSlots(ctx.orgId!, { page: 1, pageSize: 100, active: true }).catch(() => ({ list: [] as TimeSlot[] })),
    orgApi.listTemplates(ctx.orgId!, { page: 1, pageSize: 100, active: true }).catch(() => ({ list: [] as PointTemplate[] })),
    orgApi.listWorks(ctx.orgId!, { page: 1, pageSize: 100, active: true }).catch(() => ({ list: [] as WorkTemplate[] })),
  ]);
  slots.value = s.list;
  templates.value = t.list;
  works.value = w.list;
}

/* ---------- 创建 ---------- */
const showForm = ref(false);
const saving = ref(false);
const form = ref({
  title: "",
  content: "",
  slotIds: [] as string[],
  pool: [] as PoolItem[],
  workTemplateId: "",
  pointTemplateId: "",
  failPointTemplateId: "",
  expireTime: "",
});

function openCreate() {
  form.value = { title: "", content: "", slotIds: [], pool: [], workTemplateId: "", pointTemplateId: "", failPointTemplateId: "", expireTime: "" };
  showForm.value = true;
}

const tplName = (id: string) => templates.value.find((t) => t.id === id)?.name ?? "";
const workName = (id: string) => works.value.find((w) => w.id === id)?.name ?? "";

/* 模板选择（简单弹层 chips） */
const pickField = ref<"" | "workTemplateId" | "pointTemplateId" | "failPointTemplateId">("");
const pickOptions = computed(() => {
  if (pickField.value === "workTemplateId") return works.value.map((w) => ({ id: w.id, name: w.name }));
  if (pickField.value === "pointTemplateId" || pickField.value === "failPointTemplateId") return templates.value.map((t) => ({ id: t.id, name: t.name }));
  return [];
});
function setTemplate(id: string) {
  if (pickField.value) form.value = { ...form.value, [pickField.value]: id };
  pickField.value = "";
}

async function saveForm() {
  if (!form.value.title.trim()) return showToast("请输入日程标题");
  if (!form.value.slotIds.length) return showToast("请至少选择一个时段");
  if (!form.value.pool.length) return showToast("请选择目标成员");
  const memberIds = form.value.pool.filter((p) => p.kind === "member" && p.orgMemberId).map((p) => p.orgMemberId!) as string[];
  const overrides: Record<string, { workTemplateId?: string; pointTemplateId?: string; failPointTemplateId?: string }> = {};
  for (const p of form.value.pool) {
    if (p.kind === "member" && p.orgMemberId && p.overrides) {
      overrides[p.orgMemberId] = {
        ...(p.overrides.workTemplateId && { workTemplateId: p.overrides.workTemplateId }),
        ...(p.overrides.pointTemplateId && { pointTemplateId: p.overrides.pointTemplateId }),
        ...(p.overrides.failPointTemplateId && { failPointTemplateId: p.overrides.failPointTemplateId }),
      };
    }
  }
  saving.value = true;
  try {
    const r = await orgApi.schedule.create({
      orgId: ctx.orgId!,
      title: form.value.title.trim(),
      content: form.value.content.trim() || undefined,
      timeSlotIds: form.value.slotIds,
      orgMemberIds: memberIds,
      ...(Object.keys(overrides).length && { memberOverrides: overrides }),
      ...(form.value.workTemplateId && { workTemplateId: form.value.workTemplateId }),
      ...(form.value.pointTemplateId && { pointTemplateId: form.value.pointTemplateId }),
      ...(form.value.failPointTemplateId && { failPointTemplateId: form.value.failPointTemplateId }),
      ...(form.value.expireTime && { expireTime: new Date(form.value.expireTime).toISOString() }),
    });
    navigator.vibrate?.(20);
    showToast({ type: "success", message: `已创建 ${r.created} 条日程` });
    showForm.value = false;
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "创建失败");
  } finally {
    saving.value = false;
  }
}

/* ---------- 编辑 ---------- */
const editing = ref<Schedule | null>(null);
const editForm = ref({ title: "", content: "", slotIds: [] as string[], workTemplateId: "", pointTemplateId: "", failPointTemplateId: "", expireTime: "" });

function openEdit(s: Schedule) {
  editing.value = s;
  editForm.value = {
    title: s.title,
    content: s.content ?? "",
    slotIds: s.slots?.map((x) => x.timeSlotId) ?? (s.timeSlotId ? [s.timeSlotId] : []),
    workTemplateId: s.workTemplateId ?? "",
    pointTemplateId: s.pointTemplateId ?? "",
    failPointTemplateId: s.failPointTemplateId ?? "",
    expireTime: s.expireTime ?? "",
  };
  pickField.value = "";
  showEdit.value = true;
}
const showEdit = ref(false);

async function saveEdit() {
  if (!editing.value) return;
  if (!editForm.value.title.trim()) return showToast("请输入标题");
  saving.value = true;
  try {
    await orgApi.schedule.update(editing.value.id, {
      title: editForm.value.title.trim(),
      content: editForm.value.content.trim() || null,
      timeSlotIds: editForm.value.slotIds,
      workTemplateId: editForm.value.workTemplateId || null,
      pointTemplateId: editForm.value.pointTemplateId || null,
      failPointTemplateId: editForm.value.failPointTemplateId || null,
      expireTime: editForm.value.expireTime ? new Date(editForm.value.expireTime).toISOString() : null,
    });
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "已保存" });
    showEdit.value = false;
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    saving.value = false;
  }
}

/* ---------- 归档 / 结评 ---------- */
async function archiveSchedule(s: Schedule) {
  try {
    await showConfirmDialog({ title: s.active ? "归档日程" : "恢复日程", message: s.active ? `归档「${s.title}」？` : `恢复「${s.title}」？` });
  } catch {
    return;
  }
  try {
    await orgApi.schedule.archive(s.id, !s.active, s.active ? "手动归档" : undefined);
    showToast({ type: "success", message: s.active ? "已归档" : "已恢复" });
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}

const reviewTarget = ref<Schedule | null>(null);
const reviewForm = ref({ targetType: "done" as "done" | "failed", point: undefined as number | undefined, content: "" });
function openReview(s: Schedule) {
  reviewTarget.value = s;
  reviewForm.value = { targetType: "done", point: undefined, content: "" };
}
async function doReview() {
  if (!reviewTarget.value) return;
  if (reviewForm.value.targetType === "failed" && !reviewForm.value.content.trim()) return showToast("标记失败需填写原因");
  saving.value = true;
  try {
    await orgApi.schedule.review(reviewTarget.value.id, {
      targetType: reviewForm.value.targetType,
      point: reviewForm.value.point ?? undefined,
      content: reviewForm.value.content.trim() || undefined,
    });
    navigator.vibrate?.(20);
    showToast({ type: "success", message: "已结评" });
    reviewTarget.value = null;
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "结评失败");
  } finally {
    saving.value = false;
  }
}

const STATUS_TEXT: Record<string, string> = { pending: "待完成", done: "已完成", failed: "已失败", error: "异常" };

onMounted(async () => {
  await loadBase();
  loadPage(true);
});
</script>

<template>
  <div>
    <van-nav-bar title="日程管理" left-arrow fixed placeholder @click-left="router.back()" />
    <div class="filter-row">
      <van-switch v-model="active" size="20px" active-label="在用" inactive-label="已归档" @change="() => loadPage(true)" />
      <van-dropdown-menu class="status-menu">
        <van-dropdown-item v-model="status" :options="statusOptions" @change="() => loadPage(true)" />
      </van-dropdown-menu>
    </div>

    <van-pull-refresh v-model="refreshing" @refresh="() => { navigator.vibrate?.(10); loadPage(true); }">
      <van-list v-model:loading="loading" :finished="finished" finished-text="没有更多了" @update:loading="(v: boolean) => v && !refreshing && loadPage()">
        <van-swipe-cell v-for="s in list" :key="s.id">
          <div class="m-card sch-row" @click="router.push(`/schedule/${s.id}`)">
            <div class="sch-top">
              <span class="sch-title">{{ s.title }}</span>
              <van-tag :type="s.status === 'done' ? 'success' : s.status === 'failed' ? 'danger' : s.status === 'error' ? 'warning' : 'primary'">{{ STATUS_TEXT[s.status] ?? s.status }}</van-tag>
            </div>
            <div class="sch-meta">
              <span>{{ s.orgMember?.name ?? "—" }}</span>
              <span class="dot">·</span>
              <span>{{ s.slots?.length ?? (s.timeSlotId ? 1 : 0) }} 个时段</span>
              <span v-if="s.expireTime" class="dot">·</span>
              <span v-if="s.expireTime">{{ new Date(s.expireTime).toLocaleString() }} 截止</span>
            </div>
          </div>
          <template #right>
            <van-button square type="primary" text="编辑" class="sq" :disabled="s.status !== 'pending'" @click="openEdit(s)" />
            <van-button square type="warning" text="结评" class="sq" :disabled="s.status !== 'pending'" @click="openReview(s)" />
            <van-button square :type="s.active ? 'danger' : 'success'" :text="s.active ? '归档' : '恢复'" class="sq" @click="archiveSchedule(s)" />
          </template>
        </van-swipe-cell>
        <van-empty v-if="finished && !list.length" :description="active ? '暂无日程' : '暂无归档日程'" />
      </van-list>
    </van-pull-refresh>

    <van-floating-bubble axis="y" icon="plus" @click="openCreate" />

    <!-- 创建表单 -->
    <van-popup v-model:show="showForm" position="bottom" round :style="{ height: '92vh' }">
      <div class="popup-title">新建日程</div>
      <div class="form-scroll">
        <van-cell-group inset>
          <van-field v-model="form.title" label="标题" placeholder="日程标题" maxlength="50" />
          <van-field v-model="form.content" label="说明" type="textarea" rows="2" autosize maxlength="200" placeholder="要求/说明（选填）" />
        </van-cell-group>
        <div class="form-sec">时段（可多选）</div>
        <div class="chips">
          <span v-for="s in slots" :key="s.id" class="chip" :class="{ on: form.slotIds.includes(s.id) }" @click="form.slotIds.includes(s.id) ? form.slotIds.splice(form.slotIds.indexOf(s.id), 1) : form.slotIds.push(s.id)">
            {{ s.name }}<template v-if="s.startTime"> {{ s.startTime }}~{{ s.endTime ?? "" }}</template>
          </span>
          <span v-if="!slots.length" class="chip-empty">请先在「组织配置」创建时段</span>
        </div>
        <div class="form-sec">目标成员（支持分组展开、覆盖模板）</div>
        <div class="pad-h">
          <TargetPicker v-model="form.pool" :org-id="ctx.orgId!" mode="schedule" :works="works" :templates="templates" />
        </div>
        <div class="form-sec">全局模板</div>
        <van-cell-group inset>
          <van-cell title="工作模板" :value="workName(form.workTemplateId) || '不指定'" is-link @click="pickField = 'workTemplateId'" />
          <van-cell title="奖励模板" :value="tplName(form.pointTemplateId) || '不指定'" is-link @click="pickField = 'pointTemplateId'" />
          <van-cell title="失败模板" :value="tplName(form.failPointTemplateId) || '不指定'" is-link @click="pickField = 'failPointTemplateId'" />
        </van-cell-group>
        <div class="form-sec">截止时间</div>
        <van-cell-group inset>
          <van-field v-model="form.expireTime" label="过期时间" type="datetime-local" placeholder="选填" />
        </van-cell-group>
        <div style="height: 20px" />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showForm = false">取消</van-button>
        <van-button block round type="primary" :loading="saving" @click="saveForm">创建（{{ form.pool.length }} 目标 × {{ form.slotIds.length }} 时段）</van-button>
      </div>
    </van-popup>

    <!-- 编辑表单 -->
    <van-popup v-model:show="showEdit" position="bottom" round :style="{ height: '85vh' }">
      <div class="popup-title">编辑日程</div>
      <div class="form-scroll">
        <van-cell-group inset>
          <van-field v-model="editForm.title" label="标题" maxlength="50" />
          <van-field v-model="editForm.content" label="说明" type="textarea" rows="2" autosize maxlength="200" />
        </van-cell-group>
        <div class="form-sec">时段重建</div>
        <div class="chips">
          <span v-for="s in slots" :key="s.id" class="chip" :class="{ on: editForm.slotIds.includes(s.id) }" @click="editForm.slotIds.includes(s.id) ? editForm.slotIds.splice(editForm.slotIds.indexOf(s.id), 1) : editForm.slotIds.push(s.id)">
            {{ s.name }}
          </span>
        </div>
        <div class="form-sec">模板</div>
        <van-cell-group inset>
          <van-cell title="工作模板" :value="workName(editForm.workTemplateId) || '不指定'" is-link @click="pickField = 'workTemplateId'" />
          <van-cell title="奖励模板" :value="tplName(editForm.pointTemplateId) || '不指定'" is-link @click="pickField = 'pointTemplateId'" />
          <van-cell title="失败模板" :value="tplName(editForm.failPointTemplateId) || '不指定'" is-link @click="pickField = 'failPointTemplateId'" />
        </van-cell-group>
        <div class="form-sec">截止时间</div>
        <van-cell-group inset>
          <van-field v-model="editForm.expireTime" label="过期时间" type="datetime-local" />
        </van-cell-group>
        <div class="form-hint">目标成员不支持修改（仅桌面端或重建日程）</div>
        <div style="height: 20px" />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showEdit = false">取消</van-button>
        <van-button block round type="primary" :loading="saving" @click="saveEdit">保存</van-button>
      </div>
    </van-popup>

    <!-- 结评 -->
    <van-popup :show="!!reviewTarget" position="bottom" round @update:show="(v: boolean) => !v && (reviewTarget = null)">
      <div class="popup-title">直接结评 · {{ reviewTarget?.title }}</div>
      <van-cell-group inset>
        <van-field label="结论">
          <template #input>
            <van-radio-group v-model="reviewForm.targetType" direction="horizontal">
              <van-radio name="done">完成</van-radio>
              <van-radio name="failed">失败</van-radio>
            </van-radio-group>
          </template>
        </van-field>
        <van-field v-model.number="reviewForm.point" label="调整分值" type="number" placeholder="留空 = 模板默认分" />
        <van-field v-model="reviewForm.content" label="原因/备注" type="textarea" rows="2" autosize maxlength="100" :placeholder="reviewForm.targetType === 'failed' ? '标记失败必填' : '选填'" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="reviewTarget = null">取消</van-button>
        <van-button block round type="primary" :loading="saving" @click="doReview">确认结评</van-button>
      </div>
    </van-popup>

    <!-- 模板 chips 选择 -->
    <van-popup :show="!!pickField" position="bottom" round @update:show="(v: boolean) => !v && (pickField = '')">
      <div class="popup-title">选择模板</div>
      <div class="chips" style="padding-bottom: calc(16px + var(--safe-bottom))">
        <span class="chip" @click="setTemplate('')">不指定</span>
        <span v-for="o in pickOptions" :key="o.id" class="chip" @click="setTemplate(o.id)">{{ o.name }}</span>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.filter-row { display: flex; align-items: center; gap: 12px; padding: 6px 16px 0; }
.status-menu { flex: 1; border-radius: 8px; }
.sch-row { display: flex; flex-direction: column; gap: 5px; cursor: pointer; }
.sch-row:active { background: #f2f3f5; }
.sch-top { display: flex; align-items: center; gap: 8px; }
.sch-title { flex: 1; font-size: 15px; font-weight: 500; color: #323233; }
.sch-meta { font-size: 12px; color: #969799; display: flex; gap: 5px; flex-wrap: wrap; }
.dot { color: #dcdee0; }
.sq { height: 100%; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.form-scroll { overflow-y: auto; max-height: calc(92vh - 130px); }
.form-sec { font-size: 13px; font-weight: 600; color: #646566; padding: 14px 18px 8px; }
.pad-h { padding: 0 16px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 16px 10px; }
.chip { padding: 7px 13px; border-radius: 16px; background: #fff; border: 1px solid #ebedf0; font-size: 13px; color: #323233; }
.chip.on { border-color: #1989fa; color: #1989fa; background: #e8f3ff; }
.chip-empty { font-size: 12px; color: #c8c9cc; }
.form-hint { font-size: 12px; color: #969799; padding: 10px 18px; }
.popup-foot { display: flex; gap: 12px; padding: 10px 16px calc(12px + var(--safe-bottom)); }
</style>
