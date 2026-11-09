<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { ElMessage, ElMessageBox, type FormInstance, type TableInstance, type UploadFile, type UploadInstance, type UploadUserFile } from "element-plus";
import { Plus, Download, Search, Paperclip, QuestionFilled } from "@element-plus/icons-vue";
import { orgApi, systemApi, type OrgMember, type PermDef, type PointTemplate, type GroupPreset, type WorkTemplate, type TimeSlot } from "@/api";
import { useAuthStore } from "@/stores/auth";
import UserSelect from "@/components/UserSelect.vue";
import MemberSelect from "./MemberSelect.vue";
import MemberDetailDrawer from "./MemberDetailDrawer.vue";

const props = defineProps<{ orgId: string }>();

const emit = defineEmits<{ (e: "create-template"): void }>();

const auth = useAuthStore();

const list = ref<OrgMember[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const keyword = ref("");

/* ---------- 组织积分总结（页顶卡片） ---------- */
const orgStats = ref({
  memberTotal: 0,
  memberActive: 0,
  memberDisabled: 0,
  totalBalance: 0,
  monthEarned: 0,
  monthSpent: 0,
  monthNet: 0,
  todayCount: 0,
});
async function loadOrgStats() {
  try {
    orgStats.value = await orgApi.orgPointStats(props.orgId);
  } catch {
    /* 非关键数据，失败不阻塞页面 */
  }
}

/* ---------- 成员详情抽屉 ---------- */
const drawerVisible = ref(false);
const detailMember = ref<OrgMember | null>(null);
function openDetail(row: OrgMember) {
  detailMember.value = row;
  drawerVisible.value = true;
}
const loading = ref(false);

/* ---------- 筛选（与导出共用参数） ---------- */
const filters = reactive({
  active: "" as "" | "false" | "all",
  bound: "" as "" | "yes" | "no",
  groupId: "",
  workTemplateId: "",
  minPoint: null as number | null,
  maxPoint: null as number | null,
  sort: "createdAt" as "createdAt" | "name" | "point",
  order: "desc" as "asc" | "desc",
});
/** 是否使用了任意筛选条件（用于显示重置按钮） */
const hasFilters = computed(
  () =>
    !!keyword.value.trim() ||
    filters.active !== "" ||
    filters.bound !== "" ||
    !!filters.groupId ||
    !!filters.workTemplateId ||
    filters.minPoint !== null ||
    filters.maxPoint !== null
);

function buildFilterParams() {
  return {
    q: keyword.value.trim() || undefined,
    // 默认（空）不传 → 后端仅返回未归档；"false" 仅归档；"all" 含归档
    active: (filters.active || undefined) as "false" | "all" | undefined,
    bound: (filters.bound || undefined) as "yes" | "no" | undefined,
    groupId: filters.groupId || undefined,
    workTemplateId: filters.workTemplateId || undefined,
    minPoint: filters.minPoint ?? undefined,
    maxPoint: filters.maxPoint ?? undefined,
    sort: filters.sort,
    order: filters.order,
  };
}

function resetFilters() {
  keyword.value = "";
  Object.assign(filters, {
    active: "",
    bound: "",
    groupId: "",
    workTemplateId: "",
    minPoint: null,
    maxPoint: null,
    sort: "createdAt",
    order: "desc",
  });
  page.value = 1;
  load();
}

/** 表头排序（后端排序，翻页保持） */
function onSortChange({ prop, order }: { prop: string; order: "ascending" | "descending" | null }) {
  if (!order) {
    filters.sort = "createdAt";
    filters.order = "desc";
  } else {
    filters.sort = prop === "point" ? "point" : "name";
    filters.order = order === "ascending" ? "asc" : "desc";
  }
  page.value = 1;
  load();
}

/* ---------- 添加成员（单个 / 批量） ---------- */
const addVisible = ref(false);
const addRef = ref<FormInstance>();
const addForm = reactive({ name: "", description: "", userId: null as string | null });
const addRules = { name: [{ required: true, message: "请输入姓名", trigger: "blur" }] };

/** 批量添加：姓名用空格/换行/制表符分隔，实时解析预览 */
const addMode = ref<"single" | "batch">("single");
const batchForm = reactive({ namesText: "", description: "" });
const batchAdding = ref(false);
/** 单次批量上限（与后端一致） */
const BATCH_MAX = 200;

/** 按空白拆分后的姓名列表（去空，保留顺序） */
const batchNames = computed(() =>
  batchForm.namesText
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => s.slice(0, 30))
);

/** 输入内重复的姓名（只展示首个，其余标为重复） */
const batchDupNames = computed(() => {
  const seen = new Set<string>();
  const dups = new Set<string>();
  for (const n of batchNames.value) {
    if (seen.has(n)) dups.add(n);
    seen.add(n);
  }
  return dups;
});

/** 去重后将被提交的姓名数 */
const batchUniqueCount = computed(() => batchNames.value.length - batchDupNames.value.size);

const batchOverLimit = computed(() => batchUniqueCount.value > BATCH_MAX);

async function submitBatchAdd() {
  if (!batchNames.value.length) {
    ElMessage.warning("请输入至少一个成员姓名");
    return;
  }
  if (batchOverLimit.value) {
    ElMessage.warning(`单次最多添加 ${BATCH_MAX} 名成员，当前去重后 ${batchUniqueCount.value} 个`);
    return;
  }
  batchAdding.value = true;
  try {
    const res = await orgApi.createUsersBatch({
      orgId: props.orgId,
      names: batchNames.value,
      description: batchForm.description.trim() || undefined,
    });
    const created = res.created.length;
    const skipped = res.skipped.length;
    if (created && skipped) ElMessage.warning(`已添加 ${created} 名成员，跳过 ${skipped} 个重复/无效姓名`);
    else if (created) ElMessage.success(`已添加 ${created} 名成员`);
    else ElMessage.info("没有添加任何成员：全部姓名与现有成员重复");
    addVisible.value = false;
    batchForm.namesText = "";
    batchForm.description = "";
    search();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "批量添加失败");
  } finally {
    batchAdding.value = false;
  }
}

