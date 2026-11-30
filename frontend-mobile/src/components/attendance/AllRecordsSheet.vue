<script setup lang="ts">
import { computed, ref } from "vue";
import { useOrgCtx } from "@app/stores/orgctx";
import { attendanceApi, type AttendanceRecord } from "@/api";
import { matchKeywords } from "@app/utils/search";
import { showToast } from "vant";
import DayGroups from "@app/components/DayGroups.vue";
import ArchiveReasonDialog from "@app/components/ArchiveReasonDialog.vue";
import HighlightText from "@app/components/HighlightText.vue";
import ReviewDialog from "./ReviewDialog.vue";
import EventsDialog from "./EventsDialog.vue";
import { dateLabel, hm, REVIEW_TAG, REVIEW_TEXT, REVIEW_TARGET_TAG, makeupAt, makeupText, noteClass, fmtLocal, weekRange } from "./shared";

/** 全员考勤弹层（管理/审核）：时间快捷段、成员/审核过滤、按天折叠列表、批量审核/归档/恢复 */
const props = defineProps<{ today: string }>();
const emit = defineEmits<{ changed: []; "pick-date": [] }>();

const ctx = useOrgCtx();
const canManage = computed(() => ctx.perm("org.attendance.manage"));
const canReview = computed(() => ctx.attendReview);
const canSeeMakeup = computed(() => canManage.value || canReview.value);

const show = ref(false);
const allLoading = ref(false);
const allGroupsActive = ref<string[]>([]);
const allMemberList = ref<{ id: string; name: string; userId: string | null }[]>([]);
const allReview = ref<string>("all");
/** 时间：快捷段（默认今天）+ 可选自定义范围，不强制选日期 */
type AllPreset = "today" | "yesterday" | "week" | "month" | "custom";
const allPreset = ref<AllPreset>("today");
const allRange = ref<[string, string]>([props.today, props.today]);
const TIME_PRESETS: { v: Exclude<AllPreset, "custom">; t: string }[] = [
  { v: "today", t: "今天" },
  { v: "yesterday", t: "昨天" },
  { v: "week", t: "本周" },
  { v: "month", t: "本月" },
];
function presetRange(v: Exclude<AllPreset, "custom">): [string, string] {
  const n = new Date();
  if (v === "today") return [fmtLocal(n), fmtLocal(n)];
  if (v === "yesterday") {
    const y = new Date(n);
    y.setDate(y.getDate() - 1);
    return [fmtLocal(y), fmtLocal(y)];
  }
  if (v === "week") return weekRange(fmtLocal(n));
  return [fmtLocal(new Date(n.getFullYear(), n.getMonth(), 1)), fmtLocal(n)];
}
function setAllPreset(v: Exclude<AllPreset, "custom">) {
  allPreset.value = v;
  allRange.value = presetRange(v);
  loadAllRecords();
}
const allRangeLabel = computed(() =>
  allRange.value[0] === allRange.value[1] ? dateLabel(allRange.value[0]) : `${dateLabel(allRange.value[0])} ~ ${dateLabel(allRange.value[1])}`
);
/** 成员过滤（空 = 全部）；选项来自 records 接口返回的组织成员 */
const allMemberIds = ref<string[]>([]);
const showAllMemberPick = ref(false);
const allMemberQ = ref("");
const allMembersFiltered = computed(() => {
  const q = allMemberQ.value.trim();
  return q ? allMemberList.value.filter((m) => matchKeywords(q, [m.name])) : allMemberList.value;
});
const allMemberLabel = computed(() =>
  allMemberIds.value.length === 0
    ? "全部成员"
    : allMemberIds.value.length === 1
      ? allMemberList.value.find((m) => m.id === allMemberIds.value[0])?.name ?? "1 名成员"
      : `${allMemberIds.value.length} 名成员`
);
function pickAllMember(id: string | null) {
  allMemberIds.value = id ? [id] : [];
  showAllMemberPick.value = false;
  loadAllRecords();
}
/** 审核状态筛选：全部改客户端过滤（除已归档走服务端），点击零请求无竞态。
 *  待审核 = 双方已打卡的完整记录；上班中 = 已打上班未打下班，可直接审核下班 */
