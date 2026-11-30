<script setup lang="ts">
/** 成员管理：新增/批量创建/编辑(手机邮箱)/绑定账号/归档恢复 + 多选批量（发分/加组/归档）/筛选/导出（对齐桌面 OrgMembers） */
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast, type ActionSheetAction } from "vant";
import { orgApi, type GroupPreset, type OrgMember, type PointTemplate, type TimeSlot, type WorkTemplate } from "@/api";
import { useOrgCtx } from "@app/stores/orgctx";
import FilesUpload from "@app/components/FilesUpload.vue";
import PointField from "@app/components/PointField.vue";
import ArchiveReasonDialog from "@app/components/ArchiveReasonDialog.vue";
import HighlightText from "@app/components/HighlightText.vue";
import { useSafeBack } from "@app/composables/navigation";
import { withRefresh } from "@app/composables/latest";
import { createResume, hydrateList, invalidatePointCaches, saveList, trackSync } from "@app/utils/dataCache";
import { loadAwardLast, saveAwardLast } from "@app/utils/awardCache";

const onBack = useSafeBack();

const router = useRouter();
const ctx = useOrgCtx();

const members = ref<OrgMember[]>([]);
const page = ref(1);
const pageSize = 30;
const total = ref(0);
const loading = ref(false);
const finished = ref(false);
const refreshing = ref(false);
const q = ref("");
const active = ref(true); // true 在用 / false 已归档

/* ---------- 高级筛选（对齐桌面：绑定/分组/工作模板/积分区间/排序） ---------- */
const showFilter = ref(false);
const groups = ref<GroupPreset[]>([]);
const works = ref<WorkTemplate[]>([]);
const filters = ref({
  bound: "" as "" | "yes" | "no",
  groupId: "",
  workTemplateId: "",
  minPoint: undefined as number | undefined,
  maxPoint: undefined as number | undefined,
  sort: "" as "" | "createdAt" | "name" | "point",
  order: "desc" as "asc" | "desc",
});
const filterCount = computed(
  () =>
    (filters.value.bound ? 1 : 0) +
    (filters.value.groupId ? 1 : 0) +
    (filters.value.workTemplateId ? 1 : 0) +
    (filters.value.minPoint != null ? 1 : 0) +
    (filters.value.maxPoint != null ? 1 : 0) +
    (filters.value.sort ? 1 : 0)
);
const groupName = (id: string) => groups.value.find((g) => g.id === id)?.name ?? "";
const workName = (id: string) => works.value.find((w) => w.id === id)?.name ?? "";

async function openFilter() {
  if (!groups.value.length || !works.value.length) {
    const [gd, wd] = await Promise.all([
      orgApi.listGroups(ctx.orgId!, { page: 1, pageSize: 100 }).catch(() => ({ list: [] as GroupPreset[] })),
      orgApi.listWorks(ctx.orgId!, { page: 1, pageSize: 100 }).catch(() => ({ list: [] as WorkTemplate[] })),
    ]);
    groups.value = gd.list;
    works.value = wd.list;
  }
  showFilter.value = true;
}
function applyFilter() {
  showFilter.value = false;
  loadPage(true);
}
function resetFilter() {
  filters.value = { bound: "", groupId: "", workTemplateId: "", minPoint: undefined, maxPoint: undefined, sort: "", order: "desc" };
  loadPage(true);
}
const sortOptions = [
  { text: "默认排序", value: "" },
  { text: "创建时间", value: "createdAt" },
  { text: "姓名", value: "name" },
  { text: "积分", value: "point" },
];

/** 请求序号：搜索（防抖）/筛选/下拉刷新/滚动加载可能并发，仅最新一次生效；过期响应直接丢弃，避免跳页/重复导致“总数一样但部分成员永远不显示” */
let loadSeq = 0;
/** 缓存兕底：冷启动/离线先渲染上次数据（角标提示新鲜度） */
const hadCache = ref(false);
/** 是否默认视图（在用 + 无搜索/筛选/排序）：仅默认视图结果入缓存 */
function isDefaultView() {
  return (
    active.value && // 归档视图数据不入缓存（否则恢复后“在用”标签下显示归档人）
    !q.value &&
    !filters.value.bound &&
    !filters.value.groupId &&
    !filters.value.workTemplateId &&
    filters.value.minPoint == null &&
    filters.value.maxPoint == null &&
    !filters.value.sort
  );
}
/** 进度重放（缓冲式）：重拉数据先攒缓冲不碰列表，补齐到缓存原进度后一次性覆盖，避免先缩回第一页的闪烁 */
const resume = createResume<OrgMember>();
/** 挂载首拉标志：区分 onMounted 的缓存重拉（保持重放）与用户主动刷新（放弃重放直接覆盖） */
let resumeBoot = false;