function onAddModeChange() {
  addRef.value?.clearValidate();
}

/* ---------- 编辑成员 ---------- */
const editVisible = ref(false);
const editRef = ref<FormInstance>();
const editTarget = ref<OrgMember | null>(null);
const editForm = reactive({
  name: "",
  description: "",
  userId: null as string | null,
  active: true,
  gender: null as "male" | "female" | null,
  phone: "",
  email: "",
  permissions: [] as string[],
});
const editRules = { name: [{ required: true, message: "请输入姓名", trigger: "blur" }] };

/* ---------- 成员级权限（上班代打卡/日程代提等；仅绑定账号的成员生效；与组织用户权限页无关） ---------- */
const memberPermCatalog = ref<PermDef[]>([]);
async function loadMemberPermCatalog() {
  if (memberPermCatalog.value.length) return;
  try {
    memberPermCatalog.value = (await systemApi.getPermissions()).member;
  } catch {
    memberPermCatalog.value = [];
  }
}
function parseMemberPerms(json?: string | null): string[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/* ---------- 积分操作 ---------- */
/**
 * 加分 / 扣分必须基于积分模板：先选模板（带出预设分值），
 * 允许在本次操作中临时调整分值，提交后不影响模板本身。
 * 流水归档在「积分流水」页针对已有流水操作，不在此处。
 */
const pointVisible = ref(false);
const pointTarget = ref<OrgMember | null>(null);
const pointForm = reactive({
  mode: "add" as "add" | "subtract",
  value: 1,
  note: "",
  /** 业务发生日期（YYYY-MM-DD；空 = 按入账时间） */
  logDate: "",
});

/* 发分附件（限制来自系统设置，拉取失败回退默认 5MB/5个） */
const upLimits = reactive({ maxSizeMb: 5, maxCount: 5 });
const maxFileSizeBytes = () => upLimits.maxSizeMb * 1024 * 1024;
const pointFileList = ref<UploadUserFile[]>([]);
function removeFileAt(files: UploadUserFile[], uid: number | undefined) {
  const i = files.findIndex((f) => f.uid === uid);
  if (i > -1) files.splice(i, 1);
}
function onPointFileChange(file: UploadFile, files: UploadUserFile[]) {
  if (file.raw && file.raw.size > maxFileSizeBytes()) {
    removeFileAt(files, file.uid);
    ElMessage.error(`「${file.name}」超过 ${upLimits.maxSizeMb}MB 限制`);
  } else if (file.raw && file.raw.size === 0) {
    removeFileAt(files, file.uid);
    ElMessage.error(`「${file.name}」为空文件`);
  }
  pointFileList.value = files;
}
function collectPointFiles(): File[] {
  return pointFileList.value.map((f) => f.raw).filter((f): f is File => !!f);
}

/* ---------- 批量操作 ---------- */
const tableRef = ref<TableInstance>();
const selection = ref<OrgMember[]>([]);
/** 批量发积分：复用单个发分对话框，提交时对每个选中成员逐一执行 */
const batchMode = ref(false);
const pointTargets = computed<OrgMember[]>(() =>
  batchMode.value ? selection.value : pointTarget.value ? [pointTarget.value] : []
);

function onSelectionChange(rows: OrgMember[]) {
  selection.value = rows;
}

/* 积分模板 */
const templates = ref<PointTemplate[]>([]);
const templatesLoading = ref(false);
const selectedTemplateId = ref("");

/* 时段（发放积分时可标记来源时间段） */
const timeSlots = ref<TimeSlot[]>([]);
const selectedSlotId = ref("");

/** 成员被设置的工作模板（来自组预设的组成员关联，而非积分模板自身的工作关联） */
const groups = ref<GroupPreset[]>([]);
const memberWork = computed<WorkTemplate | null>(() => {
  const uid = pointTarget.value?.id;
  if (!uid) return null;
  for (const g of groups.value) {
    const hit = (g.groupMembers ?? []).find((m) => m.orgMemberId === uid);
    if (hit?.workTemplate) return hit.workTemplate;
  }
  return null;
});

/** 成员所在组列表（同组多条工作记录聚为一个 tag，工作全部展示） */
function memberGroups(uid: string) {
  const map = new Map<string, { id: string; name: string; works: string[] }>();
  for (const g of groups.value) {
    for (const m of g.groupMembers ?? []) {
      if (m.orgMemberId !== uid) continue;
      const entry = map.get(g.id) ?? { id: g.id, name: g.name, works: [] };
      if (m.workTemplate?.name) entry.works.push(m.workTemplate.name);
      map.set(g.id, entry);
    }
  }
  return [...map.values()];
}

/** 筛选下拉与所在组列用的组/工作数据 */
const works = ref<WorkTemplate[]>([]);

async function loadFilterMeta() {
  const [groupData, workData] = await Promise.all([
    orgApi.listGroups(props.orgId, { page: 1, pageSize: 100 }).catch(() => null),
    orgApi.listWorks(props.orgId, { page: 1, pageSize: 100 }).catch(() => null),
  ]);
  if (groupData) groups.value = groupData.list;
  if (workData) works.value = workData.list;
}

/** 当前操作模式下可选的启用模板（加分取正值模板，扣分取负值模板）；
 *  与成员工作匹配的模板排在前面 */
const modeTemplates = computed(() => {
  const arr = templates.value.filter((t) =>
    pointForm.mode === "add" ? t.point > 0 : t.point < 0
  );
  if (!memberWork.value) return arr;
  const wid = memberWork.value.id;
  return [...arr].sort(
    (a, b) =>
      Number(b.workTemplateId === wid) - Number(a.workTemplateId === wid)
  );
});
const selectedTemplate = computed(
  () => modeTemplates.value.find((t) => t.id === selectedTemplateId.value) ?? null
);

/** 模板的分数约束：固定分模板 lo=hi；范围分模板为 [lo, hi]（扣分负区间取绝对值后排序） */
function rangeOf(t: PointTemplate) {
  if (t.minPoint == null && t.maxPoint == null) {
    const v = Math.abs(t.point);
    return { fixed: true as const, lo: v, hi: v, def: v };
  }
  const lo = Math.min(Math.abs(t.minPoint ?? t.point), Math.abs(t.maxPoint ?? t.point));
  const hi = Math.max(Math.abs(t.minPoint ?? t.point), Math.abs(t.maxPoint ?? t.point));
  const pv = Math.abs(t.point);
  return { fixed: false as const, lo, hi, def: pv >= lo && pv <= hi ? pv : lo };
}

/** 所选模板的分数约束 */
const tplRange = computed(() =>
  selectedTemplate.value ? rangeOf(selectedTemplate.value) : null
);

/** 模板卡片的分值文案：范围分显示 3 ~ 10 分 */
function tplPointText(t: PointTemplate) {
  if (t.minPoint == null && t.maxPoint == null) return `${Math.abs(t.point)} 分`;
  const r = rangeOf(t);
  return r.lo === r.hi ? `${r.lo} 分` : `${r.lo} ~ ${r.hi} 分`;
}

async function loadPointContext() {
  templatesLoading.value = true;
  try {
    // 模板/时段一次拉取后在前端过滤；组数据已由 loadFilterMeta 拉取
    const [tplData, slotData] = await Promise.all([
      orgApi.listTemplates(props.orgId, { page: 1, pageSize: 100 }),
      orgApi.listTimeSlots(props.orgId, { page: 1, pageSize: 100 }),
    ]);
    templates.value = tplData.list.filter((t) => t.active);
    timeSlots.value = slotData.list.filter((s) => s.active);
  } finally {
    templatesLoading.value = false;
  }
}

function selectTemplate(t: PointTemplate) {
  selectedTemplateId.value = t.id;
  const r = rangeOf(t);
  // 仅当当前分值超出所选模板范围时才重置为默认分；保留操作员已填的有效分值（防“改了 2 分再碰模板被打回 1 分”）
  pointForm.value = pointForm.value >= r.lo && pointForm.value <= r.hi ? pointForm.value : r.def;
}

/** 切换加分/扣分后，之前选的模板不再适用，清空选择 */
function onModeChange() {
  selectedTemplateId.value = "";
  pointForm.value = 1;
}

function resetToPreset() {
  if (tplRange.value) pointForm.value = tplRange.value.def;
}

/** 时段下拉标签：上午（08:00~12:00） */
function slotLabel(s: TimeSlot) {
  return s.startTime && s.endTime ? `${s.name}（${s.startTime}~${s.endTime}）` : s.name;
}

async function load() {
  loading.value = true;
  try {
    const data = await orgApi.listUsers(props.orgId, {
      page: page.value,
      pageSize,
      ...buildFilterParams(),
    });
    list.value = data.list;
    total.value = data.total;
  } finally {
    loading.value = false;
  }
  // 组/工作数据用于「所在组」列、发分时的成员工作匹配与筛选下拉
  loadFilterMeta();
  // 积分可能变化，同步刷新总结卡片
  loadOrgStats();
}

function search() {
  page.value = 1;
  load();
}

async function addMember() {
  const valid = await addRef.value?.validate().catch(() => false);
  if (!valid) return;
  try {
    await orgApi.createUser({
      orgId: props.orgId,
      name: addForm.name.trim(),
      description: addForm.description.trim() || undefined,
      userId: addForm.userId || null,
    });
    ElMessage.success("添加成功");
    addVisible.value = false;
    addForm.name = "";
    addForm.description = "";
    addForm.userId = null;
    search();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "添加失败");
  }
}

