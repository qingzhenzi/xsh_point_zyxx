<script setup lang="ts">
/** 日程管理列表：创建（多时段+多选池+覆盖模板）/组日程（批次聚合卡片+成员列表+批量结评+动态增删成员）/批量编辑/归档(填原因)/搜索/过期筛选；详情/审核/代提交在独立详情页 schedule-manage/:id */
import { computed, onMounted, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import {
  orgApi,
  uploadAttachment,
  deleteStagingAttachment,
  type Schedule,
  type ScheduleEvent,
  type ScheduleSlotInfo,
  type TimeSlot,
  type PointTemplate,
  type WorkTemplate,
} from "@/api";
import { myApi } from "@app/api/my";
import { systemApi } from "@/api";
import { scheduleEventChanges, scheduleEventInitial } from "@/utils/scheduleEventDiff";
import { useOrgCtx } from "@app/stores/orgctx";
import { fmtDateTime } from "@app/utils/datetime";
import TargetPicker, { type PoolItem } from "@app/components/TargetPicker.vue";
import MemberMultiPicker from "@app/components/MemberMultiPicker.vue";
import PointField from "@app/components/PointField.vue";
import { useSafeBack, usePopupBack } from "@app/composables/navigation";
import { useLatest, withRefresh } from "@app/composables/latest";
import { hydrateObj, trackSync, writeCache } from "@app/utils/dataCache";

const onBack = useSafeBack();

const route = useRoute();
const router = useRouter();
const ctx = useOrgCtx();

const list = ref<Schedule[]>([]);
const total = ref(0);
const loading = ref(false);
const finished = ref(false);
const refreshing = ref(false);
/** 缓存兕底：冷启动/离线先渲染上次全量数据（角标提示新鲜度） */
const hadCache = ref(false);
const active = ref(true);
const status = ref("");
const q = ref("");
const expired = ref<"" | "1">("");
/** 卡片详情展开状态（默认收起，减少每屏信息密度） */
const expanded = ref<Record<string, boolean>>({});
function isExpanded(key: string) {
  return !!expanded.value[key];
}
function toggleExpanded(key: string) {
  expanded.value[key] = !expanded.value[key];
}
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
  searchTimer = setTimeout(() => loadPage(), 350);
}
/** 竞态守卫：快速切状态/过期/搜索时旧响应后到直接丢弃 */
const L = useLatest();

/** 全量拉取：组日程按 batchId 聚合需要完整数据；后端单页上限 100（pageSize 再大也被鈐到 100），循环翻页取完 */
async function fetchAll(): Promise<Schedule[]> {
  const acc: Schedule[] = [];
  for (let p = 1; ; p++) {
    const d = await orgApi.schedule.list(ctx.orgId!, {
      page: p,
      pageSize: 100,
      active: active.value ? "true" : "false",
      status: status.value || undefined,
      q: q.value || undefined,
      ...(expired.value && { expired: "1" }),
    });
    acc.push(...d.list);
    if (!d.list.length || acc.length >= d.total || p >= 30) return acc; // 30 页 × 100 保险上限
  }
}
async function loadPage() {
  const orgId = ctx.orgId;
  if (!orgId) return;
  const s = L.begin();
  loading.value = true;
  try {
    const d = await trackSync(() => fetchAll());
    if (!L.is(s)) return; // 快速切换时旧响应丢弃
    total.value = d.length;
    list.value = d;
    finished.value = true;
    // 只缓存默认视图（在用 + 无筛选），筛选结果不入缓存
    if (active.value && !status.value && !expired.value && !q.value) writeCache(`smg:${orgId}`, d);
  } catch (e) {
    if (L.is(s) && !hadCache.value) showToast(e instanceof Error ? e.message : "加载失败");
    if (L.is(s)) finished.value = true;
  } finally {
    if (L.is(s)) {
      loading.value = false;
      refreshing.value = false;
    }
  }
}

/* ---------- 基础数据 ---------- */
const slots = ref<TimeSlot[]>([]);
const templates = ref<PointTemplate[]>([]);
const works = ref<WorkTemplate[]>([]);
async function loadBase() {
  // 拉全量（含停用）：编辑旧日程时，原配置可能挂在已停用的时段/模板上，不能从选择器消失
  const [s, t, w] = await Promise.all([
    orgApi.listTimeSlots(ctx.orgId!, { page: 1, pageSize: 200 }).catch(() => ({ list: [] as TimeSlot[] })),
    orgApi.listTemplates(ctx.orgId!, { page: 1, pageSize: 200 }).catch(() => ({ list: [] as PointTemplate[] })),
    orgApi.listWorks(ctx.orgId!, { page: 1, pageSize: 200 }).catch(() => ({ list: [] as WorkTemplate[] })),
  ]);
  slots.value = s.list;
  templates.value = t.list;
  works.value = w.list;
}

/* ---------- 组日程聚合（batchId 相同 = 同一次创建的组日程） ---------- */
interface BatchGroup {
  key: string;
  batchId: string | null;
  rows: Schedule[];
  rep: Schedule;
  title: string;
  content: string;
  total: number;
  done: number;
  failed: number;
  error: number;
  pending: number;
  overdue: number;
  requests: number;
  pendingRows: Schedule[];
  activeRows: Schedule[];
  anyPending: boolean;
  allArchived: boolean;
  slotNames: string[];
  expireTime: string | null;
  createdAt: string;
}
const groups = computed<BatchGroup[]>(() => {
  const map = new Map<string, Schedule[]>();
  for (const s of list.value) {
    const key = s.batchId ? `batch:${s.batchId}` : `single:${s.id}`;
    const arr = map.get(key);
    if (arr) arr.push(s);
    else map.set(key, [s]);
  }
  const now = Date.now();
  return [...map.values()]
    .map((rows) => {
      const sorted = [...rows].sort((a, b) => (a.orgMember?.name ?? "").localeCompare(b.orgMember?.name ?? "", "zh"));
      const rep = sorted[0];
      const done = sorted.filter((s) => s.status === "done").length;
      const failed = sorted.filter((s) => s.status === "failed").length;
      const error = sorted.filter((s) => s.status === "error").length;
      const pendingRows = sorted.filter((s) => s.status === "pending");
      const pendingExpires = pendingRows.map((s) => s.expireTime).filter(Boolean).sort() as string[];
      return {
        key: rep.batchId ? `batch:${rep.batchId}` : `single:${rep.id}`,
        batchId: rep.batchId ?? null,
        rows: sorted,
        rep,
        title: rep.title,
        content: rep.content ?? "",
        total: sorted.length,
        done,
        failed,
        error,
        pending: pendingRows.length,
        overdue: pendingRows.filter((s) => s.expireTime && new Date(s.expireTime).getTime() < now).length,
        requests: sorted.reduce((n, s) => n + (s._count?.changeRequests ?? 0), 0),
        pendingRows,
        activeRows: sorted.filter((s) => s.active),
        anyPending: pendingRows.length > 0,
        allArchived: sorted.every((s) => !s.active),
        slotNames: (rep.slots?.length ? rep.slots.map((x) => x.timeSlot?.name).filter(Boolean) : rep.timeSlot ? [rep.timeSlot.name] : []) as string[],
        expireTime: pendingExpires[0] ?? rep.expireTime ?? null,
        createdAt: sorted.reduce((m, s) => (s.createdAt > m ? s.createdAt : m), rep.createdAt),
      };
    })
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
});
const isBatch = (g: BatchGroup) => !!g.batchId && g.total > 1;

const tplName = (id: string | null | undefined) => {
  const t = templates.value.find((x) => x.id === id);
  return t ? t.name + (t.active === false ? "（停用）" : "") : "";
};
const workName = (id: string | null | undefined) => {
  const w = works.value.find((x) => x.id === id);
  return w ? w.name + (w.active === false ? "（停用）" : "") : "";
};
const STATUS_TEXT: Record<string, string> = { pending: "待完成", done: "已完成", failed: "已失败", error: "异常" };
function groupTag(g: BatchGroup): { text: string; type: string } {
  if (g.done === g.total) return { text: "已完成", type: "success" };
  if (g.failed === g.total) return { text: "已失败", type: "danger" };
  if (!g.pending) return { text: "已结束", type: "default" };
  return { text: `进行中 ${g.done + g.failed}/${g.total}`, type: "primary" };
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
/** 代打卡人（可选）：创建后对本次全部日程生效，也可之后在日程详情中单独修改 */
const proxyPool = ref<{ id: string; name: string }[]>([]);
const showProxyPick = ref(false);
const addingSelf = ref(false);
/** 快选：把我自己加入代打卡人（组长代组员打卡的常见场景） */
async function addSelfProxy() {
  if (addingSelf.value) return;
  addingSelf.value = true;
  try {
    const s = await myApi.summary(ctx.orgId!);
    if (!proxyPool.value.some((p) => p.id === s.member.id)) {
      proxyPool.value = [...proxyPool.value, { id: s.member.id, name: `${s.member.name}（我）` }];
      showProxyPick.value = true;
      showToast({ type: "success", message: "已授权自己代打卡" });
    } else {
      showToast("你已在代打卡人中");
    }
  } catch (e) {
    showToast(e instanceof Error ? e.message : "获取档案失败");
  } finally {
    addingSelf.value = false;
  }
}

function openCreate() {
  form.value = { title: "", content: "", slotIds: [], pool: [], workTemplateId: "", pointTemplateId: "", failPointTemplateId: "", expireTime: "" };
  proxyPool.value = [];
  showProxyPick.value = false;
  showForm.value = true;
}

/* 模板选择（简单弹层 chips） */
const pickField = ref<"" | "workTemplateId" | "pointTemplateId" | "failPointTemplateId">("");
const pickOptions = computed(() => {
  if (pickField.value === "workTemplateId") return works.value.map((w) => ({ id: w.id, name: w.name + (w.active === false ? "（停用）" : "") }));
  if (pickField.value === "pointTemplateId" || pickField.value === "failPointTemplateId") return templates.value.map((t) => ({ id: t.id, name: t.name + (t.active === false ? "（停用）" : "") }));
  return [];
});
function setTemplate(id: string) {
  if (pickField.value) form.value = { ...form.value, [pickField.value]: id };
  pickField.value = "";
}

function poolOverrides(pool: PoolItem[]) {
  const overrides: Record<string, { workTemplateId?: string; pointTemplateId?: string; failPointTemplateId?: string }> = {};
  for (const p of pool) {
    if (p.kind === "member" && p.orgMemberId && p.overrides) {
      overrides[p.orgMemberId] = {
        ...(p.overrides.workTemplateId && { workTemplateId: p.overrides.workTemplateId }),
        ...(p.overrides.pointTemplateId && { pointTemplateId: p.overrides.pointTemplateId }),
        ...(p.overrides.failPointTemplateId && { failPointTemplateId: p.overrides.failPointTemplateId }),
      };
    }
  }
  return overrides;
}

async function saveForm() {
  if (!form.value.title.trim()) return showToast("请输入日程标题");
  if (!form.value.slotIds.length) return showToast("请至少选择一个时段");
  const memberIds = form.value.pool.filter((p) => p.kind === "member" && p.orgMemberId).map((p) => p.orgMemberId!) as string[];
  if (!memberIds.length) return showToast("请选择目标成员");
  const overrides = poolOverrides(form.value.pool);
  saving.value = true;
  try {
    const r = await orgApi.schedule.create({
      orgId: ctx.orgId!,
      title: form.value.title.trim(),
      content: form.value.content.trim() || undefined,
      timeSlotIds: form.value.slotIds,
      orgMemberIds: memberIds,
      ...(Object.keys(overrides).length && { memberOverrides: overrides }),
      ...(proxyPool.value.length && { proxyMemberIds: proxyPool.value.map((p) => p.id) }),
      ...(form.value.workTemplateId && { workTemplateId: form.value.workTemplateId }),
      ...(form.value.pointTemplateId && { pointTemplateId: form.value.pointTemplateId }),
      ...(form.value.failPointTemplateId && { failPointTemplateId: form.value.failPointTemplateId }),
      ...(form.value.expireTime && { expireTime: new Date(form.value.expireTime).toISOString() }),
    });
    navigator.vibrate?.(20);
    showToast({ type: "success", message: memberIds.length > 1 ? `已创建组日程（${r.created} 名成员）` : "已创建日程" });
    showForm.value = false;
    loadPage();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "创建失败");
  } finally {
    saving.value = false;
  }
}