const REVIEW_FILTERS = [
  { v: "all", t: "全部" },
  { v: "pending", t: "待审核" },
  { v: "onduty", t: "上班中" },
  { v: "done", t: "完成" },
  { v: "questioned", t: "未完成" },
  { v: "archived", t: "已归档" },
] as const;
function matchReviewFilter(r: AttendanceRecord): boolean {
  switch (allReview.value) {
    case "pending":
      // 默认待审核只列已提交完整（上班+下班）的记录；仍在上班中的在「上班中」处理
      return r.reviewStatus === "pending" && !!r.clockInAt && !!r.clockOutAt;
    case "onduty":
      return r.active !== false && !!r.clockInAt && !r.clockOutAt;
    case "done":
      return r.reviewStatus === "done";
    case "questioned":
      return r.reviewStatus === "questioned";
    default:
      return true;
  }
}
async function open() {
  show.value = true;
  allPreset.value = "today";
  allRange.value = [props.today, props.today];
  allBatch.value = false;
  allSel.value = [];
  allSelMap.value = new Map();
  await loadAllRecords();
}
/** 请求序号守卫：快速切范围/成员时旧响应后到不覆盖新数据 */
let allSeq = 0;
async function loadAllRecords() {
  const seq = ++allSeq;
  allLoading.value = true;
  try {
    /** 已归档视图：archived=1（仅看 active=false 的记录）；常规视图 active=true，审核状态/上班中全部客户端过滤 */
    const archivedView = allReview.value === "archived";
    const data = await attendanceApi.records(ctx.orgId!, {
      start: allRange.value[0],
      end: allRange.value[1],
      ...(archivedView ? { archived: true } : {}),
      ...(allMemberIds.value.length ? { orgMemberIds: allMemberIds.value.join(",") } : {}),
    });
    if (seq !== allSeq) return; // 已有更新的请求，丢弃本次旧响应
    allRawRecords.value = data.records;
    allNotes.value = data.notes ?? {};
    if (data.members?.length) allMemberList.value = data.members;
    // 选中集随列表重置，避免残留失效 id
    allSel.value = [];
    allSelMap.value = new Map();
    // ≤3 天全展开，更长范围默认折叠
    const days = [...new Set(allRecords.value.map((r) => r.date))];
    allGroupsActive.value = days.length > 0 && days.length <= 3 ? days : [];
  } catch (e) {
    if (seq === allSeq) showToast(e instanceof Error ? e.message : "加载失败");
  } finally {
    if (seq === allSeq) allLoading.value = false;
  }
}
/** 原始记录（服务端返回）→ 按当前筛选客户端过滤；切筛选即时无请求 */
const allRawRecords = ref<AttendanceRecord[]>([]);
const allRecords = computed(() =>
  allReview.value === "archived" ? allRawRecords.value : allRawRecords.value.filter(matchReviewFilter)
);
/** 切审核状态筛选：常规视图间纯客户端即时切换；进出已归档视图因服务端参数不同需重拉 */
function setReviewFilter(v: (typeof REVIEW_FILTERS)[number]["v"]) {
  if (allReview.value === v) return;
  const wasArchived = allReview.value === "archived";
  allReview.value = v;
  allSel.value = [];
  allSelMap.value = new Map();
  if ((v === "archived") !== wasArchived) void loadAllRecords();
}
/** 记录映射为 DayGroups 项（业务日=打卡日） */
const allLogs = computed(() => allRecords.value.map((r) => ({ ...r, createdAt: `${r.date}T00:00:00` })));
/** 每条记录的最新打卡备注（key = recordId） */
const allNotes = ref<Record<string, { in?: string; out?: string }>>({});
function noteOf(r: AttendanceRecord): string {
  const n = r.id ? allNotes.value[r.id] : undefined;
  return n?.in || n?.out || "";
}

