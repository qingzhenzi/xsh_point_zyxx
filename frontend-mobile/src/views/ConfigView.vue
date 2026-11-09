<script setup lang="ts">
/** 组织配置：时段 / 积分模板 / 工作模板 / 分组（含组员管理）——对齐桌面 OrgConfig 四个 tab */
import { onMounted, reactive, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { orgApi, type GroupPreset, type PointTemplate, type TimeSlot, type WorkTemplate, type OrgMember } from "@/api";
import { useOrgCtx } from "@app/stores/orgctx";
import RangeChips from "@app/components/RangeChips.vue";
import ArchiveReasonDialog from "@app/components/ArchiveReasonDialog.vue";
import { useSafeBack } from "@app/composables/navigation";

const onBack = useSafeBack();

const router = useRouter();
const ctx = useOrgCtx();
const tab = ref(0);

/* ================= 通用 CRUD 状态 ================= */
const active = ref(true); // true 未归档 / false 已归档
const loading = ref(false);

async function guard<T>(fn: () => Promise<T>, okMsg?: string): Promise<T | null> {
  loading.value = true;
  try {
    const r = await fn();
    if (okMsg) showToast({ type: "success", message: okMsg });
    return r;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
    return null;
  } finally {
    loading.value = false;
  }
}

/* ---------- 归档原因（时段/模板/工作/分组共用；归档必须填写原因） ---------- */
const showArchReason = ref(false);
const archMsg = ref("");
const pendingArchive = ref<((reason: string) => void) | null>(null);
function askArchiveReason(msg: string, run: (reason: string) => void) {
  archMsg.value = msg;
  pendingArchive.value = run;
  showArchReason.value = true;
}
function confirmArchiveReason(reason: string) {
  const run = pendingArchive.value;
  pendingArchive.value = null;
  run?.(reason);
}

function switchActive(v: boolean) {
  active.value = v;
  Promise.all([loadSlots(), loadTpls(), loadWorks(), loadGroups()]);
}

/* ================= 组织信息 / 公示设置（owner/superadmin，对齐桌面 OrgDetail 编辑） ================= */
const orgSaving = ref(false);
function publicUrl() {
  return `${window.location.origin}/public/org/${ctx.orgId}`;
}
async function togglePublic(v: boolean) {
  if (!ctx.org || orgSaving.value) return;
  orgSaving.value = true;
  try {
    await orgApi.update(ctx.orgId!, { publicStats: v });
    ctx.org.publicStats = v;
    navigator.vibrate?.(15);
    showToast({ type: "success", message: v ? "已开启公示，可通过链接访问" : "已关闭公示" });
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  } finally {
    orgSaving.value = false;
  }
}
async function copyPublicLink() {
  const url = publicUrl();
  try {
    await navigator.clipboard.writeText(url);
    showToast({ type: "success", message: "公示链接已复制" });
  } catch {
    showConfirmDialog({ title: "公示链接", message: url, confirmButtonText: "知道了", showCancelButton: false }).catch(() => {});
  }
}

/* 公示页验证强度（组织级覆盖系统设置；null = 跟随系统） */
const STRENGTH_LABELS = ["1 · 极低（≈16次哈希，几乎无门槛）", "2 · 低（≈256次，瞬时）", "3 · 中（≈4千次，约半秒到2秒）", "4 · 高（≈6.5万次，约10-30秒）", "5 · 极高（≈100万次，分钟级）"];
const STRENGTH_COLUMNS = [{ text: "跟随系统设置", value: 0 }, ...STRENGTH_LABELS.map((text, i) => ({ text, value: i + 1 }))];
const showStrength = ref(false);
const strengthPick = ref<number[]>([0]);
function strengthLabel(v: number | null | undefined) {
  if (!v) return "跟随系统设置";
  return STRENGTH_LABELS[v - 1]?.split("（")[0] ?? "—";
}
function openStrength() {
  strengthPick.value = [ctx.org?.altchaStrength ?? 0];
  showStrength.value = true;
}
async function saveStrength() {
  if (orgSaving.value) return;
  orgSaving.value = true;
  try {
    const v = strengthPick.value[0] ?? 0;
    await orgApi.update(ctx.orgId!, { altchaStrength: v });
    if (ctx.org) ctx.org.altchaStrength = v;
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "已保存" });
    showStrength.value = false;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  } finally {
    orgSaving.value = false;
  }
}
/* 公示页验证有效期（组织级覆盖系统设置；0 = 跟随系统） */
const TTL_COLUMNS = [{ text: "跟随系统设置", value: 0 }, ...[5, 15, 30, 60, 120, 360, 720, 1440].map((v) => ({ text: v >= 60 && v % 60 === 0 ? `${v / 60} 小时` : `${v} 分钟`, value: v }))];
const showTtl = ref(false);
const ttlPick = ref<number[]>([0]);
function ttlLabel(v: number | null | undefined) {
  if (!v) return "跟随系统设置";
  return v >= 60 && v % 60 === 0 ? `${v / 60} 小时` : `${v} 分钟`;
}
function openTtl() {
  ttlPick.value = [ctx.org?.publicVerifyTtlMin ?? 0];
  showTtl.value = true;
}
async function saveTtl() {
  if (orgSaving.value) return;
  orgSaving.value = true;
  try {
    const v = ttlPick.value[0] ?? 0;
    await orgApi.update(ctx.orgId!, { publicVerifyTtlMin: v });
    if (ctx.org) ctx.org.publicVerifyTtlMin = v;
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "已保存" });
    showTtl.value = false;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  } finally {
    orgSaving.value = false;
  }
}

