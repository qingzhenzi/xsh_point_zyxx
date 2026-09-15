<script setup lang="ts">
/** 日程管理：创建（多时段+多选池+覆盖模板）/编辑/归档(填原因)/恢复/直接结评 + 搜索/过期筛选 + 只读详情（时段/事件/申请/附件） */
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast, showImagePreview } from "vant";
import { orgApi, type Schedule, type TimeSlot, type PointTemplate, type WorkTemplate, type ScheduleAttachment } from "@/api";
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
const q = ref("");
const expired = ref<"" | "1">("");
const statusOptions = [
  { text: "全部状态", value: "" },
  { text: "待完成", value: "pending" },
  { text: "已完成", value: "done" },
  { text: "已失败", value: "failed" },
  { text: "异常", value: "error" },
];
const expiredOptions = [
  { text: "含过期", value: "" },
  { text: "仅过期", value: "1" },
];

let searchTimer: ReturnType<typeof setTimeout> | undefined;
function onSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadPage(true), 350);
}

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
      q: q.value || undefined,
      ...(expired.value && { expired: "1" }),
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

/* ---------- 归档（必填原因）/ 结评 ---------- */
const showArchive = ref(false);
const archiveTarget = ref<Schedule | null>(null);
const archiveReason = ref("");
function archiveSchedule(s: Schedule) {
  if (!s.active) {
    doArchiveSchedule(s, true, undefined);
    return;
  }
  archiveTarget.value = s;
  archiveReason.value = "";
  showArchive.value = true;
}
async function doArchiveSchedule(s: Schedule, active: boolean, reason?: string) {
  try {
    await showConfirmDialog({ title: active ? "恢复日程" : "归档日程", message: active ? `恢复「${s.title}」？` : `归档「${s.title}」后成员端不可见` });
  } catch {
    return;
  }
  try {
    await orgApi.schedule.archive(s.id, active, active ? undefined : reason);
    navigator.vibrate?.(15);
    showToast({ type: "success", message: active ? "已恢复" : "已归档" });
    showArchive.value = false;
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}
function confirmArchiveSchedule() {
  const reason = archiveReason.value.trim();
  if (!archiveTarget.value) return;
  if (!reason) return showToast("归档必须填写归档原因");
  doArchiveSchedule(archiveTarget.value, false, reason);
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

/* ---------- 只读详情（时段/事件/变更申请/附件） ---------- */
const detail = ref<Schedule | null>(null);
const detailLoading = ref(false);
const EVT_TEXT: Record<string, string> = { create: "创建", edit: "编辑", status: "状态变更", task: "定时触发" };
async function openDetail(s: Schedule) {
  detail.value = s;
  detailLoading.value = true;
  try {
    const d = await orgApi.schedule.detail(s.id);
    if (detail.value?.id === s.id) detail.value = d;
  } catch {
    /* 保留列表数据展示 */
  } finally {
    detailLoading.value = false;
  }
}
const detailSlots = computed(() => {
  const s = detail.value;
  if (!s) return [];
  return s.slots?.length ? s.slots.map((x) => x.timeSlot).filter(Boolean) : s.timeSlot ? [s.timeSlot] : [];
});
function fmtAttSize(n: number) {
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)}MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)}KB`;
  return `${n}B`;
}
function previewAtt(att: ScheduleAttachment) {
  const url = orgApi.scheduleAttachmentUrl(att.id);
  if (att.mimeType.startsWith("image/")) showImagePreview([url]);
  else window.open(url, "_blank");
}
function downloadAtt(att: ScheduleAttachment) {
  const a = document.createElement("a");
  a.href = orgApi.scheduleAttachmentUrl(att.id, true);
  a.click();
}

onMounted(async () => {
  await loadBase();
  loadPage(true);
});
</script>

<template>
  <div>
    <van-nav-bar title="日程管理" left-arrow fixed placeholder @click-left="router.back()" />
    <van-search v-model="q" placeholder="搜索日程标题/备注" @update:model-value="onSearch" />
    <div class="filter-row">
      <van-switch v-model="active" size="20px" active-label="在用" inactive-label="已归档" @change="() => loadPage(true)" />
      <van-dropdown-menu class="status-menu">
        <van-dropdown-item v-model="status" :options="statusOptions" @change="() => loadPage(true)" />
        <van-dropdown-item v-model="expired" :options="expiredOptions" @change="() => loadPage(true)" />
      </van-dropdown-menu>
    </div>

    <van-pull-refresh v-model="refreshing" @refresh="() => { navigator.vibrate?.(10); loadPage(true); }">
      <van-list v-model:loading="loading" :finished="finished" finished-text="没有更多了" @update:loading="(v: boolean) => v && !refreshing && loadPage()">
        <van-swipe-cell v-for="s in list" :key="s.id">
          <div class="m-card sch-row" @click="openDetail(s)">
            <div class="sch-top">
              <span class="sch-title">{{ s.title }}</span>
              <van-tag :type="s.status === 'done' ? 'success' : s.status === 'failed' ? 'danger' : s.status === 'error' ? 'warning' : 'primary'">{{ STATUS_TEXT[s.status] ?? s.status }}</van-tag>
            </div>
            <div class="sch-meta">
              <span>{{ s.orgMember?.name ?? "—" }}</span>
              <span class="dot">·</span>
              <span>{{ s.slots?.length ?? (s.timeSlotId ? 1 : 0) }} 个时段</span>
              <span v-if="s._count?.changeRequests" class="dot">·</span>
              <span v-if="s._count?.changeRequests" class="pending-count">{{ s._count.changeRequests }} 条申请</span>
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

    <!-- 只读详情 -->
    <van-popup :show="!!detail" position="bottom" round :style="{ height: '88vh' }" @update:show="(v: boolean) => !v && (detail = null)">
      <div class="popup-title">日程详情</div>
      <div class="form-scroll">
        <van-loading v-if="detailLoading && !detail?.events" class="pg-pad" vertical>加载中…</van-loading>
        <template v-if="detail">
          <van-cell-group inset>
            <van-cell title="标题" :value="detail.title" />
            <van-cell title="成员" :value="detail.orgMember?.name ?? detail.snapshot?.memberName ?? '—'" />
            <van-cell title="状态" :value="STATUS_TEXT[detail.status] ?? detail.status" />
            <van-cell v-if="detail.content" title="说明" :label="detail.content" />
            <van-cell v-if="detail.expireTime" title="截止" :value="new Date(detail.expireTime).toLocaleString()" />
            <van-cell v-if="!detail.active" title="归档原因" :value="detail.archiveReason || '—'" />
          </van-cell-group>
          <div class="form-sec">时段</div>
          <div class="chips">
            <span v-for="sl in detailSlots" :key="sl!.id" class="chip">{{ sl!.name }}<template v-if="sl!.startTime"> {{ sl!.startTime }}~{{ sl!.endTime ?? '' }}</template></span>
            <span v-if="!detailSlots.length" class="chip-empty">无时段</span>
          </div>
          <div class="form-sec">事件记录（{{ detail.events?.length ?? 0 }}）</div>
          <van-cell-group inset>
            <van-cell v-for="ev in detail.events ?? []" :key="ev.id">
              <template #title>
                <div class="ev-title">
                  <van-tag plain type="primary">{{ EVT_TEXT[ev.type] ?? ev.type }}</van-tag>
                  <span>{{ ev.title || STATUS_TEXT[ev.status] || ev.status }}</span>
                </div>
              </template>
              <template #label>
                <div>{{ new Date(ev.createdAt).toLocaleString() }}</div>
                <div v-if="ev.statusNote" class="ev-note">{{ ev.statusNote }}</div>
                <div v-if="ev.slots?.length" class="ev-note">时段：{{ ev.slots.map((x) => x.name).join("、") }}</div>
                <div v-if="ev.snapshot?.pointTemplateName" class="ev-note">模板：{{ ev.snapshot.pointTemplateName }}（{{ ev.snapshot.point ?? 0 }} 分）</div>
              </template>
            </van-cell>
            <van-empty v-if="!detail.events?.length" description="暂无事件" :image-size="50" />
          </van-cell-group>
          <div class="form-sec">状态申请（{{ detail.changeRequests?.length ?? 0 }}）</div>
          <template v-for="cr in detail.changeRequests ?? []" :key="cr.id">
            <van-cell-group inset>
              <van-cell :title="`申请 #${cr.id.slice(0, 6)}`" :value="cr.status === 'open' ? '处理中' : '已结束'">
                <template #label>
                  <div>{{ new Date(cr.createdAt).toLocaleString() }}</div>
                </template>
              </van-cell>
              <van-cell v-for="ev in cr.events" :key="ev.id">
                <template #title>
                  <div class="ev-title">
                    <van-tag :type="ev.getActive === 'done' ? 'success' : ev.getActive === 'failed' ? 'danger' : ev.getActive === 'close' ? 'default' : 'warning'">
                      {{ ev.getActive === "done" ? "已通过" : ev.getActive === "failed" ? "已驳回" : ev.getActive === "close" ? "已关闭" : "待审核" }}
                    </van-tag>
                    <span>{{ ev.submitterName ?? "成员" }} 主张「{{ ev.putActive === "done" ? "完成" : "失败" }}」</span>
                  </div>
                </template>
                <template #label>
                  <div v-if="ev.content">{{ ev.content }}</div>
                  <div v-if="ev.reviewContent" class="ev-note">审核意见：{{ ev.reviewContent }}</div>
                  <div v-if="ev.issuedPoint != null" class="ev-note">实发：{{ ev.issuedPoint }} 分</div>
                  <div v-if="ev.attachments?.length" class="att-box">
                    <div v-for="att in ev.attachments" :key="att.id" class="att-row" @click="previewAtt(att)">
                      <van-icon :name="att.mimeType.startsWith('image/') ? 'photo-o' : 'description-o'" size="16" color="#1989fa" />
                      <span class="att-name">{{ att.fileName }}</span>
                      <span class="att-size">{{ fmtAttSize(att.fileSize) }}</span>
                      <van-icon name="down" size="14" color="#969799" @click.stop="downloadAtt(att)" />
                    </div>
                  </div>
                </template>
              </van-cell>
            </van-cell-group>
          </template>
          <van-empty v-if="!detail.changeRequests?.length" description="暂无状态申请" :image-size="50" />
        </template>
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="detail = null">关闭</van-button>
      </div>
    </van-popup>

    <!-- 归档原因 -->
    <van-popup :show="showArchive" position="bottom" round @update:show="(v: boolean) => !v && (showArchive = false)">
      <div class="popup-title">归档日程 · {{ archiveTarget?.title }}</div>
      <van-cell-group inset>
        <van-field v-model="archiveReason" label="归档原因" type="textarea" rows="2" autosize maxlength="100" placeholder="必填，如：活动结束" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showArchive = false">取消</van-button>
        <van-button block round type="danger" @click="confirmArchiveSchedule">确认归档</van-button>
      </div>
    </van-popup>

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
.ev-title { display: flex; align-items: center; gap: 6px; font-size: 13px; }
.ev-note { color: #969799; margin-top: 2px; }
.pending-count { color: #ff976a; }
.att-box { margin-top: 6px; }
.att-row { display: flex; align-items: center; gap: 6px; padding: 5px 0; border-top: 1px dashed #f2f3f5; }
.att-name { flex: 1; font-size: 12px; color: #323233; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.att-size { font-size: 11px; color: #c8c9cc; }
.popup-foot { display: flex; gap: 12px; padding: 10px 16px calc(12px + var(--safe-bottom)); }
</style>