/* ---------- 批量操作（批量审核/归档/恢复，交互对齐积分流水批量） ---------- */
const allBatch = ref(false);
const allSel = ref<string[]>([]);
/** 勾选行快照（行内标签/分类计数用） */
const allSelMap = ref<Map<string, AttendanceRecord>>(new Map());
const allSelCount = computed(() => allSel.value.length);
const allBatchAll = computed(() => allRecords.value.length > 0 && allSel.value.length === allRecords.value.length);
const allSelPending = computed(() => allSel.value.filter((id) => allSelMap.value.get(id)?.reviewStatus === "pending").length);
/** 选中的仍在上班中（未打下班）的记录数：审核将自动补下班 */
const allSelOnduty = computed(
  () => allSel.value.filter((id) => { const r = allSelMap.value.get(id); return r && r.clockInAt && !r.clockOutAt; }).length
);
const allSelActiveIds = computed(() => allSel.value.filter((id) => allSelMap.value.get(id)?.active !== false));
const allSelArchivedIds = computed(() => allSel.value.filter((id) => allSelMap.value.get(id)?.active === false));
function toggleAllBatch() {
  allBatch.value = !allBatch.value;
  if (!allBatch.value) {
    allSel.value = [];
    allSelMap.value = new Map();
  }
}
function allToggleRow(r: AttendanceRecord) {
  if (!r.id) return;
  const i = allSel.value.indexOf(r.id);
  if (i >= 0) allSel.value.splice(i, 1);
  else allSel.value.push(r.id);
  allSelMap.value = new Map(allRecords.value.filter((x) => x.id && allSel.value.includes(x.id)).map((x) => [x.id!, x]));
}
function allToggleSelAll() {
  if (allBatchAll.value) {
    allSel.value = [];
    allSelMap.value = new Map();
  } else {
    allSel.value = allRecords.value.filter((r) => r.id).map((r) => r.id!);
    allSelMap.value = new Map(allRecords.value.filter((r) => r.id).map((r) => [r.id!, r]));
  }
}
function allIsSel(r: AttendanceRecord) {
  return !!r.id && allSel.value.includes(r.id);
}

/* ---------- 审核 / 归档 / 流水详情 ---------- */
const reviewRef = ref<InstanceType<typeof ReviewDialog> | null>(null);
const eventsRef = ref<InstanceType<typeof EventsDialog> | null>(null);
function openReview(r: AttendanceRecord) {
  reviewRef.value?.open(r);
}
function openReviewBatch() {
  // 传记录快照（含上下班状态）供弹窗统计「上班中」提示
  reviewRef.value?.openBatch(
    allSel.value.map((id) => allSelMap.value.get(id)).filter((r): r is AttendanceRecord => !!r && r.reviewStatus === "pending")
  );
}
function openEvents(r: AttendanceRecord) {
  eventsRef.value?.open(r);
}
/** 归档/恢复（单条走批量端点；归档同步归档关联积分流水，恢复原因写入流水备注） */
const archDlg = ref<{ show: boolean; active: boolean; ids: string[] }>({ show: false, active: false, ids: [] });
const archMsg = computed(() =>
  archDlg.value.active
    ? `恢复后记录回显，其关联积分流水同步恢复（备注=恢复原因）。`
    : `归档后记录从列表隐藏，其关联积分流水同步归档、余额重算。`
);
const archSaving = ref(false);
function openArchive(ids: string[], active: boolean) {
  if (!ids.length) return showToast(active ? "请先勾选已归档记录" : "请先勾选可归档的记录");
  archDlg.value = { show: true, active, ids };
}
async function confirmArchive(reason: string) {
  if (!ctx.orgId || archSaving.value) return;
  archSaving.value = true;
  try {
    const data = await attendanceApi.recordBatch({
      orgId: ctx.orgId,
      recordIds: archDlg.value.ids,
      active: archDlg.value.active,
      reason,
    });
    showToast({
      type: data.failCount ? "warning" : "success",
      message: data.failCount ? `成功 ${data.okCount} · 失败 ${data.failCount}` : archDlg.value.active ? "已恢复" : "已归档",
    });
    archDlg.value.show = false;
    emit("changed");
    loadAllRecords();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  } finally {
    archSaving.value = false;
  }
}
function onReviewed() {
  emit("changed");
  loadAllRecords();
}

/** 日历确认回调（自定义日期范围，日历实例留在 view） */
function setRange(range: [string, string]) {
  allPreset.value = "custom";
  allRange.value = range;
  loadAllRecords();
}
function pickCustomRange() {
  if (allPreset.value === "custom") setAllPreset("today");
  else emit("pick-date");
}
defineExpose({ open, setRange, openReview });
</script>