async function loadPage(reset = false) {
  const orgId = ctx.orgId;
  if (!orgId) return;
  const seq = ++loadSeq;
  if (reset) {
    if (!resumeBoot) resume.abort(); // 用户主动刷新/筛选/搜索/切排序：放弃重放缓冲，直接覆盖模式
    page.value = 1;
    finished.value = false;
  }
  loading.value = true;
  try {
    const f = filters.value;
    const data = await trackSync(() =>
      orgApi.listUsers(orgId, {
        page: page.value,
        pageSize,
        active: active.value,
        q: q.value || undefined,
        ...(f.bound && { bound: f.bound }),
        ...(f.groupId && { groupId: f.groupId }),
        ...(f.workTemplateId && { workTemplateId: f.workTemplateId }),
        ...(f.minPoint != null && { minPoint: f.minPoint }),
        ...(f.maxPoint != null && { maxPoint: f.maxPoint }),
        ...(f.sort && { sort: f.sort, order: f.order }),
      })
    );
    if (seq !== loadSeq) return; // 过期响应：已有更新的加载接管，丢弃
    total.value = data.total;
    if (resume.active) {
      // 缓冲式重放：补齐到原进度前不触碰列表，避免先缩到一页再逐页增长的闪烁
      const r = resume.push(data.list, data.total, pageSize, page.value);
      finished.value = r.finished;
      page.value = r.page;
      if (r.go) {
        if (isDefaultView()) saveList(`mem:${orgId}`, r.list, total.value, false, r.page); // 中途退出也保留进度
        void loadPage();
        return;
      }
      members.value = resume.take(); // 一次性覆盖
    } else {
      members.value = reset ? data.list : [...members.value, ...data.list];
      if (members.value.length >= data.total || data.list.length < pageSize) finished.value = true;
      else page.value += 1;
      if (reset && isDefaultView()) saveList(`mem:${orgId}`, members.value, total.value, finished.value, page.value);
    }
    hadCache.value = false;
    // 排序时自动拉取剩余分页：懒加载会让「按积分排序」只有已加载的人参与排序（上限 20 页兕底）
    if (filters.value.sort && !finished.value && page.value <= 20) {
      void loadPage();
      return;
    }
  } catch (e) {
    if (seq !== loadSeq) return;
    resume.abort(); // 重放失败：保留原列表（缓存数据），回归直接覆盖模式
    if (!hadCache.value) showToast(e instanceof Error ? e.message : "加载失败");
    finished.value = true;
  } finally {
    if (seq === loadSeq) {
      loading.value = false;
      refreshing.value = false; // 下拉刷新收尾，避免一直显示“刷新中”
    }
  }
}

let searchTimer: ReturnType<typeof setTimeout> | undefined;
function onSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadPage(true), 350);
}

function boundEmail(m: OrgMember) {
  return m.email ?? "";
}

function onRefresh() {
  navigator.vibrate?.(10);
  void withRefresh(refreshing, () => loadPage(true));
}

/* ---------- 新增/编辑 ---------- */
const showForm = ref(false);
const form = ref<{ id?: string; name: string; description: string; gender: string; phone: string; email: string }>({ name: "", description: "", gender: "", phone: "", email: "" });
const saving = ref(false);

function openForm(m?: OrgMember) {
  form.value = m
    ? { id: m.id, name: m.name, description: m.description ?? "", gender: m.gender ?? "", phone: m.phone ?? "", email: m.email ?? "" }
    : { name: "", description: "", gender: "", phone: "", email: "" };
  showForm.value = true;
}

async function saveForm() {
  if (!form.value.name.trim()) return showToast("请输入姓名");
  saving.value = true;
  try {
    if (form.value.id) {
      // 编辑：phone/email 传空串表示清除（后端语义）
      await orgApi.updateUser(form.value.id, {
        orgId: ctx.orgId!,
        name: form.value.name.trim(),
        description: form.value.description.trim() || null,
        gender: (form.value.gender || null) as "male" | "female" | null,
        phone: form.value.phone.trim(),
        email: form.value.email.trim(),
      });
    } else {
      // 创建：后端仅收 name/description；手机/邮箱/性别需创建后补一次更新
      const created = await orgApi.createUser({
        orgId: ctx.orgId!,
        name: form.value.name.trim(),
        description: form.value.description.trim() || undefined,
      });
      if (form.value.gender || form.value.phone.trim() || form.value.email.trim()) {
        await orgApi.updateUser(created.id, {
          orgId: ctx.orgId!,
          gender: (form.value.gender || null) as "male" | "female" | null,
          phone: form.value.phone.trim(),
          email: form.value.email.trim(),
        });
      }
    }
    navigator.vibrate?.(15);
    showToast({ type: "success", message: form.value.id ? "已保存" : "已创建" });
    showForm.value = false;
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    saving.value = false;
  }
}

/* ---------- 批量创建 ---------- */
const showBatch = ref(false);
const batchText = ref("");
const batchDesc = ref("");
async function saveBatch() {
  const names = batchText.value.split(/\n+/).map((s) => s.trim()).filter(Boolean);
  if (!names.length) return showToast("请输入成员姓名（每行一个）");
  saving.value = true;
  try {
    await orgApi.createUsersBatch({
      orgId: ctx.orgId!,
      names,
      description: batchDesc.value.trim() || undefined,
      active: true,
    });
    navigator.vibrate?.(15);
    showToast({ type: "success", message: `已创建 ${names.length} 名成员` });
    showBatch.value = false;
    batchText.value = "";
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "创建失败");
  } finally {
    saving.value = false;
  }
}

/* ---------- 绑定账号 ---------- */
const bindTarget = ref<OrgMember | null>(null);
const bindSearch = ref("");
const bindOptions = ref<{ id: string; email: string; name: string }[]>([]);

async function openBind(m: OrgMember) {
  bindTarget.value = m;
  bindSearch.value = "";
  loadBindOptions("");
}

async function loadBindOptions(kw: string) {
  try {
    // 绑定候选用 member.manage 门的接口（非 owner 管理员也能绑定），自动排除已绑定本组织的账号
    const d = await orgApi.bindCandidates(ctx.orgId!, kw || undefined);
    bindOptions.value = d.list ?? [];
  } catch {
    bindOptions.value = [];
  }
}

watch(bindSearch, (v) => loadBindOptions(v));

async function doBind(u: { id: string; email: string; name: string }) {
  if (!bindTarget.value) return;
  try {
    await orgApi.updateUser(bindTarget.value.id, { orgId: ctx.orgId!, userId: u.id });
    showToast({ type: "success", message: `已绑定 ${u.email}` });
    bindTarget.value = null;
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "绑定失败");
  }
}

