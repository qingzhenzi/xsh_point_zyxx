<script setup lang="ts">
/** 归档数据中心：成员/积分模板/工作模板/时段/分组/日程/日程申请/任务/考勤记录 恢复（对齐桌面 OrgArchived） */
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { attendanceApi, orgApi, type OrgMember, type PointTemplate, type WorkTemplate, type TimeSlot, type GroupPreset, type Schedule, type ScheduleChangeRequest, type ScheduledTask, type AttendanceRecord } from "@/api";
import { useOrgCtx } from "@app/stores/orgctx";
import { useSafeBack } from "@app/composables/navigation";
import { useLatest } from "@app/composables/latest";
import ArchiveReasonDialog from "@app/components/ArchiveReasonDialog.vue";

const onBack = useSafeBack();

const router = useRouter();
const ctx = useOrgCtx();
/** 竞态守卫：快速切归档分区 tab 时旧响应丢弃 */
const L = useLatest();

type Kind = "members" | "templates" | "works" | "slots" | "groups" | "schedules" | "requests" | "tasks" | "attendance";
const KINDS: { key: Kind; label: string }[] = [
  { key: "members", label: "成员" },
  { key: "templates", label: "积分模板" },
  { key: "works", label: "工作模板" },
  { key: "slots", label: "时段" },
  { key: "groups", label: "分组" },
  { key: "schedules", label: "日程" },
  { key: "requests", label: "日程申请" },
  { key: "tasks", label: "任务" },
  { key: "attendance", label: "考勤" },
];

const tab = ref<Kind>("members");
const loading = ref(false);
const selected = ref<Set<string>>(new Set());

const members = ref<OrgMember[]>([]);
const templates = ref<PointTemplate[]>([]);
const works = ref<WorkTemplate[]>([]);
const slots = ref<TimeSlot[]>([]);
const groups = ref<GroupPreset[]>([]);
const schedules = ref<Schedule[]>([]);
const requests = ref<ScheduleChangeRequest[]>([]);
const tasks = ref<ScheduledTask[]>([]);
const attendance = ref<AttendanceRecord[]>([]);
const ATT_STATUS_TEXT: Record<string, string> = { normal: "正常", late: "迟到", early: "早退", late_early: "迟到+早退" };

const currentList = computed<readonly { id: string }[]>(() => {
  switch (tab.value) {
    case "members": return members.value;
    case "templates": return templates.value;
    case "works": return works.value;
    case "slots": return slots.value;
    case "groups": return groups.value;
    case "schedules": return schedules.value;
    case "requests": return requests.value;
    case "tasks": return tasks.value;
    case "attendance": return attendance.value;
  }
});

async function loadSection(kind: Kind) {
  if (!ctx.orgId) return;
  const s = L.begin();
  loading.value = true;
  try {
    switch (kind) {
      case "members": members.value = (await orgApi.listUsers(ctx.orgId, { page: 1, pageSize: 200, active: false, sort: "name", order: "asc" })).list; break;
      case "templates": templates.value = (await orgApi.listTemplates(ctx.orgId, { page: 1, pageSize: 200, active: false })).list; break;
      case "works": works.value = (await orgApi.listWorks(ctx.orgId, { page: 1, pageSize: 200, active: false })).list; break;
      case "slots": slots.value = (await orgApi.listTimeSlots(ctx.orgId, { page: 1, pageSize: 200, active: false })).list; break;
      case "groups": groups.value = (await orgApi.listGroups(ctx.orgId, { page: 1, pageSize: 200, active: false })).list; break;
      case "schedules": schedules.value = (await orgApi.schedule.list(ctx.orgId, { page: 1, pageSize: 200, active: "false" })).list; break;
      case "requests": requests.value = (await orgApi.scheduleRequest.list(ctx.orgId, { page: 1, pageSize: 200, active: "false", status: "all" })).list; break;
      case "tasks": tasks.value = (await orgApi.scheduleTask.list(ctx.orgId, { page: 1, pageSize: 200, active: "false" })).list; break;
      case "attendance": attendance.value = (await attendanceApi.records(ctx.orgId, { archived: true })).records; break;
    }
  } catch (e) {
    if (L.is(s)) showToast(e instanceof Error ? e.message : "加载失败");
  } finally {
    if (L.is(s)) loading.value = false;
  }
}