/* ---------- 组日程详情弹层（成员列表 + 勾选批量处理） ---------- */
const batch = ref<BatchGroup | null>(null);
const selIds = ref<string[]>([]);
const showBatch = ref(false);
const selRows = computed(() => (batch.value ? batch.value.rows.filter((r) => selIds.value.includes(r.id)) : []));
const selPending = computed(() => selRows.value.filter((r) => r.status === "pending" && r.active));
const selActive = computed(() => selRows.value.filter((r) => r.active));
const allChecked = computed(() => !!batch.value && batch.value.rows.length > 0 && selIds.value.length === batch.value.rows.length);

function openBatch(g: BatchGroup) {
  batch.value = g;
  selIds.value = [];
  showBatch.value = true;
}
function toggleSel(id: string) {
  selIds.value = selIds.value.includes(id) ? selIds.value.filter((x) => x !== id) : [...selIds.value, id];
  navigator.vibrate?.(8);
}
function toggleAll() {
  if (!batch.value) return;
  selIds.value = allChecked.value ? [] : batch.value.rows.map((r) => r.id);
}
/** 操作后刷新列表并按 rep 行重找弹层（批次化后 key 会从 single: 变为 batch:） */
async function reloadKeepBatch() {
  const repId = batch.value?.rep.id;
  await loadPage();
  if (repId) batch.value = groups.value.find((g) => g.rows.some((r) => r.id === repId)) ?? null;
  selIds.value = [];
}
const overdueRow = (s: Schedule) => s.status === "pending" && s.expireTime && new Date(s.expireTime).getTime() < Date.now();
/** 组内各时段发放进度（已发奖励或负奖励的成员数 / 总人数）：多时段日程结评是否残留未处理时段一目了然 */
const batchSlotStats = computed(() => {
  const g = batch.value;
  if (!g || g.total < 2) return [];
  return (g.rep.slots ?? []).map((slot) => {
    let issued = 0;
    for (const r of g.rows) {
      const s = (r.slots ?? []).find((x) => x.id === slot.id);
      if (s && (s.rewardIssuedAt || s.punishIssuedAt)) issued++;
    }
    return { id: slot.id, name: slot.timeSlot?.name ?? slot.timeSlotId, issued, total: g.rows.length };
  });
});

/* ---------- 编辑（单条 / 组批量：仅进行中且未归档的行） ---------- */
const editTargets = ref<Schedule[]>([]);
const editForm = ref({ title: "", content: "", slotIds: [] as string[], workTemplateId: "", pointTemplateId: "", failPointTemplateId: "", expireTime: "", orgMemberId: "", orgMemberName: "" });

/* ---------- 编辑换人（临时换人：换绑负责成员） ---------- */
const editMembers = ref<{ id: string; name: string }[]>([]);
const showMemberPick = ref(false);
const memberColumns = computed(() => editMembers.value.map((m) => ({ text: m.name, value: m.id })));
const editMemberName = computed(() => editForm.value.orgMemberName || "不指定");
async function openMemberPick() {
  if (!editMembers.value.length) {
    try {
      // 日程专用轻量成员接口（仅需日程权限；manage/user 要求 member 权限，日程管理员会 403）
      const data = await orgApi.scheduleTargets(ctx.orgId!, { kind: "member", page: 1, pageSize: 200 });
      editMembers.value = data.list;
    } catch {
      return showToast("成员加载失败");
    }
  }
  showMemberPick.value = true;
}
function onMemberConfirm({ selectedValues }: { selectedValues: (string | number)[] }) {
  const m = editMembers.value.find((x) => x.id === selectedValues[0]);
  editForm.value.orgMemberId = (m?.id as string) ?? "";
  editForm.value.orgMemberName = m?.name ?? "";
  showMemberPick.value = false;
}
const showEdit = computed({
  get: () => editTargets.value.length > 0,
  set: (v: boolean) => {
    if (!v) editTargets.value = [];
  },
});
function fillEditForm(s: Schedule) {
  editForm.value = {
    title: s.title,
    content: s.content ?? "",
    slotIds: s.slots?.map((x) => x.timeSlotId) ?? (s.timeSlotId ? [s.timeSlotId] : []),
    workTemplateId: s.workTemplateId ?? "",
    pointTemplateId: s.pointTemplateId ?? "",
    failPointTemplateId: s.failPointTemplateId ?? "",
    expireTime: s.expireTime ?? "",
    orgMemberId: s.orgMemberId ?? "",
    orgMemberName: s.orgMember?.name ?? "",
  };
  pickField.value = "";
}
function openEditSingle(s: Schedule) {
  editTargets.value = [s];
  fillEditForm(s);
}
function openBatchEdit() {
  if (!batch.value) return;
  if (!batch.value.pendingRows.length) return showToast("没有进行中的成员日程可编辑");
  editTargets.value = batch.value.pendingRows.filter((r) => r.active);
  fillEditForm(editTargets.value[0]);
  showBatch.value = false;
}
/** 列表卡片侧滑：编辑组信息 */
function openBatchEditFor(g: BatchGroup) {
  batch.value = g;
  openBatchEdit();
}
/** 列表卡片侧滑：恢复整组 */
function restoreGroup(g: BatchGroup) {
  doArchive(g.rows, true, undefined);
}
async function saveEdit() {
  if (!editTargets.value.length) return;
  if (!editForm.value.title.trim()) return showToast("请输入标题");
  const payload = {
    title: editForm.value.title.trim(),
    content: editForm.value.content.trim() || null,
    timeSlotIds: editForm.value.slotIds,
    workTemplateId: editForm.value.workTemplateId || null,
    pointTemplateId: editForm.value.pointTemplateId || null,
    failPointTemplateId: editForm.value.failPointTemplateId || null,
    expireTime: editForm.value.expireTime ? new Date(editForm.value.expireTime).toISOString() : null,
    // 换人仅单条编辑时生效（批量编辑目标不一，不适用）
    ...(editTargets.value.length === 1 && editForm.value.orgMemberId !== (editTargets.value[0].orgMemberId ?? "") && { orgMemberId: editForm.value.orgMemberId || null }),
  };
  saving.value = true;
  let okN = 0;
  const errs: string[] = [];
  try {
    for (const t of editTargets.value) {
      try {
        await orgApi.schedule.update(t.id, payload);
        okN++;
      } catch (e) {
        errs.push(`${t.orgMember?.name ?? "成员"}：${e instanceof Error ? e.message : "失败"}`);
      }
    }
    navigator.vibrate?.(15);
    showToast({ type: "success", message: `已更新 ${okN}/${editTargets.value.length}${errs.length ? `（${errs.length} 条跳过）` : ""}` });
    editTargets.value = [];
    loadPage();
  } finally {
    saving.value = false;
  }
}

/* ---------- 归档（必填原因）/ 恢复（单条 / 批量） ---------- */
const archiveTargets = ref<Schedule[]>([]);
const archiveReason = ref("");
const showArchive = computed({
  get: () => archiveTargets.value.length > 0,
  set: (v: boolean) => {
    if (!v) archiveTargets.value = [];
  },
});
const archiveNames = computed(() => {
  const t = archiveTargets.value;
  if (!t.length) return "";
  if (t.length === 1) return t[0].title + (t[0].orgMember?.name ? ` · ${t[0].orgMember.name}` : "");
  return `${t[0].title} 等 ${t.length} 条`;
});
function archiveSchedule(s: Schedule) {
  if (!s.active) {
    doArchive([s], true, undefined);
    return;
  }
  archiveTargets.value = [s];
  archiveReason.value = "";
}
function archiveGroupAll(g: BatchGroup) {
  if (!g.activeRows.length) return showToast("没有在用日程");
  archiveTargets.value = g.activeRows;
  archiveReason.value = "";
  showBatch.value = false;
}
function removeSelectedMembers() {
  if (!selActive.value.length) return showToast("请先勾选要移除的成员");
  showConfirmDialog({
    title: "移除成员",
    message: `将归档所选 ${selActive.value.length} 名成员的日程，成员端不再可见。确定？`,
  })
    .then(() => {
      archiveTargets.value = selActive.value;
      archiveReason.value = "";
    })
    .catch(() => {});
}
async function doArchive(targets: Schedule[], activeState: boolean, reason?: string) {
  let okN = 0;
  const errs: string[] = [];
  for (const t of targets) {
    try {
      await orgApi.schedule.archive(t.id, activeState, activeState ? undefined : reason);
      okN++;
    } catch (e) {
      errs.push(`${t.orgMember?.name ?? t.title}：${e instanceof Error ? e.message : "失败"}`);
    }
  }
  navigator.vibrate?.(15);
  showToast({ type: "success", message: activeState ? `已恢复 ${okN} 条` : `已归档 ${okN}/${targets.length}${errs.length ? `（${errs.length} 条失败）` : ""}` });
  archiveTargets.value = [];
  // 从批次弹层内操作时同步刷新批次数据，避免弹层内成员状态陈旧
  if (batch.value) await reloadKeepBatch();
  else loadPage();
}
function confirmArchive() {
  const targets = archiveTargets.value;
  if (!targets.length) return;
  const reason = archiveReason.value.trim();
  if (!reason) return showToast("归档必须填写归档原因");
  doArchive(targets, false, reason);
}