/** 解绑当前成员的系统账号 */
async function doUnbind() {
  if (!bindTarget.value) return;
  try {
    await showConfirmDialog({ title: "解绑账号", message: `解除「${bindTarget.value.name}」与 ${bindTarget.value.user?.email ?? "当前账号"} 的绑定？` });
  } catch {
    return;
  }
  try {
    await orgApi.updateUser(bindTarget.value.id, { orgId: ctx.orgId!, userId: null });
    showToast({ type: "success", message: "已解绑" });
    bindTarget.value = null;
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "解绑失败");
  }
}

/* ---------- 归档/恢复（归档需填写原因，与流水归档一致） ---------- */
const showArchReason = ref(false);
const archSingle = ref<OrgMember | null>(null); // 单个归档目标；null = 批量归档模式

/** 快捷跳转：查看该成员的积分流水（org-logs 页支持 member/memberName 入参直查） */
function goLogs(m: OrgMember) {
  if (!ctx.perm("org.point.log")) return showToast("无积分流水查看权限");
  router.push({ path: "/org-logs", query: { member: m.id, memberName: m.name } });
}

async function archiveMember(m: OrgMember) {
  if (!m.active) {
    try {
      await showConfirmDialog({ title: "恢复成员", message: `恢复「${m.name}」为在用成员？` });
    } catch {
      return;
    }
    await setMembersActive([m.id], true);
    return;
  }
  archSingle.value = m;
  showArchReason.value = true;
}

/** 统一执行启/停：ids 批量、toActive 方向、reason 归档原因（恢复时不传） */
async function setMembersActive(ids: string[], toActive: boolean, reason?: string) {
  const results = await Promise.allSettled(
    ids.map((id) => orgApi.updateUser(id, { orgId: ctx.orgId!, active: toActive, ...(toActive ? {} : { archiveReason: reason }) }))
  );
  const okCount = results.filter((r) => r.status === "fulfilled").length;
  navigator.vibrate?.(20);
  showToast({ type: "success", message: `${toActive ? "已恢复" : "已归档"} ${okCount}/${ids.length}` });
  if (toActive) {
    batchMode.value = false;
    clearSelection();
  }
  loadPage(true);
}

async function confirmArchiveReason(reason: string) {
  if (archSingle.value) {
    const m = archSingle.value;
    archSingle.value = null;
    await setMembersActive([m.id], false, reason);
    return;
  }
  const ids = [...selectedIds.value];
  batchMode.value = false;
  clearSelection();
  await setMembersActive(ids, false, reason);
}

/* ---------- FAB ---------- */
const showFab = ref(false);
type FabAction = ActionSheetAction & { key: string };
const fabActions: FabAction[] = [
  { name: "新增成员", key: "single" },
  { name: "批量创建（每行一个）", key: "batch" },
  { name: "导出成员 CSV（当前筛选）", key: "export" },
];
function onFab(action: FabAction) {
  showFab.value = false;
  if (action.key === "single") openForm();
  else if (action.key === "batch") showBatch.value = true;
  else exportCsv();
}

/** 导出成员 + 积分余额 CSV（与桌面同接口，带当前筛选） */
function exportCsv() {
  if (!ctx.orgId) return;
  const f = filters.value;
  const a = document.createElement("a");
  a.href = orgApi.exportUsersUrl(ctx.orgId, {
    q: q.value || undefined,
    active: active.value,
    ...(f.bound && { bound: f.bound }),
    ...(f.groupId && { groupId: f.groupId }),
    ...(f.workTemplateId && { workTemplateId: f.workTemplateId }),
    ...(f.minPoint != null && { minPoint: f.minPoint }),
    ...(f.maxPoint != null && { maxPoint: f.maxPoint }),
    ...(f.sort && { sort: f.sort, order: f.order }),
  });
  a.click();
}

/* ================= 批量模式（多选） ================= */
const batchMode = ref(false);
const selectedIds = ref<string[]>([]);
/** 已选成员快照：勾选时记下资料，列表重置/翻页后“已选”横条仍能显示姓名（不依赖该成员是否在当前已加载页里） */
const selectedMap = ref(new Map<string, OrgMember>());
const allSelected = computed(() => members.value.length > 0 && selectedIds.value.length === members.value.length);
/** 已选成员（按勾选顺序），供顶部“已选”横条展示 */
const selectedMembers = computed(() => selectedIds.value.map((id) => selectedMap.value.get(id)).filter((m): m is OrgMember => !!m));

function clearSelection() {
  selectedIds.value = [];
  selectedMap.value = new Map();
}
function toggleBatchMode() {
  batchMode.value = !batchMode.value;
  clearSelection();
}
function toggleSelect(id: string) {
  const i = selectedIds.value.indexOf(id);
  if (i >= 0) {
    selectedIds.value.splice(i, 1);
    selectedMap.value.delete(id);
  } else {
    selectedIds.value.push(id);
    const m = members.value.find((x) => x.id === id);
    if (m) selectedMap.value.set(id, m);
  }
  navigator.vibrate?.(8);
}
function toggleSelectAll() {
  if (allSelected.value) {
    clearSelection();
  } else {
    selectedIds.value = members.value.map((m) => m.id);
    selectedMap.value = new Map(members.value.map((m) => [m.id, m] as const));
  }
}
function onMemberTap(m: OrgMember) {
  if (batchMode.value) toggleSelect(m.id);
  else router.push(`/members/${m.id}`);
}