function openEdit(u: OrgMember) {
  editTarget.value = u;
  editForm.name = u.name;
  editForm.description = u.description ?? "";
  editForm.userId = u.userId;
  editForm.active = u.active;
  editForm.gender = (u.gender as "male" | "female" | null) ?? null;
  editForm.phone = u.phone ?? "";
  editForm.email = u.email ?? "";
  const valid = new Set(memberPermCatalog.value.map((p) => p.key));
  editForm.permissions = parseMemberPerms(u.permissions).filter((k) => valid.has(k));
  loadMemberPermCatalog().then(() => {
    const v2 = new Set(memberPermCatalog.value.map((p) => p.key));
    editForm.permissions = parseMemberPerms(u.permissions).filter((k) => v2.has(k));
  });
  editVisible.value = true;
}

async function saveEdit() {
  const valid = await editRef.value?.validate().catch(() => false);
  if (!valid || !editTarget.value) return;
  try {
    await orgApi.updateUser(editTarget.value.id, {
      name: editForm.name.trim(),
      description: editForm.description.trim() || null,
      userId: editForm.userId || null,
      active: editForm.active,
      gender: editForm.gender,
      phone: editForm.phone.trim() || null,
      email: editForm.email.trim() || null,
      permissions: editForm.permissions,
    });
    ElMessage.success("已保存");
    editVisible.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "保存失败");
  }
}