<template>
  <van-popup :show="show" position="bottom" round :style="{ height: '80vh' }" @update:show="(v: boolean) => !v && (show = false)">
    <div class="popup-title">
      全员考勤
      <span class="title-batch" :class="{ on: allBatch }" @click="toggleAllBatch">{{ allBatch ? "取消" : "批量" }}</span>
    </div>
    <div class="popup-body" :class="{ 'has-bar': allBatch }">
      <!-- 时间：快捷段默认今天，自定义可选范围（不强制选日期） -->
      <div class="pt-dates">
        <span v-for="p in TIME_PRESETS" :key="p.v" class="chip" :class="{ on: allPreset === p.v }" @click="setAllPreset(p.v)">{{ p.t }}</span>
        <span class="chip" :class="{ on: allPreset === 'custom' }" @click="pickCustomRange">
          {{ allPreset === 'custom' ? allRangeLabel : '自定义' }}
          <van-icon v-if="allPreset === 'custom'" name="cross" class="chip-x" @click.stop="setAllPreset('today')" />
          <van-icon v-else name="arrow-down" style="margin-left: 4px" />
        </span>
      </div>
      <!-- 审核状态筛选：全部客户端过滤，点击即时切换（fade 过渡） -->
      <div class="pt-dates">
        <span class="chip" :class="{ on: allMemberIds.length > 0 }" @click="showAllMemberPick = true">
          {{ allMemberLabel }}<van-icon name="arrow-down" style="margin-left: 4px" />
        </span>
        <span v-for="f in REVIEW_FILTERS" :key="f.v" class="chip" :class="{ on: allReview === f.v }" @click="setReviewFilter(f.v)">{{ f.t }}</span>
      </div>
      <div v-if="allLoading && !allRecords.length" class="no-records">加载中…</div>
      <div v-else-if="allLoading" class="list-refreshing"><van-loading size="14" /> 正在刷新…</div>
      <Transition name="fade" mode="out-in">
        <div :key="`${allReview}-${allRange.join('~')}-${allMemberIds.join(',')}`">
          <div v-if="!allRecords.length" class="no-records">{{ allRangeLabel }} 暂无{{ allReview === 'onduty' ? '上班中' : '' }}记录</div>
          <DayGroups v-else v-model:active="allGroupsActive" class="all-recs" :logs="allLogs" :show-meta="false">
            <template #row="{ log }">
              <div class="rec-row" :class="{ archived: log.active === false }" @click="allBatch && log.id ? allToggleRow(log as AttendanceRecord) : openEvents(log as AttendanceRecord)">
                <span v-if="allBatch" class="batch-check" :class="{ on: allIsSel(log as AttendanceRecord) }" @click.stop="allToggleRow(log as AttendanceRecord)"><van-icon v-if="allIsSel(log as AttendanceRecord)" name="success" /></span>
                <div class="rec-main">
                  <div class="rec-date">
                    {{ (log.orgMember as any)?.name ?? "?" }}
                    <span v-if="log.slotName" class="rec-slot">{{ log.slotName }}</span>
                    <van-tag v-if="log.active !== false && log.clockInAt && !log.clockOutAt" color="#fdf3e7" text-color="#b45309">上班中</van-tag>
                    <van-tag v-if="canSeeMakeup && makeupAt(log as AttendanceRecord)" type="warning" plain>补卡</van-tag>
                  </div>
                  <div class="rec-times">
                    <span class="clock-chip" :class="{ on: !!log.clockInAt }"><i>上</i>{{ hm(log.clockInAt) }}</span>
                    <span class="clock-chip" :class="{ on: !!log.clockOutAt }"><i>下</i>{{ hm(log.clockOutAt) }}</span>
                  </div>
                  <div v-if="canSeeMakeup && makeupAt(log as AttendanceRecord)" class="rec-note makeup">{{ makeupText(log as AttendanceRecord) }}<template v-if="noteOf(log as AttendanceRecord)"> · 原因：{{ noteOf(log as AttendanceRecord) }}</template></div>
                  <div v-else-if="noteOf(log as AttendanceRecord)" class="rec-note" :class="noteClass(noteOf(log as AttendanceRecord))"><i>原因：</i>{{ noteOf(log as AttendanceRecord) }}</div>
                  <div v-if="log.archiveReason" class="rec-arch-reason">归档原因：{{ log.archiveReason }}</div>
                </div>
                <div class="rec-right" @click.stop>
                  <van-tag v-if="log.reviewStatus" :type="(REVIEW_TAG[log.reviewStatus] as 'success')" plain>{{ REVIEW_TEXT[log.reviewStatus] }}</van-tag>
                  <van-tag v-if="log.active === false" type="default" plain>已归档</van-tag>
                  <van-tag v-else-if="log.reviewTarget" :type="(REVIEW_TARGET_TAG[log.reviewTarget]?.type ?? 'warning') as 'primary'" plain>{{ REVIEW_TARGET_TAG[log.reviewTarget]?.text ?? "整条记录" }}</van-tag>
                  <span v-if="canReview && log.active !== false && log.reviewStatus === 'pending'" class="rec-review" @click="openReview(log as AttendanceRecord)">
                    {{ log.clockInAt && !log.clockOutAt ? "直接下班" : "审核" }}
                  </span>
                  <span v-if="canReview && log.active !== false && log.reviewStatus && log.reviewStatus !== 'pending'" class="rec-arch" @click="openArchive([log.id as string], false)">归档</span>
                  <span v-if="canReview && log.active === false" class="rec-arch" @click="openArchive([log.id as string], true)">恢复</span>
                  <span v-if="log.clockInBy && log.clockInBy.id !== log.orgMemberId" class="rec-proxy">{{ log.clockInBy.name }}代</span>
                </div>
              </div>
            </template>
          </DayGroups>
          <div v-if="allRecords.length && !allBatch" class="rec-tip">
            {{ allReview === 'onduty' ? '点「直接下班」为该成员审核并标记下班（时间=审核时刻）' : '点记录查看流水；审核后可重复审核覆盖结论' }}
          </div>
        </div>
      </Transition>
    </div>
    <!-- 批量操作栏（弹窗内底部） -->
    <div v-if="allBatch" class="batch-bar">
      <div class="batch-left" @click="allToggleSelAll">
        <span class="batch-check" :class="{ on: allBatchAll }"><van-icon v-if="allBatchAll" name="success" /></span>
        全选({{ allSelCount }})
      </div>
      <div class="batch-btns">
        <van-button v-if="allReview !== 'archived'" size="small" type="primary" round :disabled="!allSelPending" @click="openReviewBatch">{{ allReview === 'onduty' ? '审核下班' : '审核' }}({{ allSelPending }})</van-button>
        <van-button v-if="allReview !== 'archived'" size="small" type="danger" round :disabled="!allSelActiveIds.length" @click="openArchive(allSelActiveIds, false)">归档({{ allSelActiveIds.length }})</van-button>
        <van-button size="small" type="success" round :disabled="!allSelArchivedIds.length" @click="openArchive(allSelArchivedIds, true)">恢复({{ allSelArchivedIds.length }})</van-button>
      </div>
    </div>
  </van-popup>

  <!-- 全员考勤：筛选成员 -->
  <van-popup :show="showAllMemberPick" position="bottom" round :style="{ height: '60vh' }" @update:show="(v: boolean) => !v && (showAllMemberPick = false)">
    <div class="popup-title">筛选成员</div>
    <div class="popup-body">
      <van-search v-model="allMemberQ" placeholder="搜索成员姓名" />
      <div class="pt-list">
        <div class="pt-row" @click="pickAllMember(null)">
          <div class="pt-avatar all"><van-icon name="friends-o" /></div>
          <div class="pt-info">
            <div class="pt-name-line"><span class="pt-name">全部成员</span></div>
          </div>
          <van-icon v-if="!allMemberIds.length" name="success" class="pt-check" />
        </div>
        <div v-for="m in allMembersFiltered" :key="m.id" class="pt-row" @click="pickAllMember(m.id)">
          <div class="pt-avatar">{{ m.name.slice(0, 1) }}</div>
          <div class="pt-info">
            <div class="pt-name-line">
              <span class="pt-name"><HighlightText :text="m.name" :query="allMemberQ" /></span>
              <van-tag v-if="!m.userId" plain type="warning">未绑定账号</van-tag>
            </div>
          </div>
          <van-icon v-if="allMemberIds[0] === m.id" name="success" class="pt-check" />
        </div>
        <van-empty v-if="!allMembersFiltered.length" :description="allMemberQ ? `没有找到「${allMemberQ}」` : '无匹配成员'" />
      </div>
    </div>
  </van-popup>

  <!-- 审核 / 流水详情 / 归档原因 -->
  <ReviewDialog ref="reviewRef" :setting="ctx.attendSetting" :today="today" @success="onReviewed" />
  <EventsDialog ref="eventsRef" v-model:can-see-makeup="canSeeMakeup" v-model:notes="allNotes" />
  <ArchiveReasonDialog
    v-model:show="archDlg.show"
    :title="archDlg.active ? '恢复考勤记录' : '归档考勤记录'"
    :message="archMsg"
    :confirm-text="archDlg.active ? '确认恢复' : '确认归档'"
    :confirm-type="archDlg.active ? 'primary' : 'danger'"
    :placeholder="archDlg.active ? '请填写恢复原因（必填，将记入该记录关联积分流水的备注）' : '请填写归档原因（必填，将记入归档记录）'"
    @confirm="confirmArchive"
  />
</template>

<style src="./dialogs.css"></style>