/* 公示页访问密码 + 访问提示（组织级；密码不回显，仅显示是否已设置） */
const showAccessCode = ref(false);
const accessCodeForm = reactive({ code: "", clear: false, hint: "" });
function accessCodeLabel() {
  return ctx.org?.publicAccessCodeSet ? "已设置" : "未设置";
}
function openAccessCode() {
  accessCodeForm.code = "";
  accessCodeForm.clear = false;
  accessCodeForm.hint = ctx.org?.publicAccessHint ?? "";
  showAccessCode.value = true;
}
async function saveAccessCode() {
  if (orgSaving.value) return;
  const code = accessCodeForm.code.trim();
  if (code && accessCodeForm.clear) return showToast("已勾选清除密码，请清空新密码");
  if (code && code.length < 4) return showToast("访问密码至少 4 位");
  if (code && !accessCodeForm.clear) {
    // 设置/修改密码前确认（防误触把公示页锁住）
    try {
      await showConfirmDialog({ title: "设置访问密码", message: "设置后访客需输入该密码才能查看公示内容，确定？" });
    } catch {
      return;
    }
  }
  orgSaving.value = true;
  try {
    await orgApi.update(ctx.orgId!, {
      ...(code && !accessCodeForm.clear ? { publicAccessCode: code } : accessCodeForm.clear || !ctx.org?.publicAccessCodeSet ? { publicAccessCode: null } : {}),
      publicAccessHint: accessCodeForm.hint.trim() || null,
    });
    if (ctx.org) {
      ctx.org.publicAccessCodeSet = !!(code && !accessCodeForm.clear);
      ctx.org.publicAccessHint = accessCodeForm.hint.trim() || null;
    }
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "已保存" });
    showAccessCode.value = false;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  } finally {
    orgSaving.value = false;
  }
}
function openPublicPage() {
  window.open(publicUrl(), "_blank");
}

/* ================= 导出本组织数据（owner/superadmin） ================= */
const ORG_DATASETS: Record<string, string> = {
  org_info: "组织信息",
  members: "成员",
  org_users: "组织用户",
  time_slots: "时段",
  point_templates: "积分模板",
  work_templates: "工作模板",
  groups: "分组",
  group_members: "组成员",
  point_logs: "积分流水",
  schedules: "日程",
  schedule_events: "日程事件",
  change_requests: "日程申请",
  notices: "公告",
};
const showOrgExport = ref(false);
const ORG_MT_CAT: Record<string, string> = { backup: "备份", report: "报告" };
const ORG_MT_MODE: Record<string, string> = { realtime: "实时", digest: "摘要", off: "关闭" };
function mtCatText(v: string) {
  const parts = v.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.includes("*")) return "全部";
  return parts.map((p) => ORG_MT_CAT[p] ?? p).join("、") || "-";
}
interface OrgMtRow { id: string; email: string; label: string | null; categories: string; reportMode: string; active: boolean }
const showMt = ref(false);
const mtList = ref<OrgMtRow[]>([]);
const mtLoading = ref(false);
const mtEditingId = ref<string | null>(null);
const mtSaving = ref(false);
const mtForm = ref({ email: "", label: "", catBackup: true, catReport: true, reportMode: "digest", active: true });
async function openMt() {
  showMt.value = true;
  await loadMt();
}
async function loadMt() {
  if (!ctx.orgId) return;
  mtLoading.value = true;
  try {
    mtList.value = (await orgApi.mailTargetList(ctx.orgId)).list as unknown as OrgMtRow[];
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  } finally {
    mtLoading.value = false;
  }
}
function openMtForm(row?: OrgMtRow) {
  mtEditingId.value = row?.id ?? null;
  const parts = (row?.categories ?? "backup,report").split(",").map((s) => s.trim());
  mtForm.value = {
    email: row?.email ?? "",
    label: row?.label ?? "",
    catBackup: parts.includes("*") || parts.includes("backup"),
    catReport: parts.includes("*") || parts.includes("report"),
    reportMode: row?.reportMode ?? "digest",
    active: row?.active ?? true,
  };
}
async function saveMt() {
  if (!ctx.orgId) return;
  const email = mtForm.value.email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return showToast("请输入有效邮箱");
  const categories = mtForm.value.catBackup && mtForm.value.catReport ? "*" : mtForm.value.catBackup ? "backup" : mtForm.value.catReport ? "report" : "";
  if (!categories) return showToast("请至少订阅一个类别");
  mtSaving.value = true;
  try {
    const payload = { orgId: ctx.orgId, email, label: mtForm.value.label.trim() || undefined, categories, reportMode: mtForm.value.reportMode, active: mtForm.value.active };
    if (mtEditingId.value) await orgApi.mailTargetUpdate(mtEditingId.value, payload);
    else await orgApi.mailTargetCreate(payload);
    showToast({ type: "success", message: "已保存" });
    mtEditingId.value = null;
    mtForm.value.email = "";
    mtForm.value.label = "";
    await loadMt();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    mtSaving.value = false;
  }
}
async function toggleMt(row: OrgMtRow) {
  try {
    await orgApi.mailTargetUpdate(row.id, { active: !row.active });
    showToast({ type: "success", message: row.active ? "已停用" : "已启用" });
    loadMt();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}
async function removeMt(row: OrgMtRow) {
  try {
    await showConfirmDialog({ title: "删除", message: `确定删除「${row.email}」？` });
  } catch {
    return;
  }
  try {
    await orgApi.mailTargetRemove(row.id);
    showToast({ type: "success", message: "已删除" });
    loadMt();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "删除失败");
  }
}
async function testMt() {
  if (!ctx.orgId) return;
  try {
    const r = await orgApi.mailTargetTest(ctx.orgId);
    showToast({ type: "success", message: `测试邮件已入队（${r.queued} 个目标）` });
  } catch (e) {
    showToast(e instanceof Error ? e.message : "发送失败");
  }
}
const oxFormat = ref("xlsx");
const oxDataset = ref("point_logs");
const oxStart = ref("");
const oxEnd = ref("");
const oxIncludeArchived = ref(true);
function onOxRange(v: { start: string; end: string }) {
  oxStart.value = v.start;
  oxEnd.value = v.end;
}
function doOrgExport() {
  if (!ctx.orgId) return;
  if (oxFormat.value === "csv" && !(oxDataset.value in ORG_DATASETS)) return showToast("请选择数据集");
  const p = new URLSearchParams({ scope: "org", orgId: ctx.orgId, format: oxFormat.value });
  if (oxFormat.value === "csv") p.set("dataset", oxDataset.value);
  if (oxStart.value) {
    p.set("startDate", oxStart.value);
    p.set("endDate", oxEnd.value);
  }
  p.set("includeArchived", oxIncludeArchived.value ? "1" : "0");
  window.location.href = `/api/system/export?${p.toString()}`;
}
const showOrgEdit = ref(false);
const orgForm = ref({ name: "", description: "" });
function openOrgEdit() {
  orgForm.value = { name: ctx.org?.name ?? "", description: ctx.org?.description ?? "" };
  showOrgEdit.value = true;
}
async function saveOrg() {
  const name = orgForm.value.name.trim();
  if (!name) return showToast("请输入组织名称");
  orgSaving.value = true;
  try {
    const r = await orgApi.update(ctx.orgId!, { name, description: orgForm.value.description.trim() || null });
    if (ctx.org) {
      ctx.org.name = r.name;
      ctx.org.description = r.description ?? null;
    }
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "已保存" });
    showOrgEdit.value = false;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    orgSaving.value = false;
  }
}