/** 归档/恢复成员（不删数据，可随时恢复） */
async function toggleArchive(u: OrgMember) {
  const toActive = !u.active;
  try {
    await ElMessageBox.confirm(
      toActive
        ? `确定恢复「${u.name}」吗？恢复后重新显示在成员列表。`
        : `确定归档「${u.name}」吗？归档后不再显示在成员列表，积分与历史流水全部保留，可随时在「归档数据」页恢复。`,
      toActive ? "恢复成员" : "归档成员",
      { type: "warning", confirmButtonText: toActive ? "确定恢复" : "确定归档", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  try {
    await orgApi.updateUser(u.id, { active: toActive });
    ElMessage.success(toActive ? "已恢复" : "已归档");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : (toActive ? "恢复失败" : "归档失败"));
  }
}

function openPoint(u: OrgMember) {
  batchMode.value = false;
  pointTarget.value = u;
  pointForm.mode = "add";
  pointForm.value = 1;
  pointForm.note = "";
  pointForm.logDate = "";
  selectedTemplateId.value = "";
  selectedSlotId.value = "";
  pointFileList.value = [];
  pointVisible.value = true;
  loadPointContext();
}

function openBatchPoint() {
  if (!selection.value.length) return;
  if (selection.value.some((r) => !r.active)) {
    ElMessage.warning("所选成员包含已归档成员，请取消勾选后再操作积分");
    return;
  }
  batchMode.value = true;
  pointTarget.value = null;
  pointForm.mode = "add";
  pointForm.value = 1;
  pointForm.note = "";
  pointForm.logDate = "";
  pointFileList.value = [];
  selectedTemplateId.value = "";
  selectedSlotId.value = "";
  pointVisible.value = true;
  loadPointContext();
}

async function submitPoint() {
  const targets = pointTargets.value;
  if (!targets.length) return;

  let note = pointForm.note.trim();

  const tpl = selectedTemplate.value;
  if (!tpl) {
    ElMessage.warning("请先选择积分模板");
    return;
  }
  const range = tplRange.value!;
  if (range.fixed && pointForm.value !== range.def) {
    pointForm.value = range.def;
  }
  if (pointForm.value < range.lo || pointForm.value > range.hi) {
    ElMessage.warning(`分数需在模板范围内（${range.lo} ~ ${range.hi} 分）`);
    return;
  }
  const point = pointForm.mode === "add" ? pointForm.value : -pointForm.value;
  // 未填备注时以模板名作为流水出处
  if (!note) note = tpl.name;

  const execArgs = {
    orgId: props.orgId,
    action: "add" as const,
    point,
    note: note || undefined,
    pointTemplateId: selectedTemplate.value?.id,
    timeSlotId: selectedSlotId.value || undefined,
    ...(pointForm.logDate && { logDate: pointForm.logDate }),
  };

  if (batchMode.value) {
    // 批量：逐人执行（附件逐条上传），单个失败不中断，最后汇总结果
    const files = collectPointFiles();
    let success = 0;
    let failed = 0;
    for (const t of targets) {
      try {
        await orgApi.execPoint({ ...execArgs, orgMemberId: t.id }, files);
        success++;
      } catch {
        failed++;
      }
    }
    pointVisible.value = false;
    load();
    if (failed) ElMessage.warning(`批量完成：成功 ${success} 人，失败 ${failed} 人`);
    else ElMessage.success(`批量发放成功（${success} 人）`);
    return;
  }

  try {
    const result = await orgApi.execPoint({ ...execArgs, orgMemberId: targets[0].id }, collectPointFiles());
    ElMessage.success(`操作成功，当前余额 ${result.balance}`);
    pointVisible.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  }
}

/** 批量恢复成员（归档数据页/含归档视图用） */
async function batchSetActive(active: boolean) {
  const rows = selection.value.filter((r) => r.active !== active);
  if (!rows.length) {
    ElMessage.info(active ? "所选成员均未归档" : "所选成员均已归档");
    return;
  }
  let success = 0;
  let failed = 0;
  for (const r of rows) {
    try {
      await orgApi.updateUser(r.id, { active });
      success++;
    } catch {
      failed++;
    }
  }
  load();
  if (failed) ElMessage.warning(`批量完成：成功 ${success} 人，失败 ${failed} 人`);
  else ElMessage.success(active ? `已恢复 ${success} 名成员` : `已归档 ${success} 名成员`);
}

/** 批量加入组：为选中成员创建组员关系（保留其原有组） */
const addToGroupDialog = ref(false);
const addToGroupForm = reactive({ groupId: "", workTemplateId: "" });
function openAddToGroup() {
  if (!selection.value.length) return;
  addToGroupForm.groupId = "";
  addToGroupForm.workTemplateId = "";
  addToGroupDialog.value = true;
}
async function batchAddToGroup() {
  if (!addToGroupForm.groupId || !addToGroupForm.workTemplateId) {
    ElMessage.warning("请选择目标组和组内工作");
    return;
  }
  const gName = groups.value.find((g) => g.id === addToGroupForm.groupId)?.name ?? "目标组";
  const wName = works.value.find((w) => w.id === addToGroupForm.workTemplateId)?.name ?? "";
  try {
    await ElMessageBox.confirm(
      `将选中的 ${selection.value.length} 名成员加入「${gName}」（工作：${wName}），原有组保留。已在该组且工作相同的成员将计为失败。`,
      "批量加入组",
      { type: "info", confirmButtonText: "开始", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  let success = 0;
  let failed = 0;
  for (const r of [...selection.value]) {
    try {
      await orgApi.addGroupMember(addToGroupForm.groupId, r.id, addToGroupForm.workTemplateId);
      success++;
    } catch {
      failed++;
    }
  }
  selection.value = [];
  addToGroupDialog.value = false;
  load();
  if (failed) ElMessage.warning(`完成：成功 ${success} 人，失败 ${failed} 人（重复加入或已存在相同记录）`);
  else ElMessage.success(`已将 ${success} 名成员加入「${gName}」`);
}

/** 批量归档成员 */
async function batchArchive() {
  const count = selection.value.length;
  try {
    await ElMessageBox.confirm(
      `确定归档选中的 ${count} 名成员吗？归档后不再显示，积分与历史流水保留，可在「归档数据」页恢复。`,
      "批量归档成员",
      { type: "warning", confirmButtonText: "确定归档", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  let success = 0;
  let failed = 0;
  for (const r of [...selection.value]) {
    try {
      await orgApi.updateUser(r.id, { active: false });
      success++;
    } catch {
      failed++;
    }
  }
  selection.value = [];
  load();
  if (failed) ElMessage.warning(`批量完成：成功 ${success} 人，失败 ${failed} 人`);
  else ElMessage.success(`已归档 ${success} 名成员（可在归档数据页恢复）`);
}

/** 导出成员 + 积分余额 CSV（带当前筛选条件） */
function exportCsv() {
  const a = document.createElement("a");
  a.href = orgApi.exportUsersUrl(props.orgId, buildFilterParams());
  a.click();
}

function fmtBalance(p?: number | null) {
  const v = p ?? 0;
  return v > 0 ? `+${v}` : `${v}`;
}

onMounted(() => {
  load();
  loadOrgStats();
  systemApi.uploadLimits().then((d) => Object.assign(upLimits, d)).catch(() => {});
});
/* 供父组件在 tab 切换时刷新数据（跨 tab 操作保证一致性） */
defineExpose({ reload: load });
</script>

<template>
  <div>
    <!-- 组织积分总结 -->
    <div class="stats-strip">
      <div class="stat-cell">
        <span class="stat-label">成员</span>
        <span class="stat-value">{{ orgStats.memberTotal }}</span>
        <span class="stat-sub">启用 {{ orgStats.memberActive }} · 停用 {{ orgStats.memberDisabled }}</span>
      </div>
      <div class="stat-cell">
        <span class="stat-label">总余额</span>
        <span class="stat-value">{{ orgStats.totalBalance }}</span>
        <span class="stat-sub">全体成员积分合计</span>
      </div>
      <div class="stat-cell">
        <span class="stat-label">本月发放</span>
        <span class="stat-value plus">+{{ orgStats.monthEarned }}</span>
        <span class="stat-sub">扣除 {{ orgStats.monthSpent }}</span>
      </div>
      <div class="stat-cell">
        <span class="stat-label">本月净变动</span>
        <span class="stat-value" :class="orgStats.monthNet >= 0 ? 'plus' : 'minus'">{{ orgStats.monthNet >= 0 ? '+' : '' }}{{ orgStats.monthNet }}</span>
        <span class="stat-sub">今日操作 {{ orgStats.todayCount }} 次</span>
      </div>
    </div>

    <div class="toolbar">
      <el-input
        v-model="keyword"
        placeholder="姓名 / 描述 / 绑定邮箱"
        :prefix-icon="Search"
        clearable
        style="width: 220px"
        @keyup.enter="search"
        @clear="search"
      />
      <div class="spacer" />
      <el-button type="success" plain :disabled="!selection.length" @click="openBatchPoint">
        批量积分（{{ selection.length }}）
      </el-button>
      <el-button :disabled="!selection.length" @click="batchSetActive(false)">批量归档</el-button>
      <el-button :disabled="!selection.length" @click="batchSetActive(true)">批量恢复</el-button>
      <el-button :disabled="!selection.length" type="warning" plain @click="openAddToGroup">批量加入组</el-button>
      <el-button :icon="Download" @click="exportCsv">导出 CSV</el-button>
      <el-button type="primary" :icon="Plus" @click="addVisible = true">添加成员</el-button>
    </div>

    <div class="filter-bar">
      <el-select v-model="filters.active" placeholder="未归档" style="width: 110px" @change="search">
        <el-option label="未归档" value="" />
        <el-option label="已归档" value="false" />
        <el-option label="含归档" value="all" />
      </el-select>
      <el-select v-model="filters.bound" placeholder="绑定状态" clearable style="width: 130px" @change="search">
        <el-option label="全部绑定" value="" />
        <el-option label="已绑定账号" value="yes" />
        <el-option label="未绑定" value="no" />
      </el-select>
      <el-select
        v-model="filters.groupId"
        placeholder="全部组"
        clearable
        style="width: 140px"
        @change="search"
      >
        <el-option label="全部组" value="" />
        <el-option v-for="g in groups" :key="g.id" :value="g.id" :label="g.name" />
      </el-select>
      <el-select
        v-model="filters.workTemplateId"
        placeholder="全部工作"
        clearable
        style="width: 140px"
        @change="search"
      >
        <el-option label="全部工作" value="" />
        <el-option v-for="w in works" :key="w.id" :value="w.id" :label="w.name" />
      </el-select>
      <div class="point-range">
        <span class="range-label">余额</span>
        <el-input-number
          v-model="filters.minPoint"
          :controls="false"
          placeholder="最小"
          class="range-input"
          @change="search"
        />
        <span class="range-sep">~</span>
        <el-input-number
          v-model="filters.maxPoint"
          :controls="false"
          placeholder="最大"
          class="range-input"
          @change="search"
        />
      </div>
      <el-button v-if="hasFilters" link type="primary" @click="resetFilters">重置筛选</el-button>
    </div>

    <el-table ref="tableRef" :data="list" v-loading="loading" stripe @selection-change="onSelectionChange" @sort-change="onSortChange">
      <el-table-column type="selection" width="42" />
      <el-table-column prop="name" label="姓名" min-width="110" sortable="custom">
        <template #default="{ row }">
          <span class="member-name clickable" title="查看详情" @click="openDetail(row)">{{ row.name }}</span>
        </template>
      </el-table-column>
      <el-table-column prop="description" label="描述" min-width="140">
        <template #default="{ row }">
          <span class="td-muted">{{ row.description || "-" }}</span>
        </template>
      </el-table-column>
      <el-table-column label="所在组" min-width="160">
        <template #default="{ row }">
          <div v-if="memberGroups(row.id).length" class="group-tags">
            <el-tooltip
              v-for="g in memberGroups(row.id)"
              :key="g.id"
              :content="g.works.length ? `组内工作：${g.works.join('、')}` : '未设置组内工作'"
              placement="top"
            >
              <el-tag size="small" effect="plain" class="group-tag">
                {{ g.works.length === 1 ? `${g.name} · ${g.works[0]}` : g.works.length > 1 ? `${g.name} · ${g.works.join('/')}` : g.name }}
              </el-tag>
            </el-tooltip>
          </div>
          <span v-else class="td-muted">未分组</span>
        </template>
      </el-table-column>
      <el-table-column label="绑定账号" min-width="180">
        <template #default="{ row }">
          <el-tag v-if="row.user?.email" size="small" effect="plain">{{ row.user.email }}</el-tag>
          <span v-else class="td-muted">未绑定</span>
        </template>
      </el-table-column>
      <el-table-column label="积分余额" width="120" prop="point" sortable="custom">
        <template #default="{ row }">
          <el-tag :type="(row.point?.point ?? 0) >= 0 ? 'primary' : 'danger'" effect="light">
            {{ fmtBalance(row.point?.point) }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="80">
        <template #default="{ row }">
          <el-tag :type="row.active ? 'success' : 'info'" size="small" effect="light">
            {{ row.active ? "启用" : "已归档" }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="240" fixed="right">
        <template #default="{ row }">
          <el-button size="small" type="primary" plain :disabled="!row.active" @click="openPoint(row)">积分</el-button>
          <el-button size="small" @click="openDetail(row)">详情</el-button>
          <el-button v-if="row.active" size="small" @click="openEdit(row)">编辑</el-button>
          <el-button v-else size="small" type="success" plain @click="toggleArchive(row)">恢复</el-button>
          <el-button v-if="row.active" size="small" type="warning" plain @click="toggleArchive(row)">归档</el-button>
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

    <!-- 添加成员（单个 / 批量） -->
    <el-dialog
      v-model="addVisible"
      :title="addMode === 'single' ? '添加成员' : '批量添加成员'"
      :width="addMode === 'single' ? '440px' : '560px'"
      @closed="addRef?.resetFields()"
    >
      <el-radio-group v-model="addMode" style="margin-bottom: 14px" @change="onAddModeChange">
        <el-radio-button value="single">单个添加</el-radio-button>
        <el-radio-button value="batch">批量添加</el-radio-button>
      </el-radio-group>

      <el-form v-if="addMode === 'single'" ref="addRef" :model="addForm" :rules="addRules" label-position="top" @submit.prevent="addMember">
        <el-form-item label="姓名" prop="name">
          <el-input v-model="addForm.name" placeholder="成员姓名" maxlength="30" />
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="addForm.description" type="textarea" :rows="2" placeholder="可选，如职务/部门" />
        </el-form-item>
        <el-form-item v-if="auth.hasRole('admin')">
          <div class="bind-box">
            <div class="bind-label">绑定系统账号（可选）</div>
            <UserSelect v-model="addForm.userId" :org-id="orgId" placeholder="搜索并选择系统用户" />
            <div class="bind-tip">绑定后该成员可凭系统账号查看所属组织</div>
          </div>
        </el-form-item>
      </el-form>

      <el-form v-else label-position="top" @submit.prevent="submitBatchAdd">
        <el-form-item label="成员姓名（用空格分隔，也可换行输入）" required>
          <el-input
            v-model="batchForm.namesText"
            type="textarea"
            :rows="5"
            placeholder="示例：张三 李四 王五&#10;也可以每行一个姓名，粘贴后自动拆分"
            maxlength="6000"
          />
          <div class="batch-preview">
            <template v-if="batchNames.length">
              <div class="batch-preview-head">
                <span>共 {{ batchNames.length }} 个姓名</span>
                <span v-if="batchDupNames.size" class="dup-warn">（{{ batchDupNames.size }} 个重复，将自动忽略）</span>
                <span v-else>，去重后提交 {{ batchUniqueCount }} 个</span>
              </div>
              <div class="batch-preview-tags">
                <el-tag
                  v-for="(n, i) in batchNames"
                  :key="`${n}-${i}`"
                  size="small"
                  :type="batchDupNames.has(n) ? 'danger' : 'primary'"
                  effect="plain"
                >{{ n }}</el-tag>
              </div>
            </template>
            <span v-else class="batch-preview-empty">输入姓名后自动预览；单次最多 {{ BATCH_MAX }} 人</span>
          </div>
        </el-form-item>
        <el-form-item label="统一描述（可选，应用到全部新成员）">
          <el-input v-model="batchForm.description" maxlength="50" placeholder="如：2025 春季新队员" />
        </el-form-item>
        <div class="bind-tip" style="margin-top: -6px">
          与现有成员（含已归档）同名的姓名将自动跳过；新成员同时触发组织内已配置的「新成员加入」条件任务。
        </div>
      </el-form>

      <template #footer>
        <el-button @click="addVisible = false">取消</el-button>
        <el-button v-if="addMode === 'single'" type="primary" @click="addMember">添加</el-button>
        <el-button v-else type="primary" :loading="batchAdding" @click="submitBatchAdd">批量添加</el-button>
      </template>
    </el-dialog>

    <!-- 编辑成员 -->
    <el-dialog v-model="editVisible" :title="`编辑成员 - ${editTarget?.name ?? ''}`" width="440px">
      <el-form ref="editRef" :model="editForm" :rules="editRules" label-position="top">
        <el-form-item label="姓名" prop="name">
          <el-input v-model="editForm.name" maxlength="30" />
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="editForm.description" type="textarea" :rows="2" />
        </el-form-item>
        <el-form-item label="性别">
          <el-select v-model="editForm.gender" clearable placeholder="未设置" style="width: 140px">
            <el-option label="男" value="male" />
            <el-option label="女" value="female" />
          </el-select>
        </el-form-item>
        <el-form-item label="手机号">
          <el-input v-model="editForm.phone" maxlength="20" placeholder="选填" />
        </el-form-item>
        <el-form-item label="邮箱">
          <el-input v-model="editForm.email" maxlength="50" placeholder="选填" />
        </el-form-item>
        <el-form-item v-if="auth.hasRole('admin')">
          <div class="bind-box">
            <div class="bind-label">绑定系统账号（可选）</div>
            <UserSelect v-model="editForm.userId" :org-id="orgId" placeholder="搜索并选择系统用户" />
          </div>
        </el-form-item>
        <el-form-item v-if="editForm.active" label="状态">
          <el-text type="info" size="small">启用中（归档请用列表中的「归档」按钮）</el-text>
        </el-form-item>
        <el-form-item>
          <div class="bind-box" style="width: 100%">
            <div class="bind-label">成员级权限（仅绑定账号的成员生效）</div>
            <el-checkbox-group v-model="editForm.permissions" class="member-perms">
              <el-checkbox v-for="p in memberPermCatalog" :key="p.key" :value="p.key">
                {{ p.label }}
                <el-tooltip :content="p.desc" placement="top">
                  <el-icon class="perm-help"><QuestionFilled /></el-icon>
                </el-tooltip>
              </el-checkbox>
            </el-checkbox-group>
            <div v-if="!editForm.userId" class="perm-unbound-tip">该成员未绑定系统账号，权限保存后暂不生效</div>
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" @click="saveEdit">保存</el-button>
      </template>
    </el-dialog>

    <!-- 积分操作 -->
    <el-dialog
      v-model="pointVisible"
      :title="batchMode ? `批量积分操作（${selection.length} 人）` : `积分操作 - ${pointTarget?.name ?? ''}`"
      width="520px"
    >
      <div class="point-balance">
        <template v-if="batchMode">
          <div class="batch-names">
            <el-tag v-for="t in selection" :key="t.id" size="small" effect="plain" class="batch-tag">
              {{ t.name }}
            </el-tag>
          </div>
          <span class="batch-tip">将为所选成员按相同模板分值逐一发放</span>
        </template>
        <template v-else>
          <span>当前余额：<b>{{ pointTarget?.point?.point ?? 0 }}</b></span>
          <span class="balance-work">
            当前工作：<template v-if="memberWork"><el-tag size="small" effect="plain">{{ memberWork.name }}</el-tag></template>
            <span v-else class="td-muted">未设置（可在「组预设」中分配）</span>
          </span>
        </template>
      </div>
      <el-form label-position="top">
        <el-form-item label="操作类型">
          <el-radio-group v-model="pointForm.mode" @change="onModeChange">
            <el-radio-button value="add">加分</el-radio-button>
            <el-radio-button value="subtract">扣分</el-radio-button>
          </el-radio-group>
        </el-form-item>

        <el-form-item required>
            <template #label>
              选择{{ pointForm.mode === "add" ? "加分" : "扣分" }}模板
              <span class="tpl-count">{{ modeTemplates.length }} 个可选</span>
            </template>
            <div v-loading="templatesLoading" class="tpl-grid">
              <div
                v-for="t in modeTemplates"
                :key="t.id"
                class="tpl-card"
                :class="{ selected: selectedTemplateId === t.id }"
                @click="selectTemplate(t)"
              >
                <div class="tpl-name">{{ t.name }}</div>
                <div class="tpl-point">{{ tplPointText(t) }}</div>
                <el-tag
                  v-if="memberWork && t.workTemplateId === memberWork.id"
                  size="small"
                  effect="light"
                  class="tpl-match"
                >
                  该成员工作
                </el-tag>
                <el-tag v-else-if="t.minPoint != null || t.maxPoint != null" size="small" effect="plain" type="info" class="tpl-match">
                  范围分
                </el-tag>
              </div>
            </div>
            <el-empty
              v-if="!templatesLoading && !modeTemplates.length"
              :image-size="56"
              :description="`暂无可用${pointForm.mode === 'add' ? '加分' : '扣分'}模板，请先在「积分模板」中创建`"
            >
              <el-button size="small" type="primary" plain @click="emit('create-template')">
                去创建模板
              </el-button>
            </el-empty>
          </el-form-item>
          <el-form-item v-if="selectedTemplate && tplRange" label="本次分值">
            <div class="adjust-row">
              <el-input-number
                v-model="pointForm.value"
                :min="tplRange.lo"
                :max="tplRange.hi"
                :disabled="tplRange.fixed"
              />
              <el-button
                v-if="!tplRange.fixed && pointForm.value !== tplRange.def"
                size="small"
                @click="resetToPreset"
              >
                恢复默认
              </el-button>
            </div>
            <div class="adjust-tip">
              <template v-if="tplRange.fixed">按模板固定发放 {{ tplRange.def }} 分</template>
              <template v-else>
                模板范围 {{ tplRange.lo }} ~ {{ tplRange.hi }} 分，默认 {{ tplRange.def }} 分；
                未填备注时将以「{{ selectedTemplate.name }}」记录出处
              </template>
            </div>
          </el-form-item>
        <el-form-item v-if="timeSlots.length" label="时段">
          <el-select v-model="selectedSlotId" placeholder="不标记时段" clearable style="width: 100%">
            <el-option v-for="s in timeSlots" :key="s.id" :value="s.id" :label="slotLabel(s)" />
          </el-select>
        </el-form-item>
        <el-form-item label="发生日期（选填）">
          <el-date-picker
            v-model="pointForm.logDate"
            type="date"
            value-format="YYYY-MM-DD"
            placeholder="不填按入账时间"
            clearable
            style="width: 100%"
          />
        </el-form-item>
        <el-form-item label="备注">
          <el-input
            v-model="pointForm.note"
            :placeholder="selectedTemplate ? `可选，默认记录为「${selectedTemplate.name}」` : '可选'"
            maxlength="100"
          />
        </el-form-item>
        <el-form-item label="附件（可选，单个 ≤ 5MB，最多 5 个）">
          <el-upload
            v-model:file-list="pointFileList"
            :auto-upload="false"
            :limit="upLimits.maxCount"
            multiple
            :on-change="onPointFileChange"
            :on-exceed="() => ElMessage.warning(`最多 ${upLimits.maxCount} 个附件`)"
          >
            <el-button :icon="Paperclip">选择附件</el-button>
            <template #tip>
              <div class="upload-tip">任意类型文件；批量发放时将附到每条流水中。</div>
            </template>
          </el-upload>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="pointVisible = false">取消</el-button>
        <el-button type="primary" @click="submitPoint">确认</el-button>
      </template>
    </el-dialog>

    <!-- 批量加入组 -->
    <el-dialog v-model="addToGroupDialog" title="批量加入组" width="420px">
      <el-form label-position="top" @submit.prevent="batchAddToGroup">
        <el-form-item label="目标组" required>
          <el-select v-model="addToGroupForm.groupId" placeholder="选择目标组" filterable style="width: 100%">
            <el-option v-for="g in groups" :key="g.id" :label="g.name" :value="g.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="组内工作" required>
          <el-select v-model="addToGroupForm.workTemplateId" placeholder="选择组内工作" filterable style="width: 100%">
            <el-option v-for="w in works" :key="w.id" :label="w.name" :value="w.id" />
          </el-select>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="addToGroupDialog = false">取消</el-button>
        <el-button type="warning" @click="batchAddToGroup">开始</el-button>
      </template>
    </el-dialog>

    <!-- 成员详情抽屉 -->
    <MemberDetailDrawer v-model="drawerVisible" :org-id="props.orgId" :member="detailMember" />
  </div>
</template>

<style scoped>
.member-name {
  font-weight: 500;
}
.bind-box {
  width: 100%;
}
.bind-label {
  font-size: 13px;
  color: var(--app-text-secondary);
  margin-bottom: 6px;
}
.bind-tip {
  font-size: 12px;
  color: var(--app-text-muted);
  margin-top: 4px;
}
.member-perms {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 2px 12px;
  width: 100%;
}
.member-perms .el-checkbox {
  margin-right: 0;
}
.perm-help {
  margin-left: 2px;
  color: var(--app-text-muted);
  cursor: help;
}
.perm-unbound-tip {
  font-size: 12px;
  color: var(--el-color-warning);
  margin-top: 6px;
}
.point-balance {
  background: var(--el-color-primary-light-9);
  border-radius: 8px;
  padding: 10px 14px;
  margin-bottom: 16px;
  font-size: 14px;
  color: var(--app-text-secondary);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.point-balance b {
  color: var(--el-color-primary);
  font-size: 16px;
}
.tpl-count {
  font-size: 12px;
  font-weight: 400;
  color: var(--app-text-muted);
  margin-left: 6px;
}
.tpl-grid {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
  min-height: 40px;
  /* 模板多时区域内滚动，不撑爆对话框 */
  max-height: 272px;
  overflow-y: auto;
  padding-right: 4px;
}
.tpl-card {
  border: 1.5px solid var(--el-border-color-lighter);
  border-radius: 8px;
  padding: 8px 10px;
  cursor: pointer;
  transition: all 0.15s;
  user-select: none;
}
.tpl-card:hover {
  border-color: var(--el-color-primary-light-5);
}
.tpl-card.selected {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
}
.tpl-name {
  font-size: 13px;
  font-weight: 500;
  color: var(--app-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tpl-point {
  font-size: 15px;
  font-weight: 600;
  color: var(--el-color-primary);
  margin-top: 2px;
}
.tpl-work {
  font-size: 11px;
  color: var(--app-text-muted);
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tpl-match {
  margin-top: 4px;
}
.balance-work {
  font-size: 12px;
}
.adjust-row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}
.adjust-tip {
  font-size: 12px;
  color: var(--app-text-muted);
  line-height: 1.5;
  margin-top: 4px;
}
.group-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.batch-names {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  max-height: 72px;
  overflow-y: auto;
  margin-bottom: 6px;
}
.batch-tag {
  flex-shrink: 0;
}
.batch-tip {
  font-size: 12px;
  color: var(--app-text-muted);
}
.upload-tip {
  font-size: 12px;
  color: var(--app-text-muted);
  line-height: 1.5;
}
.stats-strip {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
  margin-bottom: 14px;
}
.stat-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 12px 16px;
  background: var(--el-fill-color-lighter);
  border-radius: 12px;
}
.stat-cell .stat-label {
  font-size: 12px;
  color: var(--app-text-muted);
}
.stat-cell .stat-value {
  font-size: 22px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}
.stat-cell .stat-value.plus {
  color: #22a05c;
}
.stat-cell .stat-value.minus {
  color: #e5484d;
}
.stat-cell .stat-sub {
  font-size: 12px;
  color: var(--app-text-muted);
}
.member-name.clickable {
  cursor: pointer;
}
.member-name.clickable:hover {
  color: var(--el-color-primary);
  text-decoration: underline;
}
.filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}
.point-range {
  display: flex;
  align-items: center;
  gap: 6px;
}
.range-label {
  font-size: 13px;
  color: var(--app-text-muted);
}
.range-input {
  width: 74px;
}
.range-input :deep(.el-input__inner) {
  text-align: center;
}
.range-sep {
  color: var(--app-text-muted);
}
.batch-preview {
  width: 100%;
  margin-top: 8px;
  font-size: 12px;
  color: var(--app-text-muted);
}
.batch-preview-head {
  margin-bottom: 6px;
}
.batch-preview-head .dup-warn {
  color: var(--el-color-danger);
}
.batch-preview-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  max-height: 96px;
  overflow-y: auto;
}
.batch-preview-empty {
  color: var(--app-text-muted);
}
</style>