/* ---------- 批量发分 ---------- */
const showIssue = ref(false);
const issueTpls = ref<PointTemplate[]>([]);
const issueSlots = ref<TimeSlot[]>([]);
const issueTplId = ref<string | null>(null);
const issueCustom = ref<number | undefined>(undefined);
const issueNote = ref("");
const issueSlotId = ref("");
const issueFiles = ref<File[]>([]);
/** 业务发生日期（选填；空 = 入账时间） */
const issueLogDate = ref("");
const showIssueCal = ref(false);
const issueCalMin = new Date(new Date().getFullYear() - 5, 0, 1);
const issueCalMax = new Date(new Date().getFullYear() + 1, 11, 31);
function onIssueDateConfirm(d: Date | Date[]) {
  const x = d as Date;
  issueLogDate.value = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  showIssueCal.value = false;
}
const issuing = ref(false);

const issueActiveTpl = computed(() => issueTpls.value.find((t) => t.id === issueTplId.value) ?? null);
const issueIsRange = computed(() => !!issueActiveTpl.value && (issueActiveTpl.value.minPoint != null || issueActiveTpl.value.maxPoint != null));
// 分值优先级：自定义 > 范围模板输入框（留空 = 模板默认分） > 固定模板分。
// 修复：此前选中范围模板时固定返回模板默认分，忽略输入框填写的分值（UI 让填 2 实发 1）。
const issuePoint = computed<number | null>(() => {
  if (issueTplId.value == null) return issueCustom.value ?? null;
  const t = issueActiveTpl.value;
  if (!t) return null;
  return issueIsRange.value ? issueCustom.value ?? t.point : t.point;
});

async function openIssue() {
  if (!selectedIds.value.length) return showToast("请先选择成员");
  // 时段/发生日期沿用上次发分选择（缓存，可在表单里清空）
  const last = loadAwardLast(ctx.orgId);
  issueSlotId.value = last.slotId ?? "";
  issueLogDate.value = last.logDate ?? "";
  issueFiles.value = [];
  showIssue.value = true;
  if (!issueTpls.value.length) {
    const [td, sd] = await Promise.all([
      orgApi.listTemplates(ctx.orgId!, { page: 1, pageSize: 100, active: true }).catch(() => null),
      orgApi.listTimeSlots(ctx.orgId!, { page: 1, pageSize: 100, active: true }).catch(() => ({ list: [] as TimeSlot[] })),
    ]);
    issueTpls.value = td?.list ?? [];
    issueSlots.value = sd.list;
  }
  // 缓存时段已失效（归档/删除）则回退为不指定
  if (issueSlotId.value && !issueSlots.value.some((x) => x.id === issueSlotId.value)) issueSlotId.value = "";
}

async function submitIssue() {
  // 0 分合法（仅记录操作），只拦未填分值
  if (issuePoint.value == null) return showToast("请选择模板或填写分值");
  // 范围分模板：输入框分值需在模板范围内（后端不再二次校验，前端拦住避免整批失败）
  if (issueTplId.value && issueIsRange.value && issueCustom.value != null) {
    const t = issueActiveTpl.value!;
    const lo = Math.min(t.minPoint ?? t.point, t.maxPoint ?? t.point);
    const hi = Math.max(t.minPoint ?? t.point, t.maxPoint ?? t.point);
    if (issueCustom.value < lo || issueCustom.value > hi) return showToast(`分值需在 ${lo} ~ ${hi} 之间`);
  }
  issuing.value = true;
  const note = issueNote.value.trim();
  try {
    // 集合提交：单请求完成整批（不再逐人发 N 个请求）
    const res = await orgApi.execPointBatch(
      {
        orgId: ctx.orgId!,
        orgMemberIds: [...selectedIds.value],
        point: issuePoint.value,
        ...(issueTplId.value && { pointTemplateId: issueTplId.value }),
        ...(issueSlotId.value && { timeSlotId: issueSlotId.value }),
        ...(issueLogDate.value && { logDate: issueLogDate.value }),
        ...(note && { note }),
        action: "add",
      },
      issueFiles.value.length ? issueFiles.value : undefined
    );
    // 记住本次使用的时段/发生日期，方便连续发分时复用
    saveAwardLast(ctx.orgId, { slotId: issueSlotId.value, logDate: issueLogDate.value });
    invalidatePointCaches(ctx.orgId);
    showIssue.value = false;
    // 只刷新余额列表，保留勾选与批量模式，方便连续操作
    loadPage(true);
    const okCount = res.results.length;
    const skipCount = res.skipped.length;
    if (!skipCount) {
      navigator.vibrate?.(30);
      showToast({
        type: "success",
        message: `已为 ${okCount} 名成员${issuePoint.value > 0 ? "发放" : "扣除"} ${Math.abs(issuePoint.value)} 分${issueLogDate.value ? `（流水归入 ${issueLogDate.value}）` : ""}`,
      });
    } else if (okCount) {
      showToast(`成功 ${okCount} 人，跳过 ${skipCount} 人（已归档/不存在），已保留勾选`);
    } else {
      showToast(`全部跳过：${res.skipped[0]?.reason ?? "成员不可用"}`);
    }
  } catch (e) {
    // 整批事务原子性：失败不关弹窗，可直接重试
    showToast(e instanceof Error ? e.message : "发放失败");
  } finally {
    issuing.value = false;
  }
}

/* ---------- 批量加入分组 ---------- */
const showBatchGroup = ref(false);
const groupWorks = ref<WorkTemplate[]>([]);
const bgCols = ref<{ text: string; value: string }[][]>([]);
const bgPicked = ref<{ group?: string; work?: string }>({});
const bgSubmitting = ref(false);