function switchTab(k: Kind) {
  tab.value = k;
  selected.value.clear();
  loadSection(k);
}

/* ---------- 行文案 ---------- */
function rowTitle(item: { id: string }): string {
  const any = item as unknown as Record<string, unknown>;
  if (tab.value === "attendance") {
    const r = item as AttendanceRecord;
    return `${r.orgMember?.name ?? "成员"} · ${r.date}`;
  }
  if (any.name) return any.name as string;
  if (any.title) return any.title as string;
  if (any.content) return String(any.content).slice(0, 24);
  return item.id.slice(0, 8);
}
function rowSub(item: { id: string }): string {
  const any = item as unknown as Record<string, unknown>;
  if (tab.value === "attendance") {
    const r = item as AttendanceRecord;
    return `${r.slotName || "固定班次"} · ${ATT_STATUS_TEXT[r.status] ?? r.status} · 归档原因：${r.archiveReason ?? "—"}`;
  }
  if (tab.value === "members") return `归档原因：${(any.archiveReason as string) ?? "—"}`;
  if (tab.value === "templates") return `分值 ${any.point} · ${(any.archiveReason as string) ?? "—"}`;
  if (tab.value === "schedules") return `状态 ${any.status} · ${(any.archiveReason as string) ?? "—"}`;
  if (tab.value === "requests") return `${any.status === "approved" ? "已通过" : any.status === "rejected" ? "已驳回" : "待处理"}`;
  if (tab.value === "tasks") return `${any.triggerType} · ${(any.archiveReason as string) ?? "—"}`;
  return (any.archiveReason as string) ?? "—";
}

/* ---------- 恢复 ---------- */
async function restore(kind: Kind, id: string) {
  const actions: Record<Kind, () => Promise<unknown>> = {
    members: () => orgApi.updateUser(id, { active: true }),
    templates: () => orgApi.updateTemplate(id, { active: true }),
    works: () => orgApi.updateWork(id, { active: true }),
    slots: () => orgApi.updateTimeSlot(id, { active: true }),
    groups: () => orgApi.updateGroup(id, { active: true }),
    schedules: () => orgApi.schedule.archive(id, true),
    requests: () => orgApi.scheduleRequest.archive(id, true),
    tasks: () => orgApi.scheduleTask.archive(id, true),
    attendance: async () => null, // 走 askAttendanceRestore（恢复原因必填），不会到达
  };
  try {
    await actions[kind]();
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "已恢复" });
    selected.value.delete(id);
    loadSection(kind);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "恢复失败");
  }
}

async function restoreOne(item: { id: string }) {
  if (tab.value === "attendance") {
    askAttendanceRestore([item.id]); // 考勤恢复需填写原因，直接弹原因框
    return;
  }
  try {
    await showConfirmDialog({ title: "恢复数据", message: `恢复「${rowTitle(item)}」？` });
  } catch {
    return;
  }
  restore(tab.value, item.id);
}

async function restoreSelected() {
  const ids = [...selected.value];
  if (!ids.length) return;
  if (tab.value === "attendance") {
    askAttendanceRestore(ids);
    return;
  }
  try {
    await showConfirmDialog({ title: "批量恢复", message: `确定恢复选中的 ${ids.length} 项？` });
  } catch {
    return;
  }
  let ok = 0;
  for (const id of ids) {
    try {
      await restore(tab.value, id);
      ok++;
    } catch {
      /* keep going */
    }
  }
  showToast(`已恢复 ${ok}/${ids.length}`);
}