/* ================= 时段 ================= */
const slots = ref<TimeSlot[]>([]);
async function loadSlots() {
  if (!ctx.orgId) return;
  const d = await orgApi.listTimeSlots(ctx.orgId, { page: 1, pageSize: 100, active: active.value }).catch(() => null);
  slots.value = d?.list ?? [];
}
const slotForm = ref<{ id?: string; name: string; startTime: string; endTime: string }>({ name: "", startTime: "", endTime: "" });
const showSlot = ref(false);
function openSlot(s?: TimeSlot) {
  slotForm.value = s ? { id: s.id, name: s.name, startTime: s.startTime ?? "", endTime: s.endTime ?? "" } : { name: "", startTime: "", endTime: "" };
  showSlot.value = true;
}
async function saveSlot() {
  if (!slotForm.value.name.trim()) return showToast("请输入时段名称");
  const data = { orgId: ctx.orgId!, name: slotForm.value.name.trim(), startTime: slotForm.value.startTime || null, endTime: slotForm.value.endTime || null };
  const r = await guard(
    () => (slotForm.value.id ? orgApi.updateTimeSlot(slotForm.value.id, data) : orgApi.createTimeSlot(data)),
    slotForm.value.id ? "已保存" : "已创建"
  );
  if (r) {
    showSlot.value = false;
    loadSlots();
  }
}
async function archiveSlot(s: TimeSlot) {
  if (s.active) {
    askArchiveReason(`归档「${s.name}」？归档后不可选用。`, (reason) =>
      void guard(() => orgApi.updateTimeSlot(s.id, { orgId: ctx.orgId!, active: false, archiveReason: reason }), "已归档").then(loadSlots)
    );
    return;
  }
  await guard(() => orgApi.updateTimeSlot(s.id, { orgId: ctx.orgId!, active: true }), "已恢复");
  loadSlots();
}

/* ================= 积分模板 ================= */
const tpls = ref<PointTemplate[]>([]);
async function loadTpls() {
  if (!ctx.orgId) return;
  const d = await orgApi.listTemplates(ctx.orgId, { page: 1, pageSize: 100, active: active.value }).catch(() => null);
  tpls.value = d?.list ?? [];
}
const tplForm = ref<{ id?: string; name: string; point: number | undefined; minPoint: number | undefined; maxPoint: number | undefined; description: string; workTemplateId: string | undefined }>({ name: "", point: undefined, minPoint: undefined, maxPoint: undefined, description: "", workTemplateId: undefined });
const showTpl = ref(false);
function openTpl(t?: PointTemplate) {
  tplForm.value = t
    ? { id: t.id, name: t.name, point: t.point, minPoint: t.minPoint ?? undefined, maxPoint: t.maxPoint ?? undefined, description: t.description ?? "", workTemplateId: t.workTemplateId ?? undefined }
    : { name: "", point: undefined, minPoint: undefined, maxPoint: undefined, description: "", workTemplateId: undefined };
  showTpl.value = true;
}
/** 关联固定用「在用」工作模板，不受归档页签影响；再次点击已选中的 chip 取消关联 */
const workOptions = ref<WorkTemplate[]>([]);
async function loadWorkOptions() {
  if (!ctx.orgId) return;
  const d = await orgApi.listWorks(ctx.orgId, { page: 1, pageSize: 100, active: true }).catch(() => null);
  workOptions.value = d?.list ?? [];
}
function toggleTplWork(id: string) {
  tplForm.value.workTemplateId = tplForm.value.workTemplateId === id ? undefined : id;
}