/* ---------- 结评（单条 / 批量：对勾选的进行中成员；支持驳回 / 时段结评） ---------- */
const reviewTargets = ref<Schedule[]>([]);
const reviewForm = ref({
  targetType: "done" as "done" | "failed" | "reject",
  point: undefined as number | undefined,
  content: "",
  /** 结评时段（多时段日程可选：本次覆盖哪些时段，各记一条状态事件） */
  slotIds: [] as string[],
});
/** 业务发生日期（选填；空 = 提交日） */
const reviewLogDate = ref("");
const showReviewCal = ref(false);
const reviewCalMin = new Date(new Date().getFullYear() - 5, 0, 1);
const reviewCalMax = new Date(new Date().getFullYear() + 1, 11, 31);
function onReviewDateConfirm(d: Date | Date[]) {
  const x = d as Date;
  reviewLogDate.value = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  showReviewCal.value = false;
}
const showReview = computed({
  get: () => reviewTargets.value.length > 0,
  set: (v: boolean) => {
    if (!v) reviewTargets.value = [];
  },
});
const reviewTitle = computed(() => {
  const t = reviewTargets.value;
  if (!t.length) return "";
  if (t.length === 1) return `直接结评 · ${t[0].title}${t[0].orgMember?.name ? ` · ${t[0].orgMember.name}` : ""}`;
  return `批量结评 · ${t.length} 名成员`;
});
/** 所选成员的时段并集（按 timeSlotId 去重）：同一时段在每个成员日程里是独立记录，不去重会把「3人×3时段」展开成 9 个重复时段 */
function timeSlotUnion(rows: Schedule[]): ScheduleSlotInfo[] {
  const map = new Map<string, ScheduleSlotInfo>();
  for (const r of rows) for (const s of r.slots ?? []) if (!map.has(s.timeSlotId)) map.set(s.timeSlotId, s);
  return [...map.values()];
}
/** 结评可选时段：单条 = 该日程的时段；批量 = 所选成员时段并集（按时段去重） */
const reviewSlots = computed<ScheduleSlotInfo[]>(() => {
  const rows = reviewTargets.value;
  if (!rows.length) return [];
  return timeSlotUnion(rows);
});
const reviewAllPicked = computed(() => reviewSlots.value.length > 0 && reviewForm.value.slotIds.length === reviewSlots.value.length);
function toggleReviewSlot(id: string) {
  const ids = reviewForm.value.slotIds;
  reviewForm.value.slotIds = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
  navigator.vibrate?.(8);
}
function toggleReviewSlotsAll() {
  reviewForm.value.slotIds = reviewAllPicked.value ? [] : reviewSlots.value.map((s) => s.id);
}
/** 是否可驳回：单条且有受理中的申请 */
const canReject = computed(() => reviewTargets.value.length === 1 && !!reviewTargets.value[0].openRequestId);
function openReviewSingle(s: Schedule) {
  reviewTargets.value = [s];
  // 默认全选时段（存 timeSlotId，提交时逐成员映射到各自的时段记录）：多时段日程按时段结评，每个时段各记一条状态记录并独立发分
  reviewForm.value = { targetType: "done", point: undefined, content: "", slotIds: [...new Set((s.slots ?? []).map((x) => x.timeSlotId))] };
  reviewLogDate.value = "";
}
function openBatchReview() {
  if (!selPending.value.length) return showToast("请先勾选进行中的成员");
  reviewTargets.value = selPending.value;
  reviewForm.value = { targetType: "done", point: undefined, content: "", slotIds: timeSlotUnion(selPending.value).map((s) => s.timeSlotId) };
  reviewLogDate.value = "";
  showBatch.value = false;
}
async function doReview() {
  const targets = reviewTargets.value;
  if (!targets.length) return;
  // 直接完成/标记失败必填原因（驳回走申请流程，保持可空默认「驳回」）
  if (reviewForm.value.targetType !== "reject" && !reviewForm.value.content.trim()) return showToast("请填写结评原因");
  if (reviewForm.value.targetType !== "reject" && reviewForm.value.point != null) {
    // 与后端一致：分值必须是非 0 整数；留空按各成员模板默认分（批量时逐成员按其模板范围校验，超限跳过并提示）
    const p = reviewForm.value.point;
    if (!Number.isFinite(p) || p === 0) return showToast("调整分值需为非 0 数字，或留空按模板默认分");
  }
  saving.value = true;
  let okN = 0;
  const errs: string[] = [];
  try {
    if (reviewForm.value.targetType === "reject") {
      // 驳回：走申请驳回，保持受理中，成员可重新提交；日程状态/积分不变
      const rid = targets[0].openRequestId;
      if (!rid) {
        saving.value = false;
        return showToast("找不到受理中的申请，无法驳回");
      }
      try {
        await orgApi.scheduleRequest.review(rid, { result: "failed", content: reviewForm.value.content.trim() || "驳回" });
        navigator.vibrate?.(20);
        showToast({ type: "success", message: "已驳回，申请保持受理中，成员可补充后重新提交" });
        reviewTargets.value = [];
        if (batch.value) await reloadKeepBatch();
        else loadPage();
      } catch (e) {
        showToast(e instanceof Error ? e.message : "驳回失败");
      }
      return;
    }
    const multiSlot = reviewSlots.value.length > 1;
    if (multiSlot && !reviewForm.value.slotIds.length) return showToast("请至少勾选一个结评时段");
    // 逐成员构造结评时段：勾选的是时段模板 id（timeSlotId），映射到该成员自己的时段记录 id（后端校验时段必须属于该日程）。
    // 该成员没有所选时段时跳过（不回退全部时段，避免误结评用户未勾选的时段）。
    // 多时段日程一律按时段结评：每个时段各记一条状态记录并独立发分，全部时段处理后日程自动完成；
    // 整条结评不会标记时段发放，会留下时段“未发放”的残留状态
    const buildBody = (t: Schedule) => {
      let timeSlotIds: string[] | undefined;
      if (multiSlot) {
        const own = (t.slots ?? []).filter((s) => reviewForm.value.slotIds.includes(s.timeSlotId)).map((s) => s.id);
        if (!own.length) return null;
        timeSlotIds = own;
      }
      return {
        targetType: reviewForm.value.targetType as "done" | "failed",
        point: reviewForm.value.point ?? undefined,
        content: reviewForm.value.content.trim(),
        ...(reviewLogDate.value && { logDate: reviewLogDate.value }),
        ...(timeSlotIds?.length && { timeSlotIds }),
      };
    };
    for (const t of targets) {
      const body = buildBody(t);
      if (!body) {
        errs.push(`${t.orgMember?.name ?? "成员"}：无所选结评时段，已跳过`);
        continue;
      }
      try {
        await orgApi.schedule.review(t.id, body);
        okN++;
      } catch (e) {
        errs.push(`${t.orgMember?.name ?? "成员"}：${e instanceof Error ? e.message : "失败"}`);
      }
    }
    navigator.vibrate?.(20);
    showToast({ type: "success", message: okN ? `已结评 ${okN}/${targets.length}${errs.length ? `（${errs.length} 条失败）` : ""}` : errs[0] || "结评失败" });
    reviewTargets.value = [];
    if (batch.value) await reloadKeepBatch();
    else loadPage();
  } finally {
    saving.value = false;
  }
}

/* ---------- 直接完成（不结评）：整组待完成成员直接标记完成，不发分、不产生任何积分流水 ---------- */
const showDoneNoPoint = ref(false);
usePopupBack(showDoneNoPoint);
const doneNoPointTargets = ref<Schedule[]>([]);
const doneNoPointForm = ref({ content: "" });
const doneNoPointBusy = ref(false);
/** 附件（选填）：同批次日程复用同一组暂存附件，后端转正挂到各日程的直审申请事件 */
const doneNoPointFiles = ref<{ file?: File; content?: string; status?: string; message?: string }[]>([]);
const doneNoPointUploaded = new Map<object, string>();
const doneNoPointLimits = reactive({ maxSizeMb: 5, maxCount: 5 });
systemApi.uploadLimits().then((d) => Object.assign(doneNoPointLimits, d)).catch(() => {});

function openDoneNoPoint() {
  if (!batch.value) return;
  const rows = batch.value.rows.filter((r) => r.status === "pending" && r.active);
  if (!rows.length) return showToast("没有进行中的成员日程");
  doneNoPointTargets.value = rows;
  doneNoPointForm.value = { content: "" };
  doneNoPointFiles.value = [];
  doneNoPointUploaded.clear();
  showBatch.value = false;
  showDoneNoPoint.value = true;
}