/* ---------- 考勤记录恢复（原因必填，同步恢复其关联积分流水） ---------- */
const attReasonShow = ref(false);
const attReasonMsg = ref("");
const attPendingIds = ref<string[]>([]);
function askAttendanceRestore(ids: string[]) {
  attPendingIds.value = ids;
  attReasonMsg.value =
    ids.length > 1
      ? `恢复选中的 ${ids.length} 条考勤记录，同步恢复其关联积分流水`
      : "恢复后记录回显，恢复原因将写入其关联积分流水的备注";
  attReasonShow.value = true;
}
async function onAttendanceRestoreConfirm(reason: string) {
  const ids = attPendingIds.value;
  attReasonShow.value = false;
  if (!ids.length || !ctx.orgId) return;
  try {
    const r = await attendanceApi.recordBatch({ orgId: ctx.orgId, recordIds: ids, active: true, reason: reason.trim().slice(0, 100) });
    const fail = r.results.filter((x) => !x.ok);
    if (fail.length) showToast(`成功 ${r.okCount} 条，失败 ${fail.length} 条：${fail[0].error ?? ""}`);
    else showToast({ type: "success", message: `已恢复 ${r.okCount} 条考勤记录` });
    for (const id of ids) selected.value.delete(id);
    selected.value = new Set(selected.value);
    loadSection("attendance");
  } catch (e) {
    showToast(e instanceof Error ? e.message : "恢复失败");
  }
}

function toggleSel(id: string) {
  if (selected.value.has(id)) selected.value.delete(id);
  else selected.value.add(id);
  selected.value = new Set(selected.value);
  navigator.vibrate?.(5);
}

onMounted(() => loadSection(tab.value));
</script>

<template>
  <div>
    <van-nav-bar title="归档数据" left-arrow fixed placeholder @click-left="onBack" />
    <van-tabs v-model:active="tab" shrink sticky @change="(k: string | number) => switchTab(k as Kind)">
      <van-tab v-for="k in KINDS" :key="k.key" :title="k.label" :name="k.key" />
    </van-tabs>

    <div v-if="selected.size" class="batch-bar">
      <span>已选 {{ selected.size }} 项</span>
      <van-button size="small" round type="primary" @click="restoreSelected">批量恢复</van-button>
    </div>

<div v-if="loading" class="sk-skeleton" aria-hidden="true">
      <div v-for="n in 4" :key="n" class="sk-row">
        <div class="sk-block round" style="width: 40px; height: 40px; flex-shrink: 0" />
        <div style="flex: 1">
          <div class="sk-block" style="height: 14px; width: 55%; margin-bottom: 8px" />
          <div class="sk-block" style="height: 12px; width: 85%" />
        </div>
      </div>
    </div>
    <div v-else class="arch-list">
      <div v-for="item in currentList" :key="item.id" class="m-card arch-row" @click="toggleSel(item.id)">
        <van-icon :name="selected.has(item.id) ? 'checked' : 'circle'" :color="selected.has(item.id) ? '#1989fa' : '#c8c9cc'" size="20" />
        <div class="arch-info">
          <div class="arch-title">{{ rowTitle(item) }}</div>
          <div class="arch-sub">{{ rowSub(item) }}</div>
        </div>
        <van-button size="small" round plain type="primary" @click.stop="restoreOne(item)">恢复</van-button>
      </div>
      <van-empty v-if="!currentList.length" description="暂无归档数据" :image-size="70" />
    </div>

    <div class="foot-hint safe-bottom">点击卡片多选，按钮单独恢复。恢复成员/模板等立即生效。</div>

    <ArchiveReasonDialog
      v-model:show="attReasonShow"
      title="恢复考勤记录"
      :message="attReasonMsg"
      confirm-text="确认恢复"
      confirm-type="primary"
      placeholder="请填写恢复原因（必填，将记入该记录关联积分流水的备注）"
      @confirm="onAttendanceRestoreConfirm"
    />
  </div>
</template>

<style scoped>
.batch-bar { display: flex; align-items: center; justify-content: space-between; padding: 10px 16px; background: #e8f3ff; }
.batch-bar span { font-size: 13px; color: #1989fa; }
.arch-list { padding: 10px 0 30px; }
.arch-row { display: flex; align-items: center; gap: 12px; cursor: pointer; }
.arch-row:active { background: #f2f3f5; }
.arch-info { flex: 1; min-width: 0; }
.arch-title { font-size: 15px; color: #323233; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.arch-sub { font-size: 12px; color: #969799; margin-top: 2px; }
.foot-hint { font-size: 11px; color: #c8c9cc; text-align: center; padding: 14px 20px; }
</style>