async function saveTpl() {
  if (!tplForm.value.name.trim()) return showToast("请输入模板名称");
  if (tplForm.value.point == null || tplForm.value.point === 0) return showToast("请输入默认分值（非 0）");
  const { minPoint, maxPoint } = tplForm.value;
  const hasRange = minPoint != null || maxPoint != null;
  if (hasRange && minPoint != null && maxPoint != null && minPoint > maxPoint) return showToast("范围下限不能大于上限");
  if (hasRange && ((minPoint != null && tplForm.value.point! < minPoint) || (maxPoint != null && tplForm.value.point! > maxPoint))) {
    return showToast("默认分值需在范围内，它将作为发放时的预填值");
  }
  const data = {
    orgId: ctx.orgId!,
    name: tplForm.value.name.trim(),
    point: tplForm.value.point,
    ...(hasRange && { minPoint: minPoint ?? null, maxPoint: maxPoint ?? null }),
    ...(tplForm.value.description.trim() && { description: tplForm.value.description.trim() }),
    workTemplateId: tplForm.value.workTemplateId || null,
  };
  const r = await guard(
    () => (tplForm.value.id ? orgApi.updateTemplate(tplForm.value.id, data) : orgApi.createTemplate(data)),
    tplForm.value.id ? "已保存" : "已创建"
  );
  if (r) {
    showTpl.value = false;
    loadTpls();
  }
}
async function archiveTpl(t: PointTemplate) {
  if (t.active) {
    askArchiveReason(`归档「${t.name}」？归档后不可选用。`, (reason) =>
      void guard(() => orgApi.updateTemplate(t.id, { orgId: ctx.orgId!, active: false, archiveReason: reason }), "已归档").then(loadTpls)
    );
    return;
  }
  await guard(() => orgApi.updateTemplate(t.id, { orgId: ctx.orgId!, active: true }), "已恢复");
  loadTpls();
}

/* ================= 工作模板 ================= */
const works = ref<WorkTemplate[]>([]);
async function loadWorks() {
  if (!ctx.orgId) return;
  const d = await orgApi.listWorks(ctx.orgId, { page: 1, pageSize: 100, active: active.value }).catch(() => null);
  works.value = d?.list ?? [];
}
const workForm = ref<{ id?: string; name: string; description: string }>({ name: "", description: "" });
const showWork = ref(false);
function openWork(w?: WorkTemplate) {
  workForm.value = w ? { id: w.id, name: w.name, description: w.description ?? "" } : { name: "", description: "" };
  showWork.value = true;
}
async function saveWork() {
  if (!workForm.value.name.trim()) return showToast("请输入名称");
  const data = { orgId: ctx.orgId!, name: workForm.value.name.trim(), ...(workForm.value.description.trim() && { description: workForm.value.description.trim() }) };
  const r = await guard(
    () => (workForm.value.id ? orgApi.updateWork(workForm.value.id, data) : orgApi.createWork(data)),
    workForm.value.id ? "已保存" : "已创建"
  );
  if (r) {
    showWork.value = false;
    loadWorks();
  }
}
async function archiveWork(w: WorkTemplate) {
  if (w.active) {
    askArchiveReason(`归档「${w.name}」？归档后不可选用。`, (reason) =>
      void guard(() => orgApi.updateWork(w.id, { orgId: ctx.orgId!, active: false, archiveReason: reason }), "已归档").then(loadWorks)
    );
    return;
  }
  await guard(() => orgApi.updateWork(w.id, { orgId: ctx.orgId!, active: true }), "已恢复");
  loadWorks();
}

/* ================= 分组 + 组员 ================= */
const groups = ref<GroupPreset[]>([]);
async function loadGroups() {
  if (!ctx.orgId) return;
  const d = await orgApi.listGroups(ctx.orgId, { page: 1, pageSize: 100, active: active.value }).catch(() => null);
  groups.value = d?.list ?? [];
}
const groupForm = ref<{ id?: string; name: string; description: string }>({ name: "", description: "" });
const showGroup = ref(false);
function openGroup(g?: GroupPreset) {
  groupForm.value = g ? { id: g.id, name: g.name, description: g.description ?? "" } : { name: "", description: "" };
  showGroup.value = true;
}
async function saveGroup() {
  if (!groupForm.value.name.trim()) return showToast("请输入组名");
  const data = { orgId: ctx.orgId!, name: groupForm.value.name.trim(), ...(groupForm.value.description.trim() && { description: groupForm.value.description.trim() }) };
  const r = await guard(
    () => (groupForm.value.id ? orgApi.updateGroup(groupForm.value.id, data) : orgApi.createGroup(data)),
    groupForm.value.id ? "已保存" : "已创建"
  );
  if (r) {
    showGroup.value = false;
    loadGroups();
  }
}
async function archiveGroup(g: GroupPreset) {
  if (g.active) {
    askArchiveReason(`归档「${g.name}」？归档后不可选用。`, (reason) =>
      void guard(() => orgApi.updateGroup(g.id, { orgId: ctx.orgId!, active: false, archiveReason: reason }), "已归档").then(loadGroups)
    );
    return;
  }
  await guard(() => orgApi.updateGroup(g.id, { orgId: ctx.orgId!, active: true }), "已恢复");
  loadGroups();
}