/** 客户端计算文件 SHA-256（秒传：同组织同用户同 hash 直接复用暂存件） */
async function doneNoPointHash(f: File): Promise<string | null> {
  try {
    const buf = await f.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", buf);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

async function doneNoPointUploadItem(it: { file?: File }, f: File) {
  const box = it as { status?: string; message?: string };
  const kb = (n: number) => (n / 1024).toFixed(n < 1024 * 1024 ? 0 : 1);
  box.status = "uploading";
  box.message = "准备上传…";
  try {
    const hash = await doneNoPointHash(f);
    const r = await uploadAttachment(ctx.orgId!, f, (loaded, total) => {
      box.message = `${kb(loaded)}KB / ${kb(total)}KB`;
    }, hash ?? undefined);
    doneNoPointUploaded.set(it, r.id);
    box.status = "done";
    box.message = "";
  } catch (e) {
    box.status = "failed";
    box.message = e instanceof Error ? "重试" : "上传失败";
    showToast(e instanceof Error ? e.message : "附件上传失败");
  }
}

async function doneNoPointAfterRead(items: { file?: File } | { file?: File }[]) {
  const arr = Array.isArray(items) ? items : [items];
  for (const it of arr) {
    const f = it.file;
    if (!f || !ctx.orgId) continue;
    await doneNoPointUploadItem(it, f);
  }
}

function doneNoPointOnItemDelete(item: { file?: File }) {
  const it = doneNoPointFiles.value.find((x) => x.file === item.file);
  if (it) {
    const id = doneNoPointUploaded.get(it);
    if (id) {
      doneNoPointUploaded.delete(it);
      deleteStagingAttachment(id).catch(() => {});
    }
  }
}

function doneNoPointClickPreview(item: { file?: File; status?: string }) {
  if (item.status === "failed" && item.file) {
    const it = doneNoPointFiles.value.find((x) => x.file === item.file);
    if (it) doneNoPointUploadItem(it, item.file);
  }
}

async function submitDoneNoPoint() {
  const reason = doneNoPointForm.value.content.trim();
  if (!reason) return showToast("请填写完成原因");
  if (doneNoPointFiles.value.some((f) => f.status === "uploading")) return showToast("附件上传中，请稍候");
  const attIds = [...new Set(doneNoPointFiles.value.map((f) => doneNoPointUploaded.get(f)).filter(Boolean))] as string[];
  const targets = doneNoPointTargets.value;
  doneNoPointBusy.value = true;
  let okN = 0;
  const errs: string[] = [];
  try {
    for (const t of targets) {
      try {
        await orgApi.schedule.review(t.id, { targetType: "done", noPoint: true, content: reason, ...(attIds.length && { attachmentIds: attIds }) });
        okN++;
      } catch (e) {
        errs.push(`${t.orgMember?.name ?? "成员"}：${e instanceof Error ? e.message : "失败"}`);
      }
    }
    navigator.vibrate?.(20);
    showToast({ type: "success", message: `已直接完成 ${okN}/${targets.length}${errs.length ? `（${errs.length} 条失败）` : ""}，未产生积分流水` });
    showDoneNoPoint.value = false;
    if (batch.value) await reloadKeepBatch();
    else loadPage();
  } finally {
    doneNoPointBusy.value = false;
  }
}

/* ---------- 批量代提交（代打卡）：对勾选的进行中成员，按所选时段逐条代提交申请 ---------- */
const showProxyBatch = ref(false);
const proxyBatchRunning = ref(false);
const proxyBatchProgress = ref(0);
const proxyBatchTargets = ref<Schedule[]>([]);
const proxyBatchSlots = ref<ScheduleSlotInfo[]>([]);
const proxyBatchForm = ref({
  targetType: "done" as "done" | "failed",
  slotIds: [] as string[],
  title: "",
  content: "",
  point: undefined as number | undefined,
});
/** 模板提示以代表行为准（逐成员覆盖模板时以各自行模板为准，超限将报错跳过） */
const proxyBatchTpl = computed(() => {
  const rep = batch.value?.rep;
  if (!rep) return null;
  return (proxyBatchForm.value.targetType === "done" ? rep.pointTemplate : rep.failPointTemplate) ?? null;
});
const proxyBatchFixedTpl = computed(() => !!proxyBatchTpl.value && proxyBatchTpl.value.minPoint == null && proxyBatchTpl.value.maxPoint == null);
const proxyBatchAllowPoint = computed(() => !!proxyBatchTpl.value && !proxyBatchFixedTpl.value);
function switchProxyBatchType(t: "done" | "failed") {
  proxyBatchForm.value.targetType = t;
  proxyBatchForm.value.point = undefined;
}
function toggleProxyBatchSlot(id: string) {
  const ids = proxyBatchForm.value.slotIds;
  proxyBatchForm.value.slotIds = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
  navigator.vibrate?.(8);
}
function toggleProxyBatchSlotsAll() {
  proxyBatchForm.value.slotIds = proxyBatchForm.value.slotIds.length === proxyBatchSlots.value.length ? [] : proxyBatchSlots.value.map((s) => s.timeSlotId);
}
function openBatchProxy() {
  if (!selPending.value.length) return showToast("请先勾选进行中的成员");
  proxyBatchTargets.value = selPending.value;
  proxyBatchSlots.value = timeSlotUnion(selPending.value);
  proxyBatchForm.value = { targetType: "done", slotIds: proxyBatchSlots.value.map((s) => s.timeSlotId), title: "", content: "", point: undefined };
  showBatch.value = false;
  showProxyBatch.value = true;
}
/** 某成员某时段（按时段模板 id 匹配该成员自己的时段记录）是否不可代提交：已发放 / 已有待审申请 / 无此时段 */
function proxyBatchSkipReason(row: Schedule, timeSlotId: string): string | null {
  const slot = (row.slots ?? []).find((s) => s.timeSlotId === timeSlotId);
  if (!slot) return "无此时段";
  if (proxyBatchForm.value.targetType === "done" && slot.rewardIssuedAt) return "已发奖励";
  if (proxyBatchForm.value.targetType === "failed" && slot.punishIssuedAt) return "已发负奖励";
  if ((row.pendingSlotIds ?? []).includes(slot.id)) return "审核中";
  return null;
}
const proxyBatchJobCount = computed(() => proxyBatchTargets.value.length * proxyBatchForm.value.slotIds.length);
async function doProxyBatch() {
  const f = proxyBatchForm.value;
  if (!proxyBatchTargets.value.length) return;
  if (!f.slotIds.length) return showToast("请至少选择一个时段");
  if (f.point != null && (!Number.isFinite(f.point) || f.point === 0)) return showToast("期望分值需为非 0 数字，或留空按模板默认分");
  if (proxyBatchAllowPoint.value && f.point != null && proxyBatchTpl.value) {
    const { minPoint, maxPoint } = proxyBatchTpl.value;
    if ((minPoint != null && f.point < minPoint) || (maxPoint != null && f.point > maxPoint))
      return showToast(`期望分值需在 ${minPoint ?? "无下限"}~${maxPoint ?? "无上限"} 分内`);
  }
  const jobs: { row: Schedule; slot: ScheduleSlotInfo }[] = [];
  const skips: string[] = [];
  for (const row of proxyBatchTargets.value) {
    for (const tsid of f.slotIds) {
      const tpl = proxyBatchSlots.value.find((s) => s.timeSlotId === tsid);
      if (!tpl) continue;
      const reason = proxyBatchSkipReason(row, tsid);
      if (reason) skips.push(`${row.orgMember?.name ?? "—"}·${tpl.timeSlot?.name ?? "时段"}：${reason}`);
      // 勾选的是时段模板 id：落到该成员自己的时段记录上提交（后端按 scheduleSlotId 校验授权/状态/时段占用）
      else jobs.push({ row, slot: (row.slots ?? []).find((s) => s.timeSlotId === tsid)! });
    }
  }
  if (!jobs.length) {
    showToast(skips.length ? `无可提交项：${skips.slice(0, 3).join("；")}${skips.length > 3 ? "等" : ""}` : "无可提交项");
    return;
  }
  proxyBatchRunning.value = true;
  proxyBatchProgress.value = 0;
  const errs: string[] = [];
  let okN = 0;
  // 小并发逐条提交（每条 = 一次申请落库 + 审计 + 通知），并发过高易触发后端事务排队
  const CONCURRENCY = 3;
  let cursor = 0;
  const worker = async () => {
    while (cursor < jobs.length) {
      const job = jobs[cursor++];
      try {
        await orgApi.mySchedule.submit(job.row.id, {
          targetType: f.targetType,
          scheduleSlotId: job.slot.id,
          title: f.title.trim() || undefined,
          content: f.content.trim() || undefined,
          ...(f.point != null && !proxyBatchFixedTpl.value && { point: f.point }),
        });
        okN++;
      } catch (e) {
        errs.push(`${job.row.orgMember?.name ?? "—"}·${job.slot.timeSlot?.name ?? "时段"}：${e instanceof Error ? e.message : "失败"}`);
      }
      proxyBatchProgress.value = okN + errs.length;
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, () => worker()));
    navigator.vibrate?.(20);
    const summary = `成功 ${okN} · 失败 ${errs.length}${skips.length ? ` · 跳过 ${skips.length}` : ""}`;
    if (errs.length || skips.length) {
      const detail = [...errs, ...skips].slice(0, 6).join("；");
      showConfirmDialog({
        title: "批量代提交完成",
        message: `${summary}${detail ? `。${detail}${errs.length + skips.length > 6 ? "…" : ""}` : ""}`,
        showCancelButton: false,
      }).catch(() => {});
    } else {
      showToast({ type: "success", message: `已提交 ${okN} 条申请，待审核` });
    }
    showProxyBatch.value = false;
    await reloadKeepBatch();
    showBatch.value = true;
  } finally {
    proxyBatchRunning.value = false;
  }
}

/* ---------- 动态添加成员（并入既有组日程） ---------- */
const addBatch = ref<BatchGroup | null>(null);
const addPool = ref<PoolItem[]>([]);
const showAdd = computed({
  get: () => !!addBatch.value,
  set: (v: boolean) => {
    if (!v) addBatch.value = null;
  },
});
const addExistingIds = computed(() => new Set((addBatch.value?.rows ?? []).map((r) => r.orgMemberId)));
function openAddMembers() {
  if (!batch.value) return;
  addBatch.value = batch.value;
  addPool.value = [];
  showBatch.value = false;
}
async function confirmAdd() {
  const g = addBatch.value;
  if (!g) return;
  const rep = g.rep;
  const newIds = [...new Set(addPool.value.filter((p) => p.kind === "member" && p.orgMemberId).map((p) => p.orgMemberId!))].filter(
    (id) => !addExistingIds.value.has(id)
  );
  if (!newIds.length) return showToast("没有新增成员（已在组内）");
  const overrides = poolOverrides(addPool.value);
  saving.value = true;
  try {
    // 单条日程没有批次：先生成批次并写回现有行，使新旧成员归为同一组
    let bid = g.batchId;
    if (!bid) {
      bid = crypto.randomUUID();
      await orgApi.schedule.update(rep.id, { batchId: bid });
    }
    // 新增成员继承本批次的代打卡授权（取代表行详情；无则不传）
    let inheritedProxy: string[] | undefined;
    try {
      const d = await orgApi.schedule.detail(rep.id);
      if (d.proxySubmitters?.length) inheritedProxy = d.proxySubmitters.map((p) => p.orgMemberId);
    } catch {
      /* 拉不到授权则不继承 */
    }
    await orgApi.schedule.create({
      orgId: ctx.orgId!,
      title: rep.title,
      content: rep.content || undefined,
      timeSlotIds: rep.slots?.length ? rep.slots.map((x) => x.timeSlotId) : rep.timeSlotId ? [rep.timeSlotId] : [],
      orgMemberIds: newIds,
      batchId: bid,
      ...(Object.keys(overrides).length && { memberOverrides: overrides }),
      ...(inheritedProxy?.length && { proxyMemberIds: inheritedProxy }),
      ...(rep.workTemplateId && { workTemplateId: rep.workTemplateId }),
      ...(rep.pointTemplateId && { pointTemplateId: rep.pointTemplateId }),
      ...(rep.failPointTemplateId && { failPointTemplateId: rep.failPointTemplateId }),
      ...(rep.expireTime && { expireTime: rep.expireTime }),
    });
    navigator.vibrate?.(15);
    showToast({ type: "success", message: `已添加 ${newIds.length} 名成员` });
    addBatch.value = null;
    await reloadKeepBatch();
    showBatch.value = true;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "添加失败");
  } finally {
    saving.value = false;
  }
}

