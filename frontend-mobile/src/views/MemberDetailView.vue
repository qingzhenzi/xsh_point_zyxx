<script setup lang="ts">
/** 成员详情：余额/统计/趋势/时段统计/发分(附件+时段)/编辑(手机邮箱)/绑定/流水(日期筛选+附件详情) */
import { computed, onMounted, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { orgApi, systemApi, type PointTemplate, type PointLog, type TimeSlot, type PermDef } from "@/api";
import { fmtDate } from "@app/utils/datetime";
import { useOrgCtx } from "@app/stores/orgctx";
import FilesUpload from "@app/components/FilesUpload.vue";
import PointField from "@app/components/PointField.vue";
import PointAttaches from "@app/components/PointAttaches.vue";
import TrendBars from "@app/components/TrendBars.vue";
import ArchiveReasonDialog from "@app/components/ArchiveReasonDialog.vue";
import PermEditor from "@app/components/PermEditor.vue";
import { useSafeBack } from "@app/composables/navigation";
import { loadAwardLast, saveAwardLast } from "@app/utils/awardCache";
import { invalidatePointCaches } from "@app/utils/dataCache";

const onBack = useSafeBack();

const route = useRoute();
const router = useRouter();
const ctx = useOrgCtx();
const memberId = route.params.id as string;

/** stats.user 组装的轻量档案（单成员获取走 stats 接口） */
interface MemberProfile { id: string; name: string; description: string | null; active: boolean; boundEmail: string | null; phone: string | null }
const member = ref<MemberProfile | null>(null);
const stats = ref<Awaited<ReturnType<typeof orgApi.memberStats>> | null>(null);
const loading = ref(true);
const active = ref("active"); // 流水已归档过滤（van-tab name）

async function load() {
  loading.value = true;
  try {
    const s = await orgApi.memberStats(memberId);
    stats.value = s;
    member.value = {
      id: s.user.id,
      name: s.user.name,
      description: s.user.description,
      active: s.user.active,
      boundEmail: s.user.boundEmail,
      phone: s.user.phone ?? null,
    };
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  } finally {
    loading.value = false;
  }
}

/* ---------- 发分 ---------- */
const showIssue = ref(false);
const templates = ref<PointTemplate[]>([]);
const slots = ref<TimeSlot[]>([]);
const issueForm = ref({ tplId: "", point: undefined as number | undefined, note: "", slotId: "", logDate: "" });
/** 发生日期：项目统一 van-calendar（替代原生 type=date） */
const showIssueCal = ref(false);
const issueCalMin = new Date(new Date().getFullYear() - 5, 0, 1);
const issueCalMax = new Date(new Date().getFullYear() + 1, 11, 31);
function onIssueDateConfirm(d: Date | Date[]) {
  const x = d as Date;
  issueForm.value.logDate = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  showIssueCal.value = false;
}
// 切到固定分模板时，分值自动对齐模板（避免残留其他模板/自定义分值，提交被服务端范围校验拒绝）
watch(
  () => issueForm.value.tplId,
  (id) => {
    const t = id ? tplMeta(id) : null;
    if (t && t.minPoint == null && t.maxPoint == null) issueForm.value.point = t.point;
  }
);
const issueFiles = ref<File[]>([]);
const issueSaving = ref(false);

async function openIssue() {
  const last = loadAwardLast(ctx.orgId);
  issueForm.value = { tplId: "", point: undefined, note: "", slotId: last.slotId ?? "", logDate: last.logDate ?? "" };
  issueFiles.value = [];
  if (!templates.value.length || !slots.value.length) {
    const [t, s] = await Promise.all([
      templates.value.length
        ? Promise.resolve({ list: templates.value })
        : orgApi.listTemplates(ctx.orgId!, { page: 1, pageSize: 100, active: true }).catch(() => ({ list: [] as PointTemplate[] })),
      slots.value.length
        ? Promise.resolve({ list: slots.value })
        : orgApi.listTimeSlots(ctx.orgId!, { page: 1, pageSize: 100, active: true }).catch(() => ({ list: [] as TimeSlot[] })),
    ]);
    templates.value = t.list;
    slots.value = s.list;
  }
  // 缓存时段已失效（归档/删除）则回退为不指定
  if (issueForm.value.slotId && !slots.value.some((x) => x.id === issueForm.value.slotId)) issueForm.value.slotId = "";
  showIssue.value = true;
}

const tplMeta = (id: string) => templates.value.find((t) => t.id === id);
const needCustom = computed(() => {
  const t = tplMeta(issueForm.value.tplId);
  return !!t && (t.minPoint != null || t.maxPoint != null) && issueForm.value.point == null;
});

async function doIssue() {
  const t = tplMeta(issueForm.value.tplId);
  // 0 分合法（仅记录操作），只拦未选模板且未填分值
  if (!t && issueForm.value.point == null) return showToast("请选择模板或填写分值");
  if (needCustom.value) return showToast("该模板为范围模板，需填写分值");
  issueSaving.value = true;
  try {
    // 后端 action 固定为 "add"，正负由 point 符号决定（与桌面端/快速发分一致）
    await orgApi.execPoint(
      {
        orgId: ctx.orgId!,
        orgMemberId: memberId,
        action: "add",
        point: issueForm.value.point ?? t!.point,
        note: issueForm.value.note.trim() || undefined,
        pointTemplateId: issueForm.value.tplId || undefined,
        timeSlotId: issueForm.value.slotId || undefined,
        ...(issueForm.value.logDate && { logDate: issueForm.value.logDate }),
      },
      issueFiles.value.length ? issueFiles.value : undefined
    );
    // 记住本次使用的时段/发生日期，方便连续发分时复用
    saveAwardLast(ctx.orgId, { slotId: issueForm.value.slotId, logDate: issueForm.value.logDate });
    invalidatePointCaches(ctx.orgId);
    navigator.vibrate?.(20);
    showToast({ type: "success", message: `发放成功${issueForm.value.logDate ? `（流水归入 ${issueForm.value.logDate}）` : ""}` });
    showIssue.value = false;
    load();
    if (logsLoaded.value) loadLogs(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "发放失败");
  } finally {
    issueSaving.value = false;
  }
}

/** 快捷跳转：积分流水页（带成员过滤，支持完整筛选/归档/导出） */
function goAllLogs() {
  router.push({ path: "/org-logs", query: { member: memberId, memberName: member.value?.name ?? "" } });
}

/* ---------- 编辑 / 归档 ---------- */
const showEdit = ref(false);
const editForm = ref({ name: "", description: "", phone: "", email: "" });
function openEdit() {
  if (!member.value) return;
  editForm.value = {
    name: member.value.name,
    description: member.value.description ?? "",
    phone: member.value.phone ?? "",
    email: "",
  };
  showEdit.value = true;
}
async function saveEdit() {
  if (!editForm.value.name.trim()) return showToast("请输入姓名");
  try {
    await orgApi.updateUser(memberId, {
      orgId: ctx.orgId!,
      name: editForm.value.name.trim(),
      description: editForm.value.description.trim() || null,
      phone: editForm.value.phone.trim() || null,
    });
    showToast({ type: "success", message: "已保存" });
    showEdit.value = false;
    load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  }
}

/* ---------- 成员级权限（日程创建/审核、积分申请/审核、上班代打卡；仅绑定账号生效） ---------- */
const memberPermCatalog = ref<PermDef[]>([]);
const showPerms = ref(false);
const permKeys = ref<string[]>([]);
const permSaving = ref(false);
const permLabels = computed(() =>
  permKeys.value.map((k) => memberPermCatalog.value.find((p) => p.key === k)?.label ?? k).join("、")
);
async function openPerms() {
  if (!member.value) return;
  if (!memberPermCatalog.value.length) {
    try {
      memberPermCatalog.value = (await systemApi.getPermissions()).member;
    } catch {
      memberPermCatalog.value = [];
    }
  }
  // 从 stats.user 原始 JSON 串解析已选键（白名单外键忽略）
  let saved: string[] = [];
  try {
    const raw = (stats.value?.user as { permissions?: string | null } | null)?.permissions;
    saved = raw ? (JSON.parse(raw) as string[]) : [];
  } catch {
    saved = [];
  }
  const valid = new Set(memberPermCatalog.value.map((p) => p.key));
  permKeys.value = saved.filter((k) => valid.has(k));
  showPerms.value = true;
}
async function savePerms() {
  permSaving.value = true;
  try {
    await orgApi.updateUser(memberId, { orgId: ctx.orgId!, permissions: permKeys.value });
    showToast({ type: "success", message: "权限已保存" });
    showPerms.value = false;
    load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    permSaving.value = false;
  }
}

/* ---------- 归档/恢复（成员/流水共用原因弹窗；原因必填，恢复原因作为该得分的最新备注） ---------- */
type ArchKind = "log" | "member";
const showArch = ref(false);
const archKind = ref<ArchKind>("log");
const archMode = ref<"archive" | "restore">("archive");
const archLog = ref<PointLog | null>(null);
const archMsg = computed(() => {
  if (archKind.value === "member") {
    return member.value ? `归档「${member.value.name}」？归档后不参与统计与列表，积分与历史流水保留。` : "";
  }
  const l = archLog.value;
  if (!l) return "";
  const name = l.orgMember?.name ?? member.value?.name ?? "";
  return archMode.value === "restore"
    ? `恢复「${name}」的 ${l.point > 0 ? "+" : ""}${l.point} 分记录？恢复原因将作为该得分的最新备注。`
    : `归档「${name}」的 ${l.point > 0 ? "+" : ""}${l.point} 分记录？归档后不计入余额。`;
});
const archDialogTitle = computed(() =>
  archKind.value === "member" ? "归档成员" : archMode.value === "restore" ? "恢复流水" : "归档流水"
);
const archDialogPlaceholder = computed(() =>
  archMode.value === "restore" ? "填写恢复原因（作为该得分的最新备注）" : "填写归档原因"
);
const archDialogConfirmText = computed(() =>
  archKind.value === "log" && archMode.value === "restore" ? "确认恢复" : "确认归档"
);

async function toggleArchive() {
  if (!member.value) return;
  if (!member.value.active) {
    try {
      await showConfirmDialog({ title: "恢复成员", message: `恢复「${member.value.name}」？` });
    } catch {
      return;
    }
    try {
      await orgApi.updateUser(memberId, { orgId: ctx.orgId!, active: true });
      showToast({ type: "success", message: "已恢复" });
      load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "操作失败");
    }
    return;
  }
  archKind.value = "member";
  showArch.value = true;
}