async function openBatchGroup() {
  if (!selectedIds.value.length) return showToast("请先选择成员");
  const [gd, wd] = await Promise.all([
    orgApi.listGroups(ctx.orgId!, { page: 1, pageSize: 100, active: true }).catch(() => null),
    orgApi.listWorks(ctx.orgId!, { page: 1, pageSize: 100, active: true }).catch(() => null),
  ]);
  groups.value = gd?.list ?? [];
  groupWorks.value = wd?.list ?? [];
  if (!groups.value.length) return showToast("请先在组织配置中创建分组");
  if (!groupWorks.value.length) return showToast("请先在组织配置中创建工作模板");
  bgCols.value = [
    groups.value.map((g) => ({ text: g.name, value: g.id })),
    groupWorks.value.map((w) => ({ text: w.name, value: w.id })),
  ];
  bgPicked.value = { group: groups.value[0].id, work: groupWorks.value[0].id };
  showBatchGroup.value = true;
}

function onBgConfirm({ selectedValues }: { selectedValues: string[] }) {
  bgPicked.value = { group: selectedValues[0], work: selectedValues[1] };
}

async function submitBatchGroup() {
  const { group, work } = bgPicked.value;
  if (!group || !work) return showToast("请选择目标组和组内工作");
  const gName = groups.value.find((g) => g.id === group)?.name ?? "";
  const wName = groupWorks.value.find((w) => w.id === work)?.name ?? "";
  try {
    await showConfirmDialog({
      title: "批量加入分组",
      message: `将选中的 ${selectedIds.value.length} 名成员加入「${gName}」（工作：${wName}），已在该组且工作相同的将跳过。`,
    });
  } catch {
    return;
  }
  bgSubmitting.value = true;
  const results = await Promise.allSettled(selectedIds.value.map((mid) => orgApi.addGroupMember(group, mid, work)));
  bgSubmitting.value = false;
  const okCount = results.filter((r) => r.status === "fulfilled").length;
  showBatchGroup.value = false;
  if (okCount === selectedIds.value.length) {
    navigator.vibrate?.(30);
    showToast({ type: "success", message: `已将 ${okCount} 名成员加入「${gName}」` });
    batchMode.value = false;
    clearSelection();
  } else {
    showToast(`成功 ${okCount}/${selectedIds.value.length}（重复加入会失败）`);
  }
}

/* ---------- 批量归档/恢复（当前页签的反向操作） ---------- */
async function batchSetActive() {
  if (!selectedIds.value.length) return showToast("请先选择成员");
  const toActive = !active.value;
  if (toActive) {
    try {
      await showConfirmDialog({
        title: "批量恢复成员",
        message: `恢复选中的 ${selectedIds.value.length} 名成员为在用？`,
      });
    } catch {
      return;
    }
    await setMembersActive([...selectedIds.value], true);
    return;
  }
  // 归档：先填写原因（archSingle 为 null → confirmArchiveReason 走批量分支）
  archSingle.value = null;
  showArchReason.value = true;
}

onMounted(() => {
  if (isDefaultView()) {
    hadCache.value = hydrateList(`mem:${ctx.orgId}`, { list: members, total, finished, page });
    if (hadCache.value) resume.start(page.value); // 缓存真实进度页码（hydrate 已恢复 page ref）
  }
  resumeBoot = true;
  loadPage(true);
  resumeBoot = false;
});
</script>