/* 日程详情已拆分至独立页面 ScheduleManageDetailView（schedule-manage/:id） */
const EVT_TEXT: Record<string, string> = { create: "创建", edit: "编辑", status: "状态变更", task: "定时触发" };
const operatorLabel = (ev: ScheduleEvent) => `${ev.operatorName ?? "系统"}${ev.operatorUserId ? " #" + ev.operatorUserId.slice(-4) : ""}`;
const EV_STATUS_TEXT: Record<string, string> = { done: "已完成", failed: "未完成", error: "异常", pending: "进行中" };

/** 日程详情改为独立路由页（取代原叠层弹窗：弹窗套弹窗导致“无法退出”且操作混乱） */
function goDetail(s: Schedule) {
  router.push(`/schedule-manage/${s.id}`);
}

/* 组日程完整事件时间线：并行拉取全部成员详情后合并（分批并发，避免请求数过大） */
interface AllEventItem {
  memberName: string;
  status: string;
  ev: ScheduleEvent;
  /** edit 事件的前驱事件（字段 diff 基准） */
  prev?: ScheduleEvent;
}
const allEventsShow = ref(false);
/* 弹层返回拦截：侧滑/浏览器返回只关当前弹层（guardStack 支持嵌套 LIFO；须在全部声明后调用，避免 TDZ 运行时错误） */
usePopupBack(showBatch);
usePopupBack(showForm);
usePopupBack(showProxyPick);
usePopupBack(showMemberPick);
usePopupBack(showEdit);
usePopupBack(showArchive);
usePopupBack(showReview);
usePopupBack(showAdd);
usePopupBack(showProxyBatch);
usePopupBack(allEventsShow);
const allEventsLoading = ref(false);
const allEventsProgress = ref(0);
const allEventsTotal = ref(0);
const allEventsList = ref<AllEventItem[]>([]);
const ALL_EVENTS_CONCURRENCY = 6;

async function openAllEvents() {
  if (!batch.value) return;
  allEventsShow.value = true;
  allEventsLoading.value = true;
  allEventsList.value = [];
  allEventsProgress.value = 0;
  allEventsTotal.value = batch.value.rows.length;
  const collected: AllEventItem[] = [];
  const rows = [...batch.value.rows];
  try {
    for (let i = 0; i < rows.length; i += ALL_EVENTS_CONCURRENCY) {
      const chunk = rows.slice(i, i + ALL_EVENTS_CONCURRENCY);
      const results = await Promise.allSettled(chunk.map((r) => orgApi.schedule.detail(r.id)));
      results.forEach((res, j) => {
        const r = chunk[j];
        if (res.status === "fulfilled") {
          const d = res.value;
          const evs = [...(d.events ?? [])].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
          for (const ev of evs) {
            let prev: ScheduleEvent | undefined;
            if (ev.type === "edit") {
              const idx = evs.indexOf(ev);
              for (let k = idx - 1; k >= 0; k--) if (["create", "edit", "task"].includes(evs[k].type)) { prev = evs[k]; break; }
            }
            collected.push({ memberName: d.orgMember?.name ?? r.orgMember?.name ?? "—", status: d.status, ev, prev });
          }
        }
      });
      allEventsProgress.value = Math.min(i + ALL_EVENTS_CONCURRENCY, rows.length);
    }
    collected.sort((a, b) => new Date(b.ev.createdAt).getTime() - new Date(a.ev.createdAt).getTime());
    allEventsList.value = collected;
  } finally {
    allEventsLoading.value = false;
  }
}

onMounted(async () => {
  hadCache.value = hydrateObj<Schedule[]>(`smg:${ctx.orgId}`, (d) => {
    list.value = d;
    total.value = d.length;
    finished.value = true;
  });
  await loadBase();
  loadPage();
  // 从「我的日程」页跳转创建（?create=1）：基础数据就绪后自动弹出新建面板
  if (route.query.create === "1") {
    router.replace({ query: {} });
    openCreate();
  }
});
</script>