/* ---- 组员管理 ---- */
const memberTarget = ref<GroupPreset | null>(null);
const showGm = ref(false);
const gmSearch = ref("");
const gmCandidates = ref<OrgMember[]>([]);
async function openGm(g: GroupPreset) {
  memberTarget.value = g;
  showGm.value = true;
  gmSearch.value = "";
  loadGmCandidates("");
}
let gmSeq = 0;
async function loadGmCandidates(kw: string) {
  const s = ++gmSeq;
  const d = await orgApi.listUsers(ctx.orgId!, { page: 1, pageSize: 20, active: true, q: kw || undefined }).catch(() => null);
  if (s !== gmSeq) return; // 快速输入时旧关键词的迟到响应丢弃
  gmCandidates.value = d?.list ?? [];
}
let gmTimer: ReturnType<typeof setTimeout> | undefined;
function onGmSearch() {
  clearTimeout(gmTimer);
  gmTimer = setTimeout(() => loadGmCandidates(gmSearch.value), 300);
}
async function addGm(m: OrgMember) {
  if (!works.value.length) return showToast("请先创建工作模板");
  // 默认用第一个工作模板，可在组员行上修改
  const wtId = works.value[0].id;
  const r = await guard(() => orgApi.addGroupMember(memberTarget.value!.id, m.id, wtId), `${m.name} 已加入（默认工作模板）`);
  if (r) {
    const d = await orgApi.listGroups(ctx.orgId!, { page: 1, pageSize: 100, active: active.value });
    groups.value = d.list;
    memberTarget.value = groups.value.find((x) => x.id === memberTarget.value!.id) ?? memberTarget.value;
  }
}
async function removeGm(m: { id: string; orgMember?: { name: string } | null }) {
  const r = await guard(() => orgApi.removeGroupMember(memberTarget.value!.id, m.id), "已移出");
  if (r) {
    const d = await orgApi.listGroups(ctx.orgId!, { page: 1, pageSize: 100, active: active.value });
    groups.value = d.list;
    memberTarget.value = groups.value.find((x) => x.id === memberTarget.value!.id) ?? memberTarget.value;
  }
}
async function changeGmWork(m: { id: string; workTemplateId?: string | null }) {
  // 循环切到下一个工作模板
  const idx = works.value.findIndex((w) => w.id === m.workTemplateId);
  const next = works.value[(idx + 1 + works.value.length) % works.value.length];
  const r = await guard(() => orgApi.updateGroupMember(memberTarget.value!.id, m.id, { workTemplateId: next.id }), `已切到「${next.name}」`);
  if (r) {
    const d = await orgApi.listGroups(ctx.orgId!, { page: 1, pageSize: 100, active: active.value });
    groups.value = d.list;
    memberTarget.value = groups.value.find((x) => x.id === memberTarget.value!.id) ?? memberTarget.value;
  }
}

onMounted(() => {
  loadWorkOptions();
  return Promise.all([loadSlots(), loadTpls(), loadWorks(), loadGroups()]);
});
</script>