<template>
  <div>
    <van-nav-bar
      title="成员管理"
      left-arrow
      fixed
      placeholder
      safe-area-inset-top
      @click-left="batchMode ? toggleBatchMode() : onBack()"
    >
      <template #right>
        <span class="nav-batch" @click="toggleBatchMode">{{ batchMode ? "取消" : "批量" }}</span>
      </template>
    </van-nav-bar>
    <van-search v-model="q" placeholder="搜索姓名/描述/绑定邮箱" @update:model-value="onSearch" />
    <div class="switch-row">
      <span class="switch-label">{{ active ? "在用成员" : "已归档成员" }}</span>
      <van-switch v-model="active" size="20px" @change="() => loadPage(true)" />
      <span class="total-hint">共 {{ total }} 人</span>
      <van-tag plain size="large" :type="filterCount ? 'primary' : 'default'" class="filter-tag" @click="openFilter">
        <van-icon name="filter-o" />
        筛选{{ filterCount ? `·${filterCount}` : "" }}
      </van-tag>
    </div>
    <!-- 批量模式：已选成员横条（固定展示全部已选，含尚未加载出来的成员，点击取消；列表顺序保持稳定，不再整表置顶重排） -->
    <div v-if="batchMode && selectedIds.length" class="sel-strip">
      <span class="sel-label">已选 {{ selectedIds.length }}</span>
      <div class="sel-chips">
        <span v-for="m in selectedMembers" :key="m.id" class="sel-chip" @click="toggleSelect(m.id)">{{ m.name }}<van-icon name="cross" size="11" /></span>
      </div>
    </div>
    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <div v-if="loading && !members.length" class="sk-skeleton" aria-hidden="true">
      <div v-for="n in 5" :key="n" class="sk-row">
        <div class="sk-block round" style="width: 40px; height: 40px; flex-shrink: 0" />
        <div style="flex: 1">
          <div class="sk-block" style="height: 14px; width: 50%; margin-bottom: 8px" />
          <div class="sk-block" style="height: 12px; width: 80%" />
        </div>
      </div>
    </div>
    <van-list v-show="!loading || members.length" v-model:loading="loading" :finished="finished" finished-text="没有更多了" @update:loading="(v: boolean) => v && !refreshing && loadPage()">
        <van-swipe-cell v-for="m in members" :key="m.id">
          <div class="m-card member-row" @click="onMemberTap(m)">
            <van-icon
              v-if="batchMode"
              :name="selectedIds.includes(m.id) ? 'checked' : 'circle'"
              :color="selectedIds.includes(m.id) ? '#1989fa' : '#c8c9cc'"
              size="22"
            />
            <div class="avatar" :class="{ inactive: !m.active }">{{ m.name.slice(0, 1) }}</div>
            <div class="info">
              <div class="name-line">
                <span class="name"><HighlightText :text="m.name" :query="q" /></span>
                <van-tag v-if="!m.active" type="default">已归档</van-tag>
                <van-tag v-if="m.gender === 'male'" plain type="primary">男</van-tag>
                <van-tag v-else-if="m.gender === 'female'" plain type="danger">女</van-tag>
              </div>
              <div class="desc"><HighlightText :text="m.description ?? ''" :query="q" />{{ boundEmail(m) ? ` · ${boundEmail(m)}` : "" }}</div>
            </div>
            <div class="bal" :class="{ neg: (m.point?.point ?? 0) < 0 }">{{ m.point?.point ?? 0 }}<span class="bal-unit">分</span></div>
            <van-icon name="arrow" color="#c8c9cc" />
          </div>
          <template #right>
            <van-button v-if="ctx.perm('org.point.log')" square type="primary" text="流水" class="sq" @click="goLogs(m)" />
            <van-button square plain type="primary" text="编辑" class="sq" @click="openForm(m)" />
            <van-button square type="warning" text="绑定" class="sq" @click="openBind(m)" />
            <van-button square :type="m.active ? 'danger' : 'success'" :text="m.active ? '归档' : '恢复'" class="sq" @click="archiveMember(m)" />
          </template>
        </van-swipe-cell>
        <van-empty v-if="finished && !members.length" :description="q ? '没有匹配的成员' : active ? '暂无在用成员' : '暂无归档成员'"><van-button v-if="q" size="small" round plain type="primary" @click="q = ''; onSearch()">清除搜索</van-button></van-empty>
      </van-list>
    </van-pull-refresh>

    <van-floating-bubble axis="y" icon="plus" @click="showFab = true" />

    <van-action-sheet v-model:show="showFab" :actions="fabActions" cancel-text="取消" @select="onFab" />

    <!-- 新增/编辑 -->
    <van-popup v-model:show="showForm" position="bottom" round>
      <div class="popup-title">{{ form.id ? "编辑成员" : "新增成员" }}</div>
      <van-cell-group inset>
        <van-field v-model="form.name" label="姓名" placeholder="成员姓名" maxlength="20" />
        <van-field v-model="form.description" label="描述" placeholder="备注（选填）" maxlength="50" />
        <van-field v-model="form.phone" label="手机号" type="tel" maxlength="20" placeholder="选填" />
        <van-field v-model="form.email" label="邮箱" type="text" maxlength="50" placeholder="选填（展示用，非登录）" />
        <van-field label="性别">
          <template #input>
            <van-radio-group v-model="form.gender" direction="horizontal">
              <van-radio name="">未设</van-radio>
              <van-radio name="male">男</van-radio>
              <van-radio name="female">女</van-radio>
            </van-radio-group>
          </template>
        </van-field>
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showForm = false">取消</van-button>
        <van-button block round type="primary" :loading="saving" @click="saveForm">保存</van-button>
      </div>
    </van-popup>

    <!-- 批量创建 -->
    <van-popup v-model:show="showBatch" position="bottom" round>
      <div class="popup-title">批量创建成员</div>
      <van-cell-group inset>
        <van-field v-model="batchText" label="姓名列表" type="textarea" rows="5" autosize maxlength="2000" placeholder="每行一个姓名" />
        <van-field v-model="batchDesc" label="统一描述" placeholder="选填，如：二年级一班" maxlength="50" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showBatch = false">取消</van-button>
        <van-button block round type="primary" :loading="saving" @click="saveBatch">创建</van-button>
      </div>
    </van-popup>

    <!-- 批量模式底部操作栏 -->
    <div v-if="batchMode" class="batch-bar safe-bottom">
      <div class="batch-left" @click="toggleSelectAll">
        <van-icon :name="allSelected ? 'checked' : 'circle'" :color="allSelected ? '#1989fa' : '#c8c9cc'" size="20" />
        <span>全选（{{ selectedIds.length }}）</span>
      </div>
      <van-button size="small" round type="primary" :disabled="!selectedIds.length" @click="openIssue">发分</van-button>
      <van-button size="small" round plain type="primary" :disabled="!selectedIds.length" @click="openBatchGroup">加组</van-button>
      <van-button size="small" round plain :type="active ? 'danger' : 'success'" :disabled="!selectedIds.length" @click="batchSetActive">
        {{ active ? "归档" : "恢复" }}
      </van-button>
    </div>

    <!-- 批量发分 -->
    <van-popup :show="showIssue" position="bottom" round :style="{ height: '72vh' }" @update:show="(v: boolean) => (showIssue = v)">
      <div class="popup-title">批量发分 · 已选 {{ selectedIds.length }} 人</div>
      <div class="issue-list">
        <div class="m-card tpl-card" :class="{ picked: issueTplId === null }" @click="issueTplId = null; issueCustom = undefined">
          <van-icon name="edit" size="20" color="#ee9c01" />
          <div class="tpl-info">
            <div class="tpl-name">自定义分值</div>
            <div class="tpl-desc">不挂模板，直接发放</div>
          </div>
          <PointField
            v-if="issueTplId === null"
            v-model="issueCustom"
            optional
            label="分值"
            placeholder="正发/负扣"
            class="tpl-point-input"
            @click.stop
          />
        </div>
        <div
          v-for="t in issueTpls"
          :key="t.id"
          class="m-card tpl-card"
          :class="{ picked: issueTplId === t.id }"
          @click="issueTplId = t.id; issueCustom = undefined"
        >
          <van-icon name="gold-coin-o" size="20" :color="t.point >= 0 ? '#07c160' : '#ee0a24'" />
          <div class="tpl-info">
            <div class="tpl-name">{{ t.name }}</div>
            <div class="tpl-desc">
              {{ t.minPoint != null || t.maxPoint != null ? `范围 ${t.minPoint ?? "-∞"}~${t.maxPoint ?? "+∞"}` : `固定 ${t.point} 分` }}
              <template v-if="t.description"> · {{ t.description }}</template>
            </div>
          </div>
          <PointField
            v-if="issueTplId === t.id && issueIsRange"
            v-model="issueCustom"
            optional
            label="分值"
            :placeholder="`默认 ${t.point}`"
            class="tpl-point-input"
            @click.stop
          />
          <span v-else-if="issueTplId === t.id" class="tpl-point" :class="{ minus: t.point < 0 }">{{ t.point > 0 ? `+${t.point}` : t.point }}</span>
        </div>
      </div>
      <van-field v-model="issueNote" label="备注" placeholder="备注（选填，将记入流水）" class="issue-note" />
      <div class="logdate-hint">发生日期决定流水归入哪一天（不填按入账时间）</div>
      <van-field
        :model-value="issueLogDate"
        readonly
        is-link
        label="发生日期"
        placeholder="选填，不填按入账时间"
        class="issue-note"
        @click="showIssueCal = true"
      >
        <template #button>
          <van-icon v-if="issueLogDate" name="clear" class="date-clear" @click.stop="issueLogDate = ''" />
        </template>
      </van-field>
      <div class="form-sec">时段（选填）</div>
      <div class="chips">
        <span class="chip" :class="{ on: !issueSlotId }" @click="issueSlotId = ''">不指定</span>
        <span v-for="s in issueSlots" :key="s.id" class="chip" :class="{ on: issueSlotId === s.id }" @click="issueSlotId = s.id">{{ s.name }}</span>
        <span v-if="!issueSlots.length" class="chip-empty">暂无可用时段</span>
      </div>
      <div class="form-sec">附件（选填）</div>
      <FilesUpload v-model="issueFiles" />
      <div style="height: 10px" />
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showIssue = false">取消</van-button>
        <van-button block round type="primary" :loading="issuing" @click="submitIssue">发放</van-button>
      </div>
    </van-popup>

    <!-- 批量加入分组 -->
    <van-popup :show="showBatchGroup" position="bottom" round @update:show="(v: boolean) => (showBatchGroup = v)">
      <div class="popup-title">批量加入分组 · 已选 {{ selectedIds.length }} 人</div>
      <van-picker :columns="bgCols" @confirm="onBgConfirm" @cancel="showBatchGroup = false" />
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showBatchGroup = false">取消</van-button>
        <van-button block round type="primary" :loading="bgSubmitting" @click="submitBatchGroup">加入</van-button>
      </div>
    </van-popup>

    <!-- 高级筛选 -->
    <van-popup v-model:show="showFilter" position="bottom" round>
      <div class="popup-title">筛选成员</div>
      <van-cell-group inset>
        <van-field label="绑定账号">
          <template #input>
            <van-radio-group v-model="filters.bound" direction="horizontal">
              <van-radio name="">全部</van-radio>
              <van-radio name="yes">已绑定</van-radio>
              <van-radio name="no">未绑定</van-radio>
            </van-radio-group>
          </template>
        </van-field>
        <div class="chips-sec">所在分组 / 工作</div>
        <div class="chips">
          <span class="chip" :class="{ on: !filters.groupId }" @click="filters.groupId = ''">全部分组</span>
          <span v-for="g in groups" :key="g.id" class="chip" :class="{ on: filters.groupId === g.id }" @click="filters.groupId = g.id">{{ g.name }}</span>
        </div>
        <div class="chips">
          <span class="chip" :class="{ on: !filters.workTemplateId }" @click="filters.workTemplateId = ''">全部工作</span>
          <span v-for="w in works" :key="w.id" class="chip" :class="{ on: filters.workTemplateId === w.id }" @click="filters.workTemplateId = w.id">{{ w.name }}</span>
        </div>
        <PointField v-model="filters.minPoint" optional label="积分 ≥" placeholder="下限" />
        <PointField v-model="filters.maxPoint" optional label="积分 ≤" placeholder="上限（可负）" />
        <van-field label="排序">
          <template #input>
            <div class="chips" style="padding: 0">
              <span v-for="o in sortOptions" :key="o.value" class="chip" :class="{ on: filters.sort === o.value }" @click="filters.sort = o.value as typeof filters.sort">{{ o.text }}</span>
            </div>
          </template>
        </van-field>
        <van-field v-if="filters.sort && filters.sort !== 'name'" label="方向">
          <template #input>
            <van-radio-group v-model="filters.order" direction="horizontal">
              <van-radio name="desc">降序</van-radio>
              <van-radio name="asc">升序</van-radio>
            </van-radio-group>
          </template>
        </van-field>
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="resetFilter">重置</van-button>
        <van-button block round type="primary" @click="applyFilter">确定</van-button>
      </div>
    </van-popup>

    <!-- 绑定账号 -->
    <van-popup :show="!!bindTarget" position="bottom" round @update:show="(v: boolean) => !v && (bindTarget = null)">
      <div class="popup-title">绑定账号 · {{ bindTarget?.name }}</div>
      <div v-if="bindTarget?.user" class="bind-cur">
        <span class="bind-cur-email">当前：{{ bindTarget.user.email }}</span>
        <van-button size="small" plain type="danger" @click="doUnbind">解绑</van-button>
      </div>
      <van-search v-model="bindSearch" placeholder="搜索用户邮箱/昵称" />
      <div class="bind-list">
        <div v-for="u in bindOptions" :key="u.id" class="bind-row" @click="doBind(u)">
          <span class="bind-email">{{ u.email }}</span>
          <span class="bind-name">{{ u.name }}</span>
        </div>
        <van-empty v-if="!bindOptions.length" :description="bindSearch ? '没有匹配的用户' : '没有可绑定的用户'" :image-size="50" />
      </div>
    </van-popup>

    <!-- 发生日期选择（项目统一 van-calendar） -->
    <van-calendar
      :show="showIssueCal"
      type="single"
      :min-date="issueCalMin"
      :max-date="issueCalMax"
      :allow-same-day="true"
      title="选择发生日期"
      color="#1989fa"
      @confirm="onIssueDateConfirm"
      @update:show="(v: boolean) => (showIssueCal = v)"
    />

    <!-- 归档原因（单个/批量共用；归档成员需填写原因） -->
    <ArchiveReasonDialog
      v-model:show="showArchReason"
      title="归档成员"
      :message="archSingle ? `归档「${archSingle.name}」？归档后不参与统计与列表，积分与历史流水保留。` : `归档选中的 ${selectedIds.length} 名成员？积分与历史流水保留，可在「归档数据」页恢复。`"
      @confirm="confirmArchiveReason"
    />
  </div>