<template>
  <div class="sm-page">
    <van-nav-bar title="日程管理" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack" />
    <van-search v-model="q" placeholder="搜索日程标题/备注" @update:model-value="onSearch" />
    <div class="filter-row">
      <span class="switch-label">{{ active ? "在用日程" : "已归档" }}</span>
      <van-switch v-model="active" size="20px" @change="() => loadPage()" />
      <van-dropdown-menu class="status-menu">
        <van-dropdown-item v-model="status" :options="statusOptions" @change="() => loadPage()" />
        <van-dropdown-item v-model="expired" :options="expiredOptions" @change="() => loadPage()" />
      </van-dropdown-menu>
    </div>

    <van-pull-refresh v-model="refreshing" @refresh="() => { navigator.vibrate?.(10); void withRefresh(refreshing, () => loadPage()); }">
      <div v-if="loading && !list.length" class="sk-skeleton" aria-hidden="true">
      <div v-for="n in 5" :key="n" class="sk-row">
        <div class="sk-block round" style="width: 40px; height: 40px; flex-shrink: 0" />
        <div style="flex: 1">
          <div class="sk-block" style="height: 14px; width: 50%; margin-bottom: 8px" />
          <div class="sk-block" style="height: 12px; width: 80%" />
        </div>
      </div>
    </div>
    <van-list v-show="!loading || list.length" v-model:loading="loading" :finished="finished" finished-text="没有更多了" @update:loading="(v: boolean) => v && !refreshing && loadPage()">
        <template v-for="g in groups" :key="g.key">
          <!-- 单条日程（无批次） -->
          <van-swipe-cell v-if="!isBatch(g)">
            <div class="m-card sch-row" @click="goDetail(g.rows[0])">
              <div class="sch-top">
                <span class="sch-title">{{ g.title }}</span>
                <van-tag :type="g.rows[0].status === 'done' ? 'success' : g.rows[0].status === 'failed' ? 'danger' : g.rows[0].status === 'error' ? 'warning' : 'primary'">{{ STATUS_TEXT[g.rows[0].status] ?? g.rows[0].status }}</van-tag>
                <van-tag v-if="g.rows[0].openAwaiting" type="warning">待审核</van-tag>
                <van-tag v-else-if="g.rows[0].openRejected" type="danger">被驳回</van-tag>
              </div>
              <div class="sch-meta">
                <span>{{ g.rows[0].orgMember?.name ?? "—" }}</span>
                <span class="dot">·</span>
                <span>{{ g.slotNames.length }} 个时段：{{ g.slotNames.join("、") || "无" }}</span>
                <span v-if="g.requests" class="dot">·</span>
                <span v-if="g.requests" class="pending-count">{{ g.requests }} 条申请</span>
                <span v-if="g.rows[0].expireTime" class="dot">·</span>
                <span v-if="g.rows[0].expireTime">{{ fmtDateTime(g.rows[0].expireTime) }} 截止</span>
              </div>
              <div v-if="isExpanded(g.key) && (tplName(g.rep.pointTemplateId) || workName(g.rep.workTemplateId))" class="sch-meta">
                <span v-if="tplName(g.rep.pointTemplateId)">奖励：{{ tplName(g.rep.pointTemplateId) }}</span>
                <span v-if="tplName(g.rep.failPointTemplateId)" class="dot">·</span>
                <span v-if="tplName(g.rep.failPointTemplateId)">失败：{{ tplName(g.rep.failPointTemplateId) }}</span>
                <span v-if="workName(g.rep.workTemplateId)" class="dot">·</span>
                <span v-if="workName(g.rep.workTemplateId)">工作：{{ workName(g.rep.workTemplateId) }}</span>
              </div>
              <div class="sch-more" @click.stop="toggleExpanded(g.key)">
                {{ isExpanded(g.key) ? "收起" : "展开详情" }}<van-icon :name="isExpanded(g.key) ? 'arrow-up' : 'arrow-down'" />
              </div>
            </div>
            <template #right>
              <van-button square type="primary" text="编辑" class="sq" :disabled="g.rows[0].status !== 'pending'" @click="openEditSingle(g.rows[0])" />
              <van-button square type="warning" text="结评" class="sq" :disabled="g.rows[0].status !== 'pending'" @click="openReviewSingle(g.rows[0])" />
              <van-button square :type="g.rows[0].active ? 'danger' : 'success'" :text="g.rows[0].active ? '归档' : '恢复'" class="sq" @click="archiveSchedule(g.rows[0])" />
            </template>
          </van-swipe-cell>

          <!-- 组日程（批次聚合卡片） -->
          <van-swipe-cell v-else>
            <div class="m-card sch-row batch-card" @click="openBatch(g)">
              <div class="sch-top">
                <span class="sch-title">{{ g.title }}</span>
                <van-tag :type="groupTag(g).type">{{ groupTag(g).text }}</van-tag>
                <van-tag v-if="g.requests" type="warning" plain>{{ g.requests }} 条申请</van-tag>
              </div>
              <div class="sch-meta">
                <span>{{ g.total }} 名成员</span>
                <span class="dot">·</span>
                <span>已完成 {{ g.done }}</span>
                <span class="dot">·</span>
                <span>失败 {{ g.failed }}</span>
                <span class="dot">·</span>
                <span>待完成 {{ g.pending }}</span>
                <template v-if="g.overdue">
                  <span class="dot">·</span>
                  <span class="overdue-text">超期 {{ g.overdue }}</span>
                </template>
              </div>
              <van-progress :percentage="Math.round(((g.done + g.failed) / g.total) * 100)" stroke-width="4" track-color="#eef0f3" class="batch-progress" />
              <div class="sch-meta">
                <span>时段：{{ g.slotNames.join("、") || "无" }}</span>
              </div>
              <div v-if="isExpanded(g.key) && (tplName(g.rep.pointTemplateId) || tplName(g.rep.failPointTemplateId) || workName(g.rep.workTemplateId))" class="sch-meta">
                <span v-if="tplName(g.rep.pointTemplateId)">奖励：{{ tplName(g.rep.pointTemplateId) }}</span>
                <span v-if="tplName(g.rep.failPointTemplateId)" class="dot">·</span>
                <span v-if="tplName(g.rep.failPointTemplateId)">失败：{{ tplName(g.rep.failPointTemplateId) }}</span>
                <span v-if="workName(g.rep.workTemplateId)" class="dot">·</span>
                <span v-if="workName(g.rep.workTemplateId)">工作：{{ workName(g.rep.workTemplateId) }}</span>
              </div>
              <template v-if="isExpanded(g.key)">
                <div class="sch-meta">
                  <span v-if="g.expireTime">{{ fmtDateTime(g.expireTime) }} 截止</span>
                  <span v-if="g.expireTime" class="dot">·</span>
                  <span>创建于 {{ fmtDateTime(g.createdAt) }}</span>
                </div>
              </template>
              <div class="sch-more" @click.stop="toggleExpanded(g.key)">
                {{ isExpanded(g.key) ? "收起" : "展开详情" }}<van-icon :name="isExpanded(g.key) ? 'arrow-up' : 'arrow-down'" />
              </div>
            </div>
            <template #right>
              <van-button square type="primary" text="编辑信息" class="sq sq-wide" :disabled="!g.anyPending" @click="openBatchEditFor(g)" />
              <van-button square :type="g.allArchived ? 'success' : 'danger'" :text="g.allArchived ? '恢复' : '归档'" class="sq sq-wide" @click="g.allArchived ? restoreGroup(g) : archiveGroupAll(g)" />
            </template>
          </van-swipe-cell>
        </template>
        <van-empty v-if="finished && !groups.length" :description="active ? '暂无日程' : '暂无归档日程'" />
      </van-list>
    </van-pull-refresh>

    <van-floating-bubble axis="y" icon="plus" @click="openCreate" />

    <!-- 组日程详情：成员列表 + 批量处理 -->
    <van-popup :show="showBatch" position="bottom" round :style="{ height: '92vh' }" @update:show="(v: boolean) => !v && (showBatch = false)">
      <template v-if="batch">
        <div class="popup-title popup-title-row">
          <span>{{ batch.title }} · {{ batch.total }} 名成员</span>
          <van-icon name="cross" size="20" color="#c8c9cc" @click="showBatch = false" />
        </div>
        <div class="form-scroll">
          <van-cell-group inset>
            <van-cell title="进度" :value="`已完成 ${batch.done} · 失败 ${batch.failed} · 待完成 ${batch.pending}`" />
            <van-cell v-if="batch.overdue" title="超期" :value="`${batch.overdue} 名成员已过截止时间`" />
            <van-cell v-if="batch.content" title="说明" :label="batch.content" />
            <van-cell title="时段" :value="batch.slotNames.join('、') || '无'" />
            <van-cell v-if="batchSlotStats.length > 1" title="时段发放进度" :label="batchSlotStats.map((s) => `${s.name}：${s.issued}/${s.total} 已发放`).join('；')" />
            <van-cell title="工作模板" :value="workName(batch.rep.workTemplateId) || '不指定'" />
            <van-cell title="奖励模板" :value="tplName(batch.rep.pointTemplateId) || '不指定'" />
            <van-cell title="失败模板" :value="tplName(batch.rep.failPointTemplateId) || '不指定'" />
            <van-cell v-if="batch.expireTime" title="截止" :value="fmtDateTime(batch.expireTime)" />
          </van-cell-group>

          <div class="member-ops">
            <van-button size="small" round icon="plus" type="primary" plain @click="openAddMembers">添加成员</van-button>
            <van-button size="small" round icon="edit" plain :disabled="!batch.anyPending" @click="openBatchEdit">编辑信息</van-button>
            <van-button size="small" round icon="warning-o" type="danger" plain :disabled="!batch.activeRows.length" @click="archiveGroupAll(batch)">归档全部</van-button>
            <van-button size="small" round icon="orders-o" plain :loading="allEventsLoading" @click="openAllEvents">完整事件</van-button>
          </div>

          <div class="form-sec member-sec">
            <span>成员列表（点击行查看详情，可结评 / 编辑 / 归档）</span>
            <span class="sel-ctrl" @click="toggleAll">
              <van-icon :name="allChecked ? 'checked' : 'circle'" :color="allChecked ? '#1989fa' : '#c8c9cc'" size="18" />
              {{ allChecked ? "取消全选" : "全选" }}
            </span>
          </div>

          <div class="member-list">
            <div v-for="r in batch.rows" :key="r.id" class="member-row" :class="{ picked: selIds.includes(r.id), dim: !r.active }" @click="goDetail(r)">
              <van-icon
                :name="selIds.includes(r.id) ? 'checked' : 'circle'"
                :color="selIds.includes(r.id) ? '#1989fa' : '#c8c9cc'"
                size="20"
                @click.stop="toggleSel(r.id)"
              />
              <div class="member-main">
                <div class="member-name">
                  {{ r.orgMember?.name ?? "—" }}
                  <van-tag v-if="!r.active" type="default" plain size="medium">已移除</van-tag>
                </div>
                <div class="member-sub">
                  <van-tag :type="r.status === 'done' ? 'success' : r.status === 'failed' ? 'danger' : r.status === 'error' ? 'warning' : 'primary'" size="medium">{{ STATUS_TEXT[r.status] ?? r.status }}</van-tag>
                  <van-tag v-if="overdueRow(r)" type="danger" plain size="medium">已超期</van-tag>
                  <span v-if="r._count?.changeRequests" class="pending-count">{{ r._count.changeRequests }} 条申请</span>
                </div>
              </div>
              <van-icon name="arrow" color="#c8c9cc" size="14" />
            </div>
          </div>
          <div style="height: 12px" />
        </div>
        <div class="popup-foot safe-bottom col-foot">
          <div class="foot-row">
            <van-button round type="warning" :disabled="!selPending.length" @click="openBatchReview">批量结评（{{ selPending.length }}）</van-button>
            <van-button round type="primary" plain :disabled="!selPending.length" @click="openBatchProxy">批量代提交</van-button>
          </div>
          <div class="foot-row">
            <van-button round type="success" plain :disabled="!batch.anyPending" @click="openDoneNoPoint">直接完成（不结评）</van-button>
            <van-button round icon="delete-o" type="danger" plain :disabled="!selActive.length" @click="removeSelectedMembers">移除所选（{{ selActive.length }}）</van-button>
          </div>
        </div>
      </template>
    </van-popup>

    <!-- 直接完成（不结评）：待完成成员直接标记完成，不发分、不产生任何积分流水 -->
    <van-popup :show="showDoneNoPoint" position="bottom" round :style="{ height: '82vh' }" @update:show="(v: boolean) => !v && (showDoneNoPoint = false)">
      <div class="popup-title popup-title-row"><span>直接完成（不结评）</span><van-icon name="cross" size="20" color="#c8c9cc" @click="showDoneNoPoint = false" /></div>
      <div class="form-scroll">
        <van-cell-group inset>
          <van-cell title="将完成" :value="`${doneNoPointTargets.length} 名待完成成员`" />
          <van-cell title="积分" label="不按模板发放任何积分，不产生积分流水；状态记为已完成，原因与附件记入状态/申请记录，成员可见" />
        </van-cell-group>
        <div class="form-sec"><span>完成原因（必填，成员可见）</span></div>
        <van-cell-group inset>
          <van-field
            v-model="doneNoPointForm.content"
            type="textarea"
            rows="2"
            autosize
            maxlength="500"
            show-word-limit
            placeholder="请填写原因，如：值日已按时完成，无需发分"
          />
        </van-cell-group>
        <div class="form-sec"><span>附件（选填，最多 {{ Math.min(3, doneNoPointLimits.maxCount) }} 个，单个 ≤{{ doneNoPointLimits.maxSizeMb }}MB）</span></div>
        <van-cell-group inset>
          <div style="padding: 10px 16px">
            <van-uploader
              v-model="doneNoPointFiles"
              :max-count="Math.min(3, doneNoPointLimits.maxCount)"
              :max-size="doneNoPointLimits.maxSizeMb * 1024 * 1024"
              accept=""
              :deletable="true"
              delete-icon="clear"
              :after-read="doneNoPointAfterRead"
              @delete="doneNoPointOnItemDelete"
              @click-preview="doneNoPointClickPreview"
              @oversize="showToast(`单个附件不能超过 ${doneNoPointLimits.maxSizeMb}MB`)"
            />
            <div class="form-hint">选中后自动上传，全部传完即可提交；相同文件重复选择秒传；上传失败点缩略图重试</div>
          </div>
        </van-cell-group>
        <div style="height: 12px" />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button round type="success" block :loading="doneNoPointBusy" @click="submitDoneNoPoint">确认直接完成（{{ doneNoPointTargets.length }}）</van-button>
      </div>
    </van-popup>

    <!-- 动态添加成员 -->
    <van-popup :show="showAdd" position="bottom" round :style="{ height: '92vh' }" @update:show="(v: boolean) => !v && (addBatch = null)">
      <div class="popup-title popup-title-row"><span>添加成员 · {{ addBatch?.title }}</span><van-icon name="cross" size="20" color="#c8c9cc" @click="showAdd = false" /></div>
      <div class="form-scroll">
        <div class="form-hint">勾选成员（可多组展开）后确认，将按本组日程的时段与模板创建；已在组内的成员自动跳过。</div>
        <div class="pad-h">
          <TargetPicker v-model="addPool" :org-id="ctx.orgId!" mode="schedule" :works="works" :templates="templates" />
        </div>
        <div style="height: 20px" />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="addBatch = null">取消</van-button>
        <van-button block round type="primary" :loading="saving" @click="confirmAdd">确认添加</van-button>
      </div>
    </van-popup>

    <!-- 批量代提交（代打卡）：代替所选成员按所选时段逐条提交申请，提交后仍需审核 -->
    <van-popup :show="showProxyBatch" position="bottom" round :style="{ height: '88vh' }" @update:show="(v: boolean) => !v && (showProxyBatch = false)">
      <div class="popup-title popup-title-row">
        <span>批量代提交 · {{ proxyBatchTargets.length }} 名成员</span>
        <van-icon name="cross" size="20" color="#c8c9cc" @click="showProxyBatch = false" />
      </div>
      <div class="form-scroll">
        <div class="form-hint">代替所选成员向各自日程提交申请（每成员 × 每时段各一条），提交后仍需审核通过才发分；已发放/审核中的时段自动跳过</div>
        <div class="form-sec">主张</div>
        <div class="seg">
          <div class="seg-item" :class="{ active: proxyBatchForm.targetType === 'done' }" @click="switchProxyBatchType('done')"><van-icon name="checked" /> 完成</div>
          <div class="seg-item" :class="{ active: proxyBatchForm.targetType === 'failed' }" @click="switchProxyBatchType('failed')"><van-icon name="close" /> 失败</div>
        </div>
        <div class="tpl-hint">
          {{
            proxyBatchFixedTpl
              ? `模板「${proxyBatchTpl?.name}」为固定分模板（${proxyBatchTpl?.point} 分），无需填写期望分值`
              : proxyBatchTpl
                ? `留空按「${proxyBatchTpl.name}」${proxyBatchForm.targetType === "done" ? "发放奖励" : "触发负奖励"} ${proxyBatchTpl.point} 分；期望需在 ${proxyBatchTpl.minPoint ?? "无下限"}~${proxyBatchTpl.maxPoint ?? "无上限"} 分内`
                : "未配置模板，审核通过后不会自动发分"
          }}
        </div>
        <div class="form-sec proxy-sec">
          <span>时段（已选 {{ proxyBatchForm.slotIds.length }}/{{ proxyBatchSlots.length }}）</span>
          <span v-if="proxyBatchSlots.length" class="sec-action" @click="toggleProxyBatchSlotsAll">{{ proxyBatchForm.slotIds.length === proxyBatchSlots.length ? "清空" : "全选" }}</span>
        </div>
        <div class="chips">
          <span v-for="s in proxyBatchSlots" :key="s.timeSlotId" class="chip" :class="{ on: proxyBatchForm.slotIds.includes(s.timeSlotId) }" @click="toggleProxyBatchSlot(s.timeSlotId)">{{ s.timeSlot?.name ?? s.timeSlotId }}</span>
          <span v-if="!proxyBatchSlots.length" class="chip-empty">所选成员日程无时段</span>
        </div>
        <van-cell-group inset>
          <van-field v-model="proxyBatchForm.title" label="标题" placeholder="申请标题（选填）" maxlength="60" />
          <van-field v-model="proxyBatchForm.content" label="说明" type="textarea" rows="2" autosize placeholder="补充说明（选填），建议注明代提交原因" maxlength="500" />
          <PointField v-if="proxyBatchAllowPoint" v-model="proxyBatchForm.point" optional label="期望分值" placeholder="留空按模板默认分值；可填负数（范围内）" />
        </van-cell-group>
        <div class="form-hint">预计提交 {{ proxyBatchTargets.length }} × {{ proxyBatchForm.slotIds.length }} = {{ proxyBatchJobCount }} 条申请；提交后可在本弹层勾选后批量结评</div>
        <div style="height: 12px" />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round :disabled="proxyBatchRunning" @click="showProxyBatch = false">取消</van-button>
        <van-button block round type="primary" :loading="proxyBatchRunning" :loading-text="`提交中 ${proxyBatchProgress}/${proxyBatchJobCount}`" @click="doProxyBatch">确认代提交</van-button>
      </div>
    </van-popup>

    <!-- 组日程完整事件时间线 -->
    <van-popup :show="allEventsShow" position="bottom" round :style="{ height: '88vh' }" @update:show="(v: boolean) => !v && (allEventsShow = false)">
      <div class="popup-title popup-title-row"><span>完整事件 · {{ batch?.title }}</span><van-icon name="cross" size="20" color="#c8c9cc" @click="allEventsShow = false" /></div>
      <div class="form-scroll">
        <div v-if="allEventsLoading" class="pg-pad" style="text-align: center; color: #969799; font-size: 13px; padding: 16px 0">
          正在加载事件（{{ allEventsProgress }}/{{ allEventsTotal }}）…
        </div>
        <van-cell-group v-else inset>
          <van-cell v-for="(it, i) in allEventsList" :key="`${it.ev.id}-${i}`">
            <template #title>
              <div class="ev-title">
                <van-tag plain>{{ it.memberName }}</van-tag>
                <van-tag plain type="primary">{{ EVT_TEXT[it.ev.type] ?? it.ev.type }}</van-tag>
                <van-tag v-if="it.ev.type === 'status'" plain :type="it.ev.status === 'done' ? 'success' : it.ev.status === 'failed' ? 'danger' : it.ev.status === 'error' ? 'warning' : 'default'">{{ EV_STATUS_TEXT[it.ev.status] ?? it.ev.status }}</van-tag>
                <span>{{ it.ev.title || EV_STATUS_TEXT[it.ev.status] || it.ev.status }}</span>
              </div>
            </template>
            <template #label>
              <div class="ev-meta">{{ fmtDateTime(it.ev.createdAt) }} · {{ operatorLabel(it.ev) }}<template v-if="it.status !== 'pending'"> · 成员{{ STATUS_TEXT[it.status] ?? it.status }}</template></div>
              <template v-if="it.ev.type === 'create' || it.ev.type === 'task'">
                <div v-for="c in scheduleEventInitial(it.ev)" :key="c.label" class="ev-diff-row"><span class="ev-diff-label">{{ c.label }}</span><span>{{ c.to }}</span></div>
              </template>
              <template v-else-if="it.ev.type === 'edit'">
                <div v-if="scheduleEventChanges(it.ev, it.prev).length">
                  <div v-for="c in scheduleEventChanges(it.ev, it.prev)" :key="c.label" class="ev-diff-row">
                    <span class="ev-diff-label">{{ c.label }}</span><span class="ev-diff-from">{{ c.from }}</span><span class="ev-diff-arrow">→</span><span>{{ c.to }}</span>
                  </div>
                </div>
              </template>
              <div v-if="it.ev.statusNote" class="ev-note">{{ it.ev.statusNote }}</div>
              <div v-if="it.ev.slots?.length" class="ev-note">时段：{{ it.ev.slots.map((x) => x.name).join("、") }}</div>
              <div v-if="it.ev.scheduleSlot?.timeSlot?.name" class="ev-note">时段：{{ it.ev.scheduleSlot.timeSlot.name }}</div>
              <div v-if="it.ev.snapshot?.pointTemplateName" class="ev-note">模板：{{ it.ev.snapshot.pointTemplateName }}（{{ it.ev.snapshot.pointTemplatePoint ?? it.ev.snapshot.point ?? 0 }} 分）</div>
            </template>
          </van-cell>
          <van-empty v-if="!allEventsList.length" description="暂无事件" :image-size="50" />
        </van-cell-group>
        <div style="height: 12px" />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="allEventsShow = false">关闭</van-button>
      </div>
    </van-popup>

    <!-- 归档原因（单条/批量共用） -->
    <van-popup :show="showArchive" position="bottom" round @update:show="(v: boolean) => !v && (archiveTargets = [])">
      <div class="popup-title popup-title-row"><span>归档日程 · {{ archiveNames }}</span><van-icon name="cross" size="20" color="#c8c9cc" @click="showArchive = false" /></div>
      <van-cell-group inset>
        <van-field v-model="archiveReason" label="归档原因" type="textarea" rows="2" autosize maxlength="100" placeholder="必填，如：活动结束" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="archiveTargets = []">取消</van-button>
        <van-button block round type="danger" @click="confirmArchive">确认归档</van-button>
      </div>
    </van-popup>

    <!-- 创建表单 -->
    <van-popup v-model:show="showForm" position="bottom" round :style="{ height: '92vh' }">
      <div class="popup-title popup-title-row"><span>新建日程</span><van-icon name="cross" size="20" color="#c8c9cc" @click="showForm = false" /></div>
      <div class="form-scroll">
        <van-cell-group inset>
          <van-field v-model="form.title" label="标题" placeholder="日程标题" maxlength="50" />
          <van-field v-model="form.content" label="说明" type="textarea" rows="2" autosize maxlength="200" placeholder="要求/说明（选填）" />
        </van-cell-group>
        <div class="form-sec">时段（可多选）</div>
        <div class="chips">
          <span v-for="s in slots" :key="s.id" class="chip" :class="{ on: form.slotIds.includes(s.id) }" @click="form.slotIds.includes(s.id) ? form.slotIds.splice(form.slotIds.indexOf(s.id), 1) : form.slotIds.push(s.id)">
            {{ s.name }}{{ s.active === false ? "（停用）" : "" }}
            <template v-if="s.startTime"> {{ s.startTime }}~{{ s.endTime ?? "" }}</template>
          </span>
          <span v-if="!slots.length" class="chip-empty">请先在「组织配置」创建时段</span>
        </div>
        <div class="form-sec">目标成员（支持多分组、覆盖模板）</div>
        <div class="pad-h">
          <TargetPicker v-model="form.pool" :org-id="ctx.orgId!" mode="schedule" :works="works" :templates="templates" />
        </div>
        <!-- 代打卡人（可选）：对本次创建的全部日程生效，也可之后在日程详情中单独修改 -->
        <div class="form-sec proxy-sec">
          <span>代打卡人（可选）</span>
          <van-tag v-if="proxyPool.length" plain type="primary" size="mini">已选 {{ proxyPool.length }} 人</van-tag>
          <span class="sec-action" @click="addSelfProxy">授权自己</span>
          <span class="sec-action" @click="showProxyPick = !showProxyPick">{{ showProxyPick ? "收起" : proxyPool.length ? "修改" : "添加" }}</span>
        </div>
        <div v-if="showProxyPick" class="proxy-pick">
          <div class="form-hint">被授权成员可在其「日程 → 我代打卡」中代以上成员提交申请（无需管理权限），代提交将写入独立审计</div>
          <MemberMultiPicker v-model="proxyPool" :org-id="ctx.orgId!" />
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
        <div class="form-hint">多名成员将合并为一张组日程卡片；成员各自在「日程」中申请自己的记录。</div>
        <div style="height: 20px" />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showForm = false">取消</van-button>
        <van-button block round type="primary" :loading="saving" @click="saveForm">创建（{{ form.pool.length }} 目标 × {{ form.slotIds.length }} 时段）</van-button>
      </div>
    </van-popup>

    <!-- 编辑表单（单条/组批量共用） -->
    <van-popup :show="showEdit" position="bottom" round :style="{ height: '85vh' }" @update:show="(v: boolean) => !v && (editTargets = [])">
      <div class="popup-title popup-title-row"><span>{{ editTargets.length > 1 ? `批量编辑 · ${editTargets.length} 名成员` : "编辑日程" }}</span><van-icon name="cross" size="20" color="#c8c9cc" @click="showEdit = false" /></div>
      <div class="form-scroll">
        <van-cell-group inset>
          <van-field v-model="editForm.title" label="标题" maxlength="50" />
          <van-field v-model="editForm.content" label="说明" type="textarea" rows="2" autosize maxlength="200" />
          <van-field v-if="editTargets.length === 1" label="负责成员" :model-value="editMemberName" is-link readonly placeholder="换绑给其他成员" @click="openMemberPick" />
        </van-cell-group>
        <div class="form-sec">时段重建</div>
        <div class="chips">
          <span v-for="s in slots" :key="s.id" class="chip" :class="{ on: editForm.slotIds.includes(s.id) }" @click="editForm.slotIds.includes(s.id) ? editForm.slotIds.splice(editForm.slotIds.indexOf(s.id), 1) : editForm.slotIds.push(s.id)">
            {{ s.name }}{{ s.active === false ? "（停用）" : "" }}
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
        <div class="form-hint">{{ editTargets.length > 1 ? "将同步应用到组内所有进行中的成员日程（已结评/已移除的自动跳过）" : "目标成员可在组日程详情中添加/移除" }}</div>
        <div style="height: 20px" />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="editTargets = []">取消</van-button>
        <van-button block round type="primary" :loading="saving" @click="saveEdit">保存</van-button>
      </div>
    </van-popup>

    <!-- 结评（单条/批量共用）：多时段日程按时段结评，每个时段各记一条状态记录并独立发分 -->
    <van-popup :show="showReview" position="bottom" round @update:show="(v: boolean) => !v && (reviewTargets = [])">
      <div class="popup-title popup-title-row"><span>{{ reviewTitle }}</span><van-icon name="cross" size="20" color="#c8c9cc" @click="showReview = false" /></div>
      <van-cell-group inset>
        <van-field label="结论">
          <template #input>
            <van-radio-group v-model="reviewForm.targetType" direction="horizontal">
              <van-radio name="done">完成</van-radio>
              <van-radio name="failed">失败</van-radio>
              <van-radio v-if="canReject" name="reject">驳回</van-radio>
            </van-radio-group>
          </template>
        </van-field>
      </van-cell-group>
      <template v-if="reviewForm.targetType !== 'reject' && reviewSlots.length > 1">
        <div class="form-sec proxy-sec">
          <span>结评时段（已选 {{ reviewForm.slotIds.length }}/{{ reviewSlots.length }}）</span>
          <span class="sec-action" @click="toggleReviewSlotsAll">{{ reviewAllPicked ? "清空" : "全选" }}</span>
        </div>
        <div class="chips">
          <span v-for="s in reviewSlots" :key="s.timeSlotId" class="chip" :class="{ on: reviewForm.slotIds.includes(s.timeSlotId) }" @click="toggleReviewSlot(s.timeSlotId)">{{ s.timeSlot?.name ?? s.timeSlotId }}</span>
        </div>
        <div class="form-hint">每个所选时段各记一条状态记录并独立发分（按各成员模板）；全部时段处理完毕后日程自动完成</div>
      </template>
      <van-cell-group v-if="reviewForm.targetType !== 'reject'" inset>
        <PointField v-model="reviewForm.point" optional label="调整分值" placeholder="留空 = 模板默认分" />
        <van-field :model-value="reviewLogDate" readonly is-link label="发生日期" placeholder="选填，不填按提交日" @click="showReviewCal = true">
          <template #button>
            <van-icon v-if="reviewLogDate" name="clear" class="date-clear" @click.stop="reviewLogDate = ''" />
          </template>
        </van-field>
      </van-cell-group>
      <div v-if="reviewForm.targetType !== 'reject' && reviewTargets.length > 1" class="form-hint">调整分值对每名成员生效，需在各成员模板范围内，超限成员将跳过并提示</div>
      <van-cell-group inset>
        <van-field v-model="reviewForm.content" label="结评原因" type="textarea" rows="2" autosize maxlength="100" :placeholder="reviewForm.targetType === 'reject' ? '驳回原因（建议填写，成员可见）' : reviewForm.targetType === 'failed' ? '失败原因（必填，成员可见）' : '结评原因（必填，成员可见）'" />
      </van-cell-group>
      <div v-if="reviewForm.targetType === 'reject'" class="form-hint">驳回后日程保持待完成，成员可补充材料后重新提交；日程状态与积分不变</div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="reviewTargets = []">取消</van-button>
        <van-button block round type="primary" :loading="saving" @click="doReview">确认结评</van-button>
      </div>
    </van-popup>

    <!-- 成员选择（编辑换人） -->
    <van-popup :show="showMemberPick" position="bottom" round @update:show="(v: boolean) => (showMemberPick = v)">
      <div class="popup-title popup-title-row"><span>选择负责成员</span><van-icon name="cross" size="20" color="#c8c9cc" @click="showProxyPick = false" /></div>
      <van-picker :columns="memberColumns" @confirm="onMemberConfirm" @cancel="showMemberPick = false" />
      <div style="height: calc(12px + max(var(--app-kb), var(--safe-bottom)))" />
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
  <!-- 发生日期选择（项目统一 van-calendar） -->
  <van-calendar
    :show="showReviewCal"
    type="single"
    :min-date="reviewCalMin"
    :max-date="reviewCalMax"
    :allow-same-day="true"
    title="选择发生日期"
    color="#1989fa"
    @confirm="onReviewDateConfirm"
    @update:show="(v: boolean) => (showReviewCal = v)"
  />