<template>
  <div>
    <van-nav-bar title="组织配置" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack" />
    <div class="cfg-top">
      <span class="cfg-top-label">{{ active ? "在用配置" : "已归档配置" }}</span>
      <van-switch v-model="active" size="20px" @change="switchActive(active)" />
    </div>
    <!-- 组织信息 / 公示设置（owner/superadmin） -->
    <div class="cfg-sec-title" v-if="ctx.canManage && ctx.org">组织信息与公示</div>
    <van-cell-group inset class="org-cfg" v-if="ctx.canManage && ctx.org">
      <van-cell title="组织信息" :label="ctx.org.description || '点击填写简介'" is-link @click="openOrgEdit">
        <template #value><span class="org-name">{{ ctx.org.name }}</span></template>
      </van-cell>
      <van-cell title="公示完整分析页" center>
        <template #label>开启后任何人可通过公示链接查看成员积分与统计</template>
        <template #right-icon>
          <van-switch :model-value="!!ctx.org.publicStats" :loading="orgSaving" size="22" @update:model-value="togglePublic" />
        </template>
      </van-cell>
      <template v-if="ctx.org.publicStats">
        <van-cell title="公示页验证强度" is-link @click="openStrength">
          <template #label>防刷验证工作量，访客完成一次后免重复验证</template>
          <template #value>{{ strengthLabel(ctx.org.altchaStrength) }}</template>
        </van-cell>
        <van-cell title="验证有效期" is-link @click="openTtl">
          <template #label>免重复验证的时长，过期后需重新验证</template>
          <template #value>{{ ttlLabel(ctx.org.publicVerifyTtlMin) }}</template>
        </van-cell>
        <van-cell title="访问密码" is-link @click="openAccessCode">
          <template #label>访客需输入密码才能查看公示内容，并可自定义访问提示</template>
          <template #value>{{ accessCodeLabel() }}</template>
        </van-cell>
        <van-cell title="复制公示链接" :label="publicUrl()" is-link @click="copyPublicLink" />
        <van-cell title="打开公示页" is-link @click="openPublicPage" />
      </template>
      <van-cell title="导出本组织数据" label="完整备份 / 时间段导出 / XLSX · JSON · CSV" is-link @click="showOrgExport = true" />
      <van-cell title="邮件投递" label="备份/变动报告收件邮箱" is-link @click="openMt" />
    </van-cell-group>
    <div class="cfg-sec-title">配置项</div>
    <van-tabs v-model:active="tab" sticky swipeable animated>
      <!-- 时段 -->
      <van-tab title="时段">
        <div class="cfg-list">
          <van-swipe-cell v-for="s in slots" :key="s.id">
            <div class="m-card cfg-row" @click="openSlot(s)">
              <div class="cfg-name">{{ s.name }}</div>
              <div class="cfg-desc">{{ s.startTime || s.endTime ? `${s.startTime ?? "--:--"} ~ ${s.endTime ?? "--:--"}` : "未设置时间" }}</div>
            </div>
            <template #right>
              <van-button square type="primary" text="编辑" class="sq" @click="openSlot(s)" />
              <van-button square :type="s.active ? 'danger' : 'success'" :text="s.active ? '归档' : '恢复'" class="sq" @click="archiveSlot(s)" />
            </template>
          </van-swipe-cell>
          <van-empty v-if="!slots.length" :description="active ? '暂无时段' : '暂无归档时段'" :image-size="60"><van-button v-if="active" size="small" round type="primary" plain @click="openSlot()">新建时段</van-button></van-empty>
        </div>
      </van-tab>

      <!-- 积分模板 -->
      <van-tab title="积分模板">
        <div class="cfg-list">
          <van-swipe-cell v-for="t in tpls" :key="t.id">
            <div class="m-card cfg-row" @click="openTpl(t)">
              <div class="cfg-name">{{ t.name }}<span class="cfg-point" :class="{ minus: t.point < 0 }">{{ t.point > 0 ? `+${t.point}` : t.point }}</span></div>
              <div class="cfg-desc">
                {{ t.minPoint != null || t.maxPoint != null ? `范围 ${t.minPoint ?? "-∞"}~${t.maxPoint ?? "+∞"}` : "固定分" }}
                <template v-if="workOptions.find((w) => w.id === t.workTemplateId)"> · 工作：{{ workOptions.find((w) => w.id === t.workTemplateId)?.name }}</template>
                <template v-if="t.description"> · {{ t.description }}</template>
              </div>
            </div>
            <template #right>
              <van-button square type="primary" text="编辑" class="sq" @click="openTpl(t)" />
              <van-button square :type="t.active ? 'danger' : 'success'" :text="t.active ? '归档' : '恢复'" class="sq" @click="archiveTpl(t)" />
            </template>
          </van-swipe-cell>
          <van-empty v-if="!tpls.length" :description="active ? '暂无积分模板' : '暂无归档模板'" :image-size="60"><van-button v-if="active" size="small" round type="primary" plain @click="openTpl()">新建积分模板</van-button></van-empty>
        </div>
      </van-tab>

      <!-- 工作模板 -->
      <van-tab title="工作模板">
        <div class="cfg-list">
          <van-swipe-cell v-for="w in works" :key="w.id">
            <div class="m-card cfg-row" @click="openWork(w)">
              <div class="cfg-name">{{ w.name }}</div>
              <div class="cfg-desc">{{ w.description ?? "—" }}</div>
            </div>
            <template #right>
              <van-button square type="primary" text="编辑" class="sq" @click="openWork(w)" />
              <van-button square :type="w.active ? 'danger' : 'success'" :text="w.active ? '归档' : '恢复'" class="sq" @click="archiveWork(w)" />
            </template>
          </van-swipe-cell>
          <van-empty v-if="!works.length" :description="active ? '暂无工作模板' : '暂无归档模板'" :image-size="60"><van-button v-if="active" size="small" round type="primary" plain @click="openWork()">新建工作模板</van-button></van-empty>
        </div>
      </van-tab>

      <!-- 分组 -->
      <van-tab title="分组">
        <div class="cfg-list">
          <van-swipe-cell v-for="g in groups" :key="g.id">
            <div class="m-card cfg-row" @click="openGm(g)">
              <div class="cfg-name">{{ g.name }}<van-tag plain type="warning" class="gm-count">{{ g.groupMembers?.length ?? 0 }} 人</van-tag></div>
              <div class="cfg-desc">{{ g.description ?? "点卡片管理组员" }}</div>
            </div>
            <template #right>
              <van-button square type="primary" text="编辑" class="sq" @click="openGroup(g)" />
              <van-button square :type="g.active ? 'danger' : 'success'" :text="g.active ? '归档' : '恢复'" class="sq" @click="archiveGroup(g)" />
            </template>
          </van-swipe-cell>
          <van-empty v-if="!groups.length" :description="active ? '暂无分组' : '暂无归档分组'" :image-size="60"><van-button v-if="active" size="small" round type="primary" plain @click="openGroup()">新建分组</van-button></van-empty>
        </div>
      </van-tab>
    </van-tabs>

    <!-- FAB 新增 -->
    <van-floating-bubble axis="y" icon="plus" @click="tab === 0 ? openSlot() : tab === 1 ? openTpl() : tab === 2 ? openWork() : openGroup()" />

    <!-- 邮件投递目标 -->
    <van-popup :show="showMt" position="bottom" round :style="{ height: '70vh' }" @update:show="(v: boolean) => !v && (showMt = false)">
      <div class="popup-title">邮件投递目标</div>
      <div class="form-scroll">
        <div class="mq-actions">
          <van-button size="small" round type="primary" plain icon="plus" @click="openMtForm()">新增</van-button>
          <van-button size="small" round plain icon="guide-o" :loading="mtLoading" @click="testMt">测试邮件</van-button>
        </div>
        <van-swipe-cell v-for="t in mtList" :key="t.id">
          <div class="mq-item">
            <div class="mq-top">
              <span class="mq-subject">{{ t.label || t.email }}</span>
              <van-tag :type="t.active ? 'primary' : 'default'">{{ t.active ? '启用' : '停用' }}</van-tag>
            </div>
            <div class="mq-meta">{{ t.email }} · {{ mtCatText(t.categories) }} · {{ ORG_MT_MODE[t.reportMode] ?? t.reportMode }}</div>
            <div class="mq-actions" style="padding: 6px 0 0">
              <van-button size="mini" round plain @click="openMtForm(t)">编辑</van-button>
              <van-button size="mini" round plain :type="t.active ? 'warning' : 'primary'" @click="toggleMt(t)">{{ t.active ? '停用' : '启用' }}</van-button>
              <van-button size="mini" round plain type="danger" @click="removeMt(t)">删除</van-button>
            </div>
          </div>
        </van-swipe-cell>
        <van-empty v-if="!mtList.length && !mtLoading" description="暂无投递目标" :image-size="70" />
      </div>
      <div v-if="mtEditingId !== null || mtForm.email !== ''" class="popup-foot safe-bottom" style="flex-direction: column; gap: 8px; align-items: stretch">
        <van-field v-model="mtForm.email" label="邮箱" type="email" placeholder="接收通知的邮箱地址" class="mt-field" />
        <van-field v-model="mtForm.label" label="名称" maxlength="50" placeholder="选填" class="mt-field" />
        <div style="display: flex; gap: 8px">
          <van-button block round plain @click="mtEditingId = null; mtForm.email = ''; mtForm.label = ''">取消</van-button>
          <van-button block round type="primary" :loading="mtSaving" @click="saveMt">保存</van-button>
        </div>
      </div>
    </van-popup>

    <!-- 组织信息编辑 -->
    <van-popup v-model:show="showOrgEdit" position="bottom" round>
      <div class="popup-title">组织信息</div>
      <van-cell-group inset>
        <van-field v-model="orgForm.name" label="名称" placeholder="组织名称" maxlength="30" />
        <van-field v-model="orgForm.description" label="简介" type="textarea" rows="1" autosize placeholder="组织简介（选填）" maxlength="200" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showOrgEdit = false">取消</van-button>
        <van-button block round type="primary" :loading="orgSaving" @click="saveOrg">保存</van-button>
      </div>
    </van-popup>

    <!-- 公示页验证强度 -->
    <van-popup v-model:show="showStrength" position="bottom" round>
      <van-picker
        v-model="strengthPick"
        title="公示页验证强度"
        :columns="STRENGTH_COLUMNS"
        :visible-item-count="6"
        @confirm="saveStrength"
        @cancel="showStrength = false"
      />
    </van-popup>

    <!-- 公示页验证有效期 -->
    <van-popup v-model:show="showTtl" position="bottom" round>
      <van-picker
        v-model="ttlPick"
        title="验证有效期"
        :columns="TTL_COLUMNS"
        :visible-item-count="6"
        @confirm="saveTtl"
        @cancel="showTtl = false"
      />
    </van-popup>

    <!-- 公示页访问密码 + 提示 -->
    <van-popup :show="showAccessCode" position="bottom" round :style="{ minHeight: '44vh' }" @update:show="(v: boolean) => !v && (showAccessCode = false)">
      <div class="popup-title">访问密码</div>
      <div class="ox-block">
        <van-field
          v-model="accessCodeForm.code"
          type="password"
          label="密码"
          placeholder="4-64 位；留空 = 不修改"
          clearable
        />
        <van-cell v-if="ctx.org?.publicAccessCodeSet" title="清除密码" label="关闭后访客无需密码即可访问" center>
          <template #right-icon>
            <van-switch v-model="accessCodeForm.clear" size="22" />
          </template>
        </van-cell>
        <div class="ox-label" style="padding-top: 12px">访问提示（访客端验证页展示；留空 = 默认文案）</div>
        <van-field
          v-model="accessCodeForm.hint"
          type="textarea"
          rows="2"
          autosize
          maxlength="200"
          placeholder="如：密码请联系管理员获取"
        />
      </div>
      <div class="popup-foot">
        <van-button block round plain @click="showAccessCode = false">取消</van-button>
        <van-button block round type="primary" :loading="orgSaving" @click="saveAccessCode">保存</van-button>
      </div>
    </van-popup>

    <!-- 导出本组织数据 -->
    <van-popup v-model:show="showOrgExport" position="bottom" round :style="{ minHeight: '46vh' }">
      <div class="popup-title">导出本组织数据</div>
      <div class="ox-block">
        <div class="ox-label">文件格式</div>
        <div class="ox-chips">
          <span class="ox-chip" :class="{ on: oxFormat === 'xlsx' }" @click="oxFormat = 'xlsx'">XLSX（多表）</span>
          <span class="ox-chip" :class="{ on: oxFormat === 'json' }" @click="oxFormat = 'json'">JSON（全量）</span>
          <span class="ox-chip" :class="{ on: oxFormat === 'csv' }" @click="oxFormat = 'csv'">CSV（单表）</span>
        </div>
      </div>
      <div v-if="oxFormat === 'csv'" class="ox-block">
        <div class="ox-label">数据集（CSV 为单表）</div>
        <div class="ox-chips">
          <span v-for="(label, key) in ORG_DATASETS" :key="key" class="ox-chip" :class="{ on: oxDataset === key }" @click="oxDataset = key">{{ label }}</span>
        </div>
      </div>
      <div class="ox-block">
        <div class="ox-label">时间范围（作用于流水/附件/日程/日程事件）</div>
        <RangeChips :start="oxStart" :end="oxEnd" :keys="['all', 'today', 'yesterday', '7d', '30d', 'lastWeek', 'lastMonth', 'year', 'custom']" @change="onOxRange" />
      </div>
      <div class="ox-block ox-arch">
        <span>包含存档数据</span>
        <van-switch v-model="oxIncludeArchived" size="20px" />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showOrgExport = false">取消</van-button>
        <van-button block round type="primary" icon="down" @click="doOrgExport">导出文件</van-button>
      </div>
    </van-popup>

    <!-- 时段表单 -->
    <van-popup v-model:show="showSlot" position="bottom" round>
      <div class="popup-title">{{ slotForm.id ? "编辑时段" : "新建时段" }}</div>
      <van-cell-group inset>
        <van-field v-model="slotForm.name" label="名称" placeholder="如：早自习" maxlength="30" />
        <van-field v-model="slotForm.startTime" label="开始" placeholder="HH:MM（选填）" />
        <van-field v-model="slotForm.endTime" label="结束" placeholder="HH:MM（选填）" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showSlot = false">取消</van-button>
        <van-button block round type="primary" :loading="loading" @click="saveSlot">保存</van-button>
      </div>
    </van-popup>

    <!-- 积分模板表单 -->
    <van-popup v-model:show="showTpl" position="bottom" round>
      <div class="popup-title">{{ tplForm.id ? "编辑积分模板" : "新建积分模板" }}</div>
      <van-cell-group inset>
        <van-field v-model="tplForm.name" label="名称" placeholder="如：课堂表现" maxlength="30" />
        <van-field v-model.number="tplForm.point" label="默认分值" type="number" step="any" placeholder="正=奖励 负=扣分" />
        <van-field v-model.number="tplForm.minPoint" label="下限" type="number" step="any" placeholder="选填，填后为范围模板" />
        <van-field v-model.number="tplForm.maxPoint" label="上限" type="number" step="any" placeholder="选填" />
        <van-field v-model="tplForm.description" label="说明" placeholder="选填" maxlength="100" />
      </van-cell-group>
      <div class="chips-sec">关联工作（选填，再次点击取消）</div>
      <div class="chips">
        <span v-for="w in workOptions" :key="w.id" class="chip" :class="{ on: tplForm.workTemplateId === w.id }" @click="toggleTplWork(w.id)">{{ w.name }}</span>
        <span v-if="!workOptions.length" class="chip-empty">请先在「工作模板」标签下创建</span>
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showTpl = false">取消</van-button>
        <van-button block round type="primary" :loading="loading" @click="saveTpl">保存</van-button>
      </div>
    </van-popup>

    <!-- 工作模板表单 -->
    <van-popup v-model:show="showWork" position="bottom" round>
      <div class="popup-title">{{ workForm.id ? "编辑工作模板" : "新建工作模板" }}</div>
      <van-cell-group inset>
        <van-field v-model="workForm.name" label="名称" placeholder="如：值日" maxlength="30" />
        <van-field v-model="workForm.description" label="说明" placeholder="描述该工作内容" maxlength="100" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showWork = false">取消</van-button>
        <van-button block round type="primary" :loading="loading" @click="saveWork">保存</van-button>
      </div>
    </van-popup>

    <!-- 分组表单 -->
    <van-popup v-model:show="showGroup" position="bottom" round>
      <div class="popup-title">{{ groupForm.id ? "编辑分组" : "新建分组" }}</div>
      <van-cell-group inset>
        <van-field v-model="groupForm.name" label="组名" placeholder="如：第一组" maxlength="30" />
        <van-field v-model="groupForm.description" label="说明" placeholder="选填" maxlength="100" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showGroup = false">取消</van-button>
        <van-button block round type="primary" :loading="loading" @click="saveGroup">保存</van-button>
      </div>
    </van-popup>

    <!-- 组员管理 -->
    <van-popup :show="showGm" position="bottom" round :style="{ height: '75vh' }" @update:show="(v: boolean) => !v && (showGm = false)">
      <div class="popup-title">组员管理 · {{ memberTarget?.name }}</div>
      <!-- 组员列表 -->
      <div class="gm-list">
        <van-swipe-cell v-for="m in memberTarget?.groupMembers ?? []" :key="m.orgMemberId">
          <div class="m-card gm-row" @click="changeGmWork(m)">
            <span class="gm-name">{{ m.orgMember?.name ?? m.orgMemberId }}</span>
            <van-tag plain type="primary">{{ works.find((w) => w.id === m.workTemplateId)?.name ?? "未设工作" }}</van-tag>
            <span class="gm-tip">点击换工作模板</span>
          </div>
          <template #right>
            <van-button square type="danger" text="移出" class="sq" @click="removeGm(m)" />
          </template>
        </van-swipe-cell>
        <van-empty v-if="!memberTarget?.groupMembers?.length" description="暂无组员" :image-size="50" />
      </div>
      <!-- 添加组员 -->
      <van-search v-model="gmSearch" placeholder="搜索成员加入" @update:model-value="onGmSearch" />
      <div class="gm-cands">
        <div v-for="m in gmCandidates" :key="m.id" class="gm-cand" @click="addGm(m)">
          <van-icon name="plus" color="#1989fa" /> {{ m.name }}
        </div>
      </div>
    </van-popup>

    <!-- 归档原因（时段/模板/工作/分组共用） -->
    <ArchiveReasonDialog v-model:show="showArchReason" title="归档" :message="archMsg" @confirm="confirmArchiveReason" />
  </div>