async function confirmMemberArchive(reason: string) {
  try {
    await orgApi.updateUser(memberId, { orgId: ctx.orgId!, active: false, archiveReason: reason });
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "已归档" });
    load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}

/* ---------- 流水（日期筛选） ---------- */
const logs = ref<PointLog[]>([]);
const logPage = ref(1);
const logLoading = ref(false);
const logFinished = ref(false);
const logFrom = ref("");
const logTo = ref("");
const showLogDate = ref(false);
function fmtDay(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const calMin = new Date(new Date().getFullYear() - 2, 0, 1);
const calMax = new Date(new Date().getFullYear() + 1, 11, 31);
function onLogCalConfirm(dates: [Date, Date]) {
  logFrom.value = fmtDay(dates[0]);
  logTo.value = fmtDay(dates[1]);
  showLogDate.value = false;
  loadLogs(true);
}
function clearLogDate() {
  logFrom.value = "";
  logTo.value = "";
  loadLogs(true);
}

/** 积分流水默认折叠，展开后加载并查看全部 */
const logsOpen = ref(false);
const logsLoaded = ref(false);
function toggleLogs() {
  logsOpen.value = !logsOpen.value;
  if (logsOpen.value && !logsLoaded.value) {
    logsLoaded.value = true;
    loadLogs(true);
  }
}

let logSeq = 0;
/** 卡片上的时段名：优先关联关系，回退快照（历史流水） */
function logSlotName(l: PointLog) {
  return l.timeSlot?.name ?? l.snapshot?.timeSlotName ?? "";
}

async function loadLogs(reset = false) {
  const seq = ++logSeq;
  const curPage = reset ? 1 : logPage.value;
  if (reset) {
    logPage.value = 1;
    logFinished.value = false;
  }
  logLoading.value = true;
  try {
    const d = await orgApi.listPointLogs(ctx.orgId!, {
      page: curPage,
      pageSize: 20,
      orgMemberId: memberId,
      // 后端 buildPointLogWhere 只认 type（active=计入中 / archive=已归档）；传 active 参数会被忽略导致归档流水混入默认列表
      type: active.value === "archive" ? "archive" : "active",
      ...(logFrom.value && { startDate: logFrom.value }),
      ...(logTo.value && { endDate: logTo.value }),
    });
    if (seq !== logSeq) return; // 过期响应：期间已切换页签/筛选，丢弃，避免旧数据追加导致重复
    logs.value = curPage === 1 ? d.list : [...logs.value, ...d.list];
    if (logs.value.length >= d.total || d.list.length < 20) logFinished.value = true;
    else logPage.value = curPage + 1;
  } catch {
    if (seq !== logSeq) return;
    logFinished.value = true;
  } finally {
    if (seq === logSeq) logLoading.value = false;
  }
}

/* ---------- 流水归档/恢复（原因必填：归档原因入 archiveReason，恢复原因作为该得分的最新备注） ---------- */
function archiveLog(l: PointLog) {
  archKind.value = "log";
  archMode.value = l.active ? "archive" : "restore";
  archLog.value = l;
  showArch.value = true;
}
async function confirmArchiveLog(reason: string) {
  const l = archLog.value;
  if (!l) return;
  const restore = archMode.value === "restore";
  try {
    await orgApi.archivePointLog(l.id, restore, reason);
    navigator.vibrate?.(15);
    showToast({ type: "success", message: restore ? "已恢复" : "已归档" });
    if (logDetail.value?.id === l.id)
      logDetail.value = restore
        ? { ...logDetail.value, active: true, archiveReason: null, note: [logDetail.value.note, `恢复：${reason}`].filter(Boolean).join("；") }
        : { ...logDetail.value, active: false, archiveReason: reason };
    loadLogs(true);
    load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}
function confirmArchive(reason: string) {
  if (archKind.value === "member") return confirmMemberArchive(reason);
  return confirmArchiveLog(reason);
}

/* ---------- 流水详情（含附件） ---------- */
const showLogDetail = ref(false);
const logDetail = ref<PointLog | null>(null);
const logDetailLoading = ref(false);
async function openLogDetail(l: PointLog) {
  logDetail.value = l;
  showLogDetail.value = true;
  logDetailLoading.value = true;
  try {
    // 详情接口补齐附件等字段
    logDetail.value = await orgApi.getPointLog(l.id);
  } catch {
    /* 保留列表数据 */
  } finally {
    logDetailLoading.value = false;
  }
}

onMounted(() => {
  load();
});
</script>

<template>
  <div>
    <van-nav-bar title="成员详情" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack">
      <template #right>
        <van-icon name="edit" size="18" @click="openEdit" />
      </template>
    </van-nav-bar>

    <van-skeleton v-if="loading" title :row="4" class="pg-pad" />

    <template v-else-if="member">
      <!-- 基本信息 -->
      <div class="m-card profile-card">
        <div class="avatar" :class="{ inactive: !member.active }">{{ member.name.slice(0, 1) }}</div>
        <div class="p-info">
          <div class="p-name">{{ member.name }}<van-tag v-if="!member.active" type="default">已归档</van-tag></div>
          <div class="p-desc">{{ member.description ?? "暂无描述" }}</div>
          <div v-if="member.phone" class="p-desc">手机：{{ member.phone }}</div>
          <div v-if="member.boundEmail" class="p-desc">绑定：{{ member.boundEmail }}</div>
        </div>
      </div>

      <!-- 余额 -->
      <div class="m-card balance-card">
        <div class="bal-num" :class="{ neg: (stats?.balance ?? 0) < 0 }">{{ stats?.balance ?? 0 }}</div>
        <div class="bal-label">当前积分</div>
      </div>

      <!-- 统计 -->
      <div class="stat-grid">
        <div class="stat-cell"><b>{{ stats?.summary.earned ?? 0 }}</b><span>累计获得</span></div>
        <div class="stat-cell"><b>{{ stats?.summary.spent ?? 0 }}</b><span>累计扣除</span></div>
        <div class="stat-cell"><b>{{ stats?.summary.activeCount ?? 0 }}</b><span>流水数</span></div>
        <div class="stat-cell"><b>{{ stats?.summary.activeDays ?? 0 }}</b><span>活跃天数</span></div>
      </div>

      <!-- 趋势 -->
      <div v-if="stats?.trend?.length" class="m-card trend-card">
        <div class="sec-title-plain">积分趋势（按日净变动）</div>
        <TrendBars :items="stats.trend.slice(-30).map((t) => ({ bucket: t.date, net: t.delta }))" />
      </div>

      <!-- 模板统计 -->
      <div v-if="stats?.templateStats?.length" class="m-card">
        <div class="sec-title-plain">模板统计</div>
        <div v-for="t in stats.templateStats" :key="t.id ?? 'none'" class="tpl-row">
          <span class="tpl-name">{{ t.name }}</span>
          <span class="tpl-count">{{ t.count }} 次</span>
          <span class="tpl-sum" :class="{ minus: t.earned + t.spent < 0 }">{{ t.earned + t.spent > 0 ? "+" : "" }}{{ t.earned + t.spent }}</span>
        </div>
      </div>

      <!-- 时段统计 -->
      <div v-if="stats?.slotStats?.length" class="m-card">
        <div class="sec-title-plain">时段统计</div>
        <div v-for="s in stats.slotStats" :key="s.id ?? 'none'" class="tpl-row">
          <span class="tpl-name">{{ s.name }}</span>
          <span class="tpl-count">{{ s.count }} 次</span>
          <span class="tpl-sum" :class="{ minus: s.earned + s.spent < 0 }">{{ s.earned + s.spent > 0 ? "+" : "" }}{{ s.earned + s.spent }}</span>
        </div>
      </div>

      <!-- 操作 -->
      <div class="actions-row">
        <van-button round type="primary" icon="plus" :disabled="!member.active" @click="openIssue">发分</van-button>
        <van-button round plain type="primary" icon="bars" @click="goAllLogs">全部流水</van-button>
        <van-button round :type="member.active ? 'danger' : 'success'" plain @click="toggleArchive">{{ member.active ? "归档" : "恢复" }}</van-button>
      </div>

      <!-- 成员级权限（仅绑定账号的成员生效） -->
      <div class="m-card perm-card" @click="openPerms">
        <div class="perm-head">
          <span class="sec-title-plain">成员权限</span>
          <van-icon name="arrow" class="perm-arrow" />
        </div>
        <div class="perm-val" :class="{ none: !permLabels }">{{ permLabels || "未授予（可授予日程创建/审核、积分申请/审核、上班代打卡等）" }}</div>
        <div v-if="!member.boundEmail" class="perm-tip">该成员未绑定系统账号，权限暂不生效</div>
      </div>

      <!-- 流水（默认折叠，展开查看全部） -->
      <div class="sec-title log-title logs-toggle" @click="toggleLogs">
        积分流水
        <van-tag v-if="stats?.summary.activeCount" plain type="primary" class="logs-total">{{ stats.summary.activeCount }}</van-tag>
        <van-icon :name="logsOpen ? 'arrow-up' : 'arrow-down'" class="logs-arrow" />
      </div>
      <van-tabs v-if="logsOpen" v-model:active="active" @change="() => loadLogs(true)">
        <van-tab name="active" title="在用" />
        <van-tab name="archive" title="已归档" />
      </van-tabs>
      <div v-if="logsOpen" class="log-date-row">
        <van-tag plain size="large" class="date-tag" @click="showLogDate = true">
          <van-icon name="calendar-o" />
          {{ logFrom || logTo ? `${logFrom || "…"} ~ ${logTo || "…"}` : "全部时间" }}
        </van-tag>
        <van-tag v-if="logFrom || logTo" plain size="large" type="danger" closeable @close="clearLogDate">清除</van-tag>
      </div>
      <van-list v-if="logsOpen" v-model:loading="logLoading" :finished="logFinished" finished-text="没有更多了" @update:loading="(v: boolean) => v && loadLogs()">
        <van-swipe-cell v-for="l in logs" :key="l.id">
          <div class="log-row" @click="openLogDetail(l)">
            <span class="log-point" :class="{ minus: l.point < 0 }">{{ l.point > 0 ? "+" : "" }}{{ l.point }}</span>
            <div class="log-mid">
              <div class="log-note"><span v-if="logSlotName(l)" class="slot-tag">{{ logSlotName(l) }}</span>{{ l.note || l.pointTemplate?.name || "积分变动" }}<span v-if="l.logDate && fmtDate(l.logDate) !== fmtDate(l.createdAt)" class="log-bizdate">发生 {{ fmtDate(l.logDate) }}</span><van-icon v-if="l.attachments?.length" name="paperclip" color="#1989fa" size="13" class="clip" /></div>
              <div class="log-time">{{ new Date(l.createdAt).toLocaleDateString() }}</div>
            </div>
          </div>
          <template #right>
            <van-button square :type="l.active ? 'danger' : 'success'" :text="l.active ? '归档' : '恢复'" class="sq" @click="archiveLog(l)" />
          </template>
        </van-swipe-cell>
        <van-empty v-if="logFinished && !logs.length" description="暂无流水" :image-size="60" />
      </van-list>
    </template>

    <!-- 发分弹层 -->
    <van-popup v-model:show="showIssue" position="bottom" round :style="{ height: '88vh' }">
      <div class="popup-title">发放积分 · {{ member?.name }}</div>
      <div class="issue-scroll">
        <van-cell-group inset>
          <van-field label="模板">
            <template #input>
              <van-radio-group v-model="issueForm.tplId" direction="horizontal">
                <van-radio name="">自定义</van-radio>
                <van-radio v-for="t in templates" :key="t.id" :name="t.id">{{ t.name }}</van-radio>
              </van-radio-group>
            </template>
          </van-field>
          <PointField v-model="issueForm.point" optional label="分值" :placeholder="issueForm.tplId ? `默认 ${tplMeta(issueForm.tplId)?.point}` : '正=奖励 负=扣除'" />
        </van-cell-group>
        <div class="form-sec">时段（选填）</div>
        <div class="chips">
          <span class="chip" :class="{ on: !issueForm.slotId }" @click="issueForm.slotId = ''">不指定</span>
          <span v-for="s in slots" :key="s.id" class="chip" :class="{ on: issueForm.slotId === s.id }" @click="issueForm.slotId = s.id">{{ s.name }}</span>
          <span v-if="!slots.length" class="chip-empty">暂无可用时段</span>
        </div>
        <van-cell-group inset>
          <van-field v-model="issueForm.note" label="备注" placeholder="选填" maxlength="50" />
          <div class="logdate-hint">发生日期决定流水归入哪一天（不填按入账时间）</div>
          <van-field :model-value="issueForm.logDate" readonly is-link label="发生日期" placeholder="选填，不填按入账时间" @click="showIssueCal = true">
            <template #button>
              <van-icon v-if="issueForm.logDate" name="clear" class="date-clear" @click.stop="issueForm.logDate = ''" />
            </template>
          </van-field>
        </van-cell-group>
        <div class="form-sec">附件（选填）</div>
        <FilesUpload v-model="issueFiles" />
        <div style="height: 12px" />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showIssue = false">取消</van-button>
        <van-button block round type="primary" :loading="issueSaving" @click="doIssue">确认发放</van-button>
      </div>
    </van-popup>

    <!-- 编辑弹层 -->
    <van-popup v-model:show="showEdit" position="bottom" round>
      <div class="popup-title">编辑成员</div>
      <van-cell-group inset>
        <van-field v-model="editForm.name" label="姓名" maxlength="20" />
        <van-field v-model="editForm.description" label="描述" maxlength="50" />
        <van-field v-model="editForm.phone" label="手机号" type="tel" maxlength="20" placeholder="选填" />
        <van-field :model-value="member?.boundEmail ?? ''" label="绑定邮箱" disabled placeholder="通过列表页「绑定」更换" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showEdit = false">取消</van-button>
        <van-button block round type="primary" @click="saveEdit">保存</van-button>
      </div>
    </van-popup>

    <!-- 成员级权限编辑弹层 -->
    <van-popup v-model:show="showPerms" position="bottom" round :style="{ height: '70vh' }">
      <div class="popup-title">成员权限</div>
      <div class="perm-popup-body">
        <div class="perm-warn" v-if="!member?.boundEmail">该成员未绑定系统账号，保存后权限暂不生效（绑定后自动生效）</div>
        <PermEditor v-model="permKeys" :catalog="memberPermCatalog" />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showPerms = false">取消</van-button>
        <van-button block round type="primary" :loading="permSaving" @click="savePerms">保存</van-button>
      </div>
    </van-popup>

    <!-- 流水详情弹层 -->
    <van-popup :show="showLogDetail" position="bottom" round :style="{ height: '72vh' }" @update:show="(v: boolean) => !v && (showLogDetail = false)">
      <template v-if="logDetail">
        <div class="popup-title">流水详情</div>
        <div class="dt-point" :class="{ minus: logDetail.point < 0 }">{{ logDetail.point > 0 ? "+" : "" }}{{ logDetail.point }} 分</div>
        <van-cell-group inset>
          <van-cell v-if="logDetail.logDate" title="发生日期" :value="fmtDate(logDetail.logDate)" />
          <van-cell title="入账时间" :value="new Date(logDetail.createdAt).toLocaleString()" />
          <van-cell title="备注" :value="logDetail.note || '—'" />
          <van-cell title="积分模板" :value="logDetail.snapshot?.templateName ?? logDetail.pointTemplate?.name ?? '—'" />
          <van-cell title="时段" :value="logDetail.snapshot?.timeSlotName ?? logDetail.timeSlot?.name ?? '—'" />
          <van-cell v-if="logDetail.snapshot" title="变动前余额" :value="String(logDetail.snapshot.balanceBefore)" />
          <van-cell v-if="logDetail.snapshot" title="变动后余额" :value="String(logDetail.snapshot.balanceAfter)" />
          <van-cell v-if="logDetail.snapshot?.operator" title="操作人" :value="logDetail.snapshot.operator.name ?? '系统'" />
          <van-cell v-if="!logDetail.active" title="归档原因" :value="logDetail.archiveReason || '—'" />
        </van-cell-group>
        <template v-if="logDetail.events?.length">
          <div class="form-sec">变动记录</div>
          <van-cell-group inset>
            <van-cell v-for="ev in logDetail.events" :key="ev.id">
              <template #title>
                <span class="ev-tag" :class="{ off: ev.type === 'archive' }">{{ ev.type === "restore" ? "恢复" : "归档" }}</span>{{ ev.content || "—" }}
              </template>
              <template #label>{{ ev.operatorName ?? "系统" }} · {{ new Date(ev.createdAt).toLocaleString() }}</template>
            </van-cell>
          </van-cell-group>
        </template>
        <template v-if="logDetail.attachments?.length">
          <div class="form-sec">附件（{{ logDetail.attachments.length }}）</div>
          <van-cell-group inset>
            <PointAttaches :attachments="logDetail.attachments" />
          </van-cell-group>
        </template>
        <div class="popup-foot safe-bottom">
          <van-button block round :type="logDetail.active ? 'danger' : 'success'" @click="archiveLog(logDetail)">
            {{ logDetail.active ? "归档此流水" : "恢复此流水" }}
          </van-button>
        </div>
      </template>
    </van-popup>

    <!-- 流水日期范围 -->
    <van-calendar
      :show="showLogDate"
      type="range"
      :min-date="calMin"
      :max-date="calMax"
      allow-same-day
      title="选择流水时间范围"
      color="#1989fa"
      @confirm="onLogCalConfirm"
      @update:show="(v: boolean) => (showLogDate = v)"
    />

    <!-- 归档/恢复原因（流水/成员共用；原因必填） -->
    <ArchiveReasonDialog
      v-model:show="showArch"
      :title="archDialogTitle"
      :message="archMsg"
      :placeholder="archDialogPlaceholder"
      :confirm-text="archDialogConfirmText"
      :confirm-type="archKind === 'log' && archMode === 'restore' ? 'primary' : 'danger'"
      @confirm="confirmArchive"
    />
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
  </div>
</template>

<style scoped>
.logdate-hint { font-size: 12px; color: #969799; padding: 8px 16px 0; }
.date-clear { color: #c8c9cc; font-size: 16px; }
.profile-card { display: flex; align-items: center; gap: 12px; margin-top: 12px; }
.avatar { width: 52px; height: 52px; border-radius: 50%; background: #1989fa; color: #fff; font-size: 22px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.avatar.inactive { background: #c8c9cc; }
.p-info { flex: 1; min-width: 0; }
.p-name { font-size: 17px; font-weight: 600; color: #323233; display: flex; gap: 8px; align-items: center; }
.p-desc { font-size: 12px; color: #969799; margin-top: 3px; }
.balance-card { text-align: center; padding: 18px; }
.bal-num { font-size: 32px; font-weight: 700; color: #1989fa; }
.bal-num.neg { color: #ee0a24; }
.bal-label { font-size: 12px; color: #969799; margin-top: 2px; }
.stat-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; padding: 0 12px; }
.stat-cell { background: #fff; border-radius: 10px; padding: 10px 4px; text-align: center; }
.stat-cell b { display: block; font-size: 16px; color: #323233; }
.stat-cell span { font-size: 11px; color: #969799; }
.trend-card { padding-bottom: 10px; }
.sec-title { font-size: 14px; font-weight: 600; color: #323233; padding: 14px 16px 8px; }
.logs-toggle { display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; }
.logs-total { font-weight: 400; }
.logs-arrow { margin-left: auto; color: #969799; font-size: 13px; }
.sec-title-plain { font-size: 14px; font-weight: 600; color: #323233; padding: 12px 16px 6px; }
.log-title { padding-top: 18px; }
.tpl-row { display: flex; align-items: center; padding: 9px 16px; font-size: 13px; border-bottom: 1px solid #f7f8fa; }
.tpl-name { flex: 1; color: #323233; }
.tpl-count { color: #969799; margin-right: 12px; }
.tpl-sum { font-weight: 600; color: #07c160; }
.tpl-sum.minus { color: #ee0a24; }
.actions-row { display: flex; gap: 12px; padding: 16px; }
.actions-row .van-button { flex: 1; }
/* 成员级权限卡片 */
.perm-card { margin: 0 16px 8px; padding: 12px 14px; border-radius: 10px; cursor: pointer; }
.perm-head { display: flex; align-items: center; justify-content: space-between; }
.perm-arrow { color: #c8c9cc; }
.perm-val { margin-top: 6px; font-size: 13px; color: #323233; line-height: 1.5; }
.perm-val.none { color: #969799; }
.perm-tip { margin-top: 4px; font-size: 12px; color: #ff976a; }
.perm-popup-body { overflow-y: auto; padding: 8px 16px 16px; height: calc(100% - 100px); }
.perm-warn { margin-bottom: 10px; padding: 8px 12px; border-radius: 8px; background: #fff7f0; color: #ff976a; font-size: 12px; }
.ev-tag { display: inline-block; margin-right: 6px; padding: 0 6px; border-radius: 4px; font-size: 11px; color: #07c160; background: #f0f9eb; }
.ev-tag.off { color: #ee0a24; background: #fef0f0; }
.log-date-row { display: flex; align-items: center; gap: 8px; padding: 8px 16px; }
.date-tag { display: inline-flex; align-items: center; gap: 4px; }
.log-row { display: flex; align-items: center; gap: 10px; background: #fff; padding: 12px 16px; border-bottom: 1px solid #f7f8fa; cursor: pointer; }
.log-row:active { background: #f2f3f5; }
.log-point { font-weight: 700; font-size: 16px; color: #07c160; min-width: 44px; }
.log-point.minus { color: #ee0a24; }
.log-mid { flex: 1; min-width: 0; }
.log-note { font-size: 13px; color: #323233; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.clip { margin-left: 4px; vertical-align: -1px; }
.log-time { text-align: right; }
.log-bizdate {
  display: inline-block;
  margin-left: 6px;
  padding: 0 5px;
  border-radius: 4px;
  background: #eef4ff;
  color: #4a7bd4;
  font-size: 11px;
}
.slot-tag {
  display: inline-block;
  font-size: 11px;
  line-height: 16px;
  color: #1989fa;
  background: #e8f3ff;
  border-radius: 4px;
  padding: 0 5px;
  margin-right: 5px;
  vertical-align: 1px;
}
.log-time { font-size: 11px; color: #969799; margin-top: 2px; }
.sq { height: 100%; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + max(var(--app-kb), var(--safe-bottom))); }
.issue-scroll { overflow-y: auto; max-height: calc(88vh - 130px); }
.form-sec { font-size: 13px; font-weight: 600; color: #646566; padding: 14px 18px 8px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; padding: 4px 16px 10px; }
.chip { padding: 7px 13px; border-radius: 16px; background: #fff; border: 1px solid #ebedf0; font-size: 13px; color: #323233; }
.chip.on { border-color: #1989fa; color: #1989fa; background: #e8f3ff; }
.chip-empty { font-size: 12px; color: #c8c9cc; }
.dt-point { text-align: center; font-size: 28px; font-weight: 700; color: #07c160; padding: 4px 0 12px; }
.dt-point.minus { color: #ee0a24; }
</style>