</template>

<style scoped>
.date-clear { color: #c8c9cc; font-size: 16px; }
.sm-page { padding-bottom: 96px; }
.filter-row { display: flex; align-items: center; gap: 8px; padding: 6px 16px 0; }
.switch-label { font-size: 12px; color: #646566; white-space: nowrap; }
.status-menu { flex: 1; border-radius: 8px; }
.sch-row { display: flex; flex-direction: column; gap: 5px; cursor: pointer; }
.sch-row:active { background: #f2f3f5; }
.sch-top { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.sch-title { flex: 1; font-size: 15px; font-weight: 500; color: #323233; }
.sch-meta { font-size: 12px; color: #969799; display: flex; gap: 5px; flex-wrap: wrap; }
.sch-more { margin-top: 6px; display: inline-flex; align-items: center; gap: 2px; font-size: 12px; color: #1989fa; }
.dot { color: #dcdee0; }
.sq { height: 100%; }
.sq-wide { width: 74px; font-size: 13px; }
.batch-card { border-left: 3px solid #1989fa; }
.batch-progress { margin: 2px 0; }
.overdue-text { color: #ee0a24; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.popup-title-row { display: flex; align-items: center; justify-content: space-between; padding: 14px 16px 10px; }
.popup-title-row span { flex: 1; text-align: center; }
.form-scroll { overflow-y: auto; max-height: calc(92vh - 130px); }
.form-sec { font-size: 13px; font-weight: 600; color: #646566; padding: 14px 18px 8px; }
.proxy-sec { display: flex; align-items: center; gap: 8px; }
.sec-action { margin-left: auto; font-size: 13px; font-weight: 400; color: #1989fa; padding: 2px 6px; }
.proxy-pick { border-top: 1px solid #f2f3f5; max-height: 40vh; overflow-y: auto; }
.pad-h { padding: 0 16px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 16px 10px; }
.chip { padding: 7px 13px; border-radius: 16px; background: #fff; border: 1px solid #ebedf0; font-size: 13px; color: #323233; }
.chip.on { border-color: #1989fa; color: #1989fa; background: #e8f3ff; }
.chip-empty { font-size: 12px; color: #c8c9cc; }
.form-hint { font-size: 12px; color: #969799; padding: 10px 18px; }
.seg { display: flex; gap: 8px; padding: 4px 18px 8px; }
.seg-item { flex: 1; display: flex; align-items: center; justify-content: center; gap: 4px; padding: 9px 0; border-radius: 8px; background: #fff; font-size: 13px; color: #646566; border: 1px solid #ebedf0; }
.seg-item.active { background: #e8f3ff; color: #1989fa; border-color: #1989fa; }
.tpl-hint { font-size: 12px; color: #969799; padding: 0 18px 8px; }
.foot-row { display: flex; gap: 12px; }
.foot-row .van-button { flex: 1; }
.ev-title { display: flex; align-items: center; gap: 6px; font-size: 13px; }
.ev-note { color: #969799; margin-top: 2px; }
.ev-meta { color: #969799; }
.ev-diff-row { display: flex; align-items: baseline; gap: 6px; margin-top: 2px; flex-wrap: wrap; }
.ev-diff-label { color: #646566; flex-shrink: 0; }
.ev-diff-label::after { content: "："; }
.ev-diff-from { color: #c8c9cc; text-decoration: line-through; }
.ev-diff-arrow { color: #969799; }
.pending-count { color: #ff976a; }
.att-box { margin-top: 6px; }
.att-row { display: flex; align-items: center; gap: 6px; padding: 5px 0; border-top: 1px dashed #f2f3f5; }
.att-name { flex: 1; font-size: 12px; color: #323233; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.att-size { font-size: 11px; color: #c8c9cc; }
.popup-foot { display: flex; gap: 12px; padding: 10px 16px calc(12px + max(var(--app-kb), var(--safe-bottom))); }
/* 详情弹层：关闭 + 结评/编辑/归档多按钮 */
/* 组日程成员列表 */
.member-ops { display: flex; gap: 10px; padding: 12px 16px 0; flex-wrap: wrap; }
.member-sec { display: flex; align-items: center; justify-content: space-between; }
.sel-ctrl { display: inline-flex; align-items: center; gap: 5px; font-size: 13px; font-weight: 400; color: #1989fa; cursor: pointer; }
.member-list { margin: 0 16px; border: 1px solid #ebedf0; border-radius: 10px; overflow: hidden; }
.member-row { display: flex; align-items: center; gap: 12px; padding: 11px 14px; background: #fff; border-top: 1px solid #f2f3f5; cursor: pointer; }
.member-row:first-child { border-top: 0; }
.member-row:active { background: #f7f8fa; }
.member-row.picked { background: #f0f7ff; }
.member-row.dim { opacity: 0.55; }
.member-main { flex: 1; min-width: 0; }
.member-name { font-size: 14px; color: #323233; display: flex; align-items: center; gap: 6px; }
.member-sub { display: flex; align-items: center; gap: 8px; margin-top: 4px; flex-wrap: wrap; }
.col-foot { flex-direction: column; }
.col-foot .van-button { width: 100%; }
</style>