</template>

<style scoped>
/* 导出弹窗 */
.ox-block { padding: 10px 16px 2px; }
.ox-label { font-size: 12px; color: #969799; padding-bottom: 6px; }
.ox-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.ox-chip { padding: 6px 12px; border-radius: 999px; background: #f2f3f5; color: #323233; font-size: 13px; cursor: pointer; }
.ox-chip.on { background: #1989fa; color: #fff; }
.ox-arch { display: flex; align-items: center; justify-content: space-between; padding-top: 14px; }
.cfg-top { display: flex; align-items: center; justify-content: flex-end; gap: 8px; padding: 10px 16px 0; }
.cfg-top-label { font-size: 12px; color: #646566; }
.cfg-sec-title { padding: 14px 18px 6px; font-size: 13px; font-weight: 600; color: #646566; }
.cfg-list { padding: 10px 0 112px; }
.org-cfg { margin-top: 10px; }
.org-cfg :deep(.van-cell__label) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 46vw; }
.org-name { font-weight: 500; }
.cfg-row { display: flex; flex-direction: column; gap: 4px; cursor: pointer; }
.cfg-name { font-size: 15px; color: #323233; font-weight: 500; display: flex; align-items: center; gap: 8px; }
.cfg-point { font-weight: 700; color: #07c160; }
.cfg-point.minus { color: #ee0a24; }
.cfg-desc { font-size: 12px; color: #969799; }
.gm-count { transform: scale(0.9); }
.sq { height: 100%; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + max(var(--app-kb), var(--safe-bottom))); }
.gm-list { max-height: 34vh; overflow-y: auto; }
.gm-row { display: flex; align-items: center; gap: 10px; }
.gm-name { flex: 1; font-size: 15px; color: #323233; }
.gm-tip { font-size: 11px; color: #c8c9cc; }
.gm-cands { max-height: 22vh; overflow-y: auto; }
.gm-cand { padding: 10px 18px; font-size: 14px; color: #323233; display: flex; align-items: center; gap: 8px; }
.gm-cand:active { background: #f2f3f5; }
.chips-sec { font-size: 13px; font-weight: 600; color: #646566; padding: 14px 18px 8px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 0 16px 10px; }
.chip { padding: 7px 13px; border-radius: 16px; background: #fff; border: 1px solid #ebedf0; font-size: 13px; color: #323233; }
.chip.on { border-color: #1989fa; color: #1989fa; background: #e8f3ff; }
.chip-empty { font-size: 12px; color: #c8c9cc; }
</style>