</template>

<style scoped>
.logdate-hint { font-size: 12px; color: #969799; padding: 8px 16px 0; }
.date-clear { color: #c8c9cc; font-size: 16px; }
.switch-row { display: flex; align-items: center; gap: 8px; padding: 6px 16px; }
.switch-label { font-size: 12px; color: #646566; white-space: nowrap; }
.total-hint { font-size: 12px; color: #969799; }
.filter-tag { margin-left: auto; display: inline-flex; align-items: center; gap: 3px; cursor: pointer; }
.member-row { display: flex; align-items: center; gap: 10px; padding: 9px 12px; margin-bottom: 6px; cursor: pointer; }
.bal { flex-shrink: 0; font-size: 15px; font-weight: 600; color: #07c160; font-variant-numeric: tabular-nums; }
.bal.neg { color: #ee0a24; }
.bal-unit { font-size: 10px; font-weight: 400; color: #969799; margin-left: 1px; }
.member-row:active { background: #f2f3f5; }
.avatar { width: 38px; height: 38px; border-radius: 50%; background: #1989fa; color: #fff; font-size: 16px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.avatar.inactive { background: #c8c9cc; }
.info { flex: 1; min-width: 0; }
.name-line { display: flex; align-items: center; gap: 6px; }
.name { font-size: 15px; color: #323233; font-weight: 500; }
.desc { font-size: 12px; color: #969799; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sq { height: 100%; }
.nav-batch { color: #1989fa; font-size: 14px; }
.sel-strip { display: flex; align-items: center; gap: 8px; padding: 4px 16px 8px; }
.sel-label { flex-shrink: 0; font-size: 12px; color: #969799; }
.sel-chips { display: flex; gap: 8px; overflow-x: auto; -webkit-overflow-scrolling: touch; scrollbar-width: none; }
.sel-chips::-webkit-scrollbar { display: none; }
.sel-chip { flex-shrink: 0; display: inline-flex; align-items: center; gap: 4px; padding: 5px 10px; border-radius: 14px; background: #e8f3ff; color: #1989fa; font-size: 13px; cursor: pointer; }
.batch-bar {
  position: fixed;
  left: 12px;
  right: 12px;
  bottom: calc(10px + var(--safe-bottom));
  display: flex;
  align-items: center;
  gap: 8px;
  background: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(6px);
  border-radius: 24px;
  padding: 8px 14px;
  box-shadow: 0 2px 12px rgba(0, 0, 0, 0.1);
  z-index: 5;
}
.batch-left { display: flex; align-items: center; gap: 6px; font-size: 13px; color: #323233; flex: 1; }
.issue-list { max-height: 46vh; overflow-y: auto; padding-bottom: 8px; }
.form-sec { font-size: 13px; font-weight: 600; color: #646566; padding: 10px 18px 6px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 16px 10px; }
.chips-sec { font-size: 12px; color: #969799; padding: 10px 16px 0; }
.chip { padding: 7px 13px; border-radius: 16px; background: #fff; border: 1px solid #ebedf0; font-size: 13px; color: #323233; }
.chip.on { border-color: #1989fa; color: #1989fa; background: #e8f3ff; }
.chip-empty { font-size: 12px; color: #c8c9cc; }
.issue-note { margin: 4px 16px; border-radius: 10px; background: #fff; }
.tpl-card { display: flex; align-items: center; gap: 12px; cursor: pointer; }
.tpl-card.picked { border: 1px solid #1989fa; background: #f0f8ff; }
.tpl-info { flex: 1; min-width: 0; }
.tpl-name { font-size: 15px; color: #323233; font-weight: 500; }
.tpl-desc { font-size: 12px; color: #969799; margin-top: 2px; }
.tpl-point { font-size: 18px; font-weight: 700; color: #07c160; }
.tpl-point.minus { color: #ee0a24; }
.tpl-point-input { flex: none; width: 130px; padding: 4px 0; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + max(var(--app-kb), var(--safe-bottom))); }
.bind-list { max-height: 50vh; overflow-y: auto; padding-bottom: calc(12px + max(var(--app-kb), var(--safe-bottom))); }
.bind-cur { display: flex; align-items: center; justify-content: space-between; padding: 0 18px 10px; }
.bind-cur-email { font-size: 13px; color: #646566; }
.bind-row { display: flex; justify-content: space-between; align-items: center; padding: 13px 18px; font-size: 14px; border-bottom: 1px solid #f2f3f5; }
.bind-row:active { background: #f2f3f5; }
.bind-email { color: #323233; }
.bind-name { font-size: 12px; color: #969799; }
</style>
