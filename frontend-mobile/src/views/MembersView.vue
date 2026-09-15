<script setup lang="ts">
/** 成员管理：新增/批量创建/编辑/绑定账号/归档恢复 + 多选批量（发分/加组/归档）/导出（对齐桌面 OrgMembers） */
import { computed, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast, type ActionSheetAction } from "vant";
import { orgApi, type GroupPreset, type OrgMember, type PointTemplate, type WorkTemplate } from "@/api";
import { useOrgCtx } from "@app/stores/orgctx";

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

async function loadPage(reset = false) {
  if (!ctx.orgId) return;
  if (reset) {
    page.value = 1;
    finished.value = false;
  }
  loading.value = true;
  try {
    const data = await orgApi.listUsers(ctx.orgId, {
      page: page.value,
      pageSize,
      active: active.value,
      q: q.value || undefined,
    });
    total.value = data.total;
    members.value = reset ? data.list : [...members.value, ...data.list];
    if (members.value.length >= data.total || data.list.length < pageSize) finished.value = true;
    else page.value += 1;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
    finished.value = true;
  } finally {
    loading.value = false;
    refreshing.value = false; // 下拉刷新收尾，避免一直显示"刷新中"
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
  loadPage(true);
  navigator.vibrate?.(10);
}

/* ---------- 新增/编辑 ---------- */
const showForm = ref(false);
const form = ref<{ id?: string; name: string; description: string; gender: string }>({ name: "", description: "", gender: "" });
const saving = ref(false);

function openForm(m?: OrgMember) {
  form.value = m
    ? { id: m.id, name: m.name, description: m.description ?? "", gender: m.gender ?? "" }
    : { name: "", description: "", gender: "" };
  showForm.value = true;
}

async function saveForm() {
  if (!form.value.name.trim()) return showToast("请输入姓名");
  saving.value = true;
  try {
    const data = {
      orgId: ctx.orgId!,
      name: form.value.name.trim(),
      description: form.value.description.trim() || undefined,
      gender: form.value.gender || undefined,
    };
    if (form.value.id) await orgApi.updateUser(form.value.id, data);
    else await orgApi.createUser(data);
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
    const d = await orgApi.candidates(ctx.orgId!, kw || undefined);
    bindOptions.value = (d as unknown as { list?: { id: string; email: string; name: string }[] }).list ?? (d as unknown as { id: string; email: string; name: string }[]);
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

/* ---------- 归档/恢复 ---------- */
async function archiveMember(m: OrgMember) {
  try {
    await showConfirmDialog({
      title: m.active ? "归档成员" : "恢复成员",
      message: m.active ? `归档「${m.name}」？归档后不参与统计与列表` : `恢复「${m.name}」为在用成员？`,
    });
  } catch {
    return;
  }
  try {
    await orgApi.updateUser(m.id, {
      orgId: ctx.orgId!,
      active: !m.active,
      archiveReason: m.active ? "手动归档" : undefined,
    });
    navigator.vibrate?.(15);
    showToast({ type: "success", message: m.active ? "已归档" : "已恢复" });
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}

/* ---------- FAB ---------- */
const showFab = ref(false);
const fabActions: ActionSheetAction[] = [
  { name: "新增成员", key: "single" },
  { name: "批量创建（每行一个）", key: "batch" },
  { name: "导出成员 CSV（当前筛选）", key: "export" },
];
function onFab(action: ActionSheetAction) {
  showFab.value = false;
  if (action.key === "single") openForm();
  else if (action.key === "batch") showBatch.value = true;
  else exportCsv();
}

/** 导出成员 + 积分余额 CSV（与桌面同接口，带当前筛选） */
function exportCsv() {
  if (!ctx.orgId) return;
  const a = document.createElement("a");
  a.href = orgApi.exportUsersUrl(ctx.orgId, { q: q.value || undefined, active: active.value });
  a.click();
}

/* ================= 批量模式（多选） ================= */
const batchMode = ref(false);
const selectedIds = ref<string[]>([]);
const allSelected = computed(() => members.value.length > 0 && selectedIds.value.length === members.value.length);

function toggleBatchMode() {
  batchMode.value = !batchMode.value;
  selectedIds.value = [];
}
function toggleSelect(id: string) {
  const i = selectedIds.value.indexOf(id);
  if (i >= 0) selectedIds.value.splice(i, 1);
  else selectedIds.value.push(id);
  navigator.vibrate?.(8);
}
function toggleSelectAll() {
  selectedIds.value = allSelected.value ? [] : members.value.map((m) => m.id);
}
function onMemberTap(m: OrgMember) {
  if (batchMode.value) toggleSelect(m.id);
  else router.push(`/members/${m.id}`);
}

/* ---------- 批量发分 ---------- */
const showIssue = ref(false);
const issueTpls = ref<PointTemplate[]>([]);
const issueTplId = ref<string | null>(null);
const issueCustom = ref<number | undefined>(undefined);
const issueNote = ref("");
const issuing = ref(false);

const issueActiveTpl = computed(() => issueTpls.value.find((t) => t.id === issueTplId.value) ?? null);
const issueIsRange = computed(() => !!issueActiveTpl.value && (issueActiveTpl.value.minPoint != null || issueActiveTpl.value.maxPoint != null));
const issuePoint = computed<number | null>(() => (issueTplId.value == null ? issueCustom.value ?? null : issueActiveTpl.value?.point ?? null));

async function openIssue() {
  if (!selectedIds.value.length) return showToast("请先选择成员");
  showIssue.value = true;
  if (!issueTpls.value.length) {
    const d = await orgApi.listTemplates(ctx.orgId!, { page: 1, pageSize: 100, active: true }).catch(() => null);
    issueTpls.value = d?.list ?? [];
  }
}

async function submitIssue() {
  if (issuePoint.value == null || issuePoint.value === 0) return showToast("请选择模板或填写分值");
  issuing.value = true;
  const note = issueNote.value.trim();
  const results = await Promise.allSettled(
    selectedIds.value.map((mid) =>
      orgApi.execPoint({
        orgId: ctx.orgId!,
        orgMemberId: mid,
        point: issuePoint.value!,
        ...(issueTplId.value && { pointTemplateId: issueTplId.value }),
        ...(note && { note }),
        action: "add",
      })
    )
  );
  issuing.value = false;
  const okCount = results.filter((r) => r.status === "fulfilled").length;
  showIssue.value = false;
  if (okCount === selectedIds.value.length) {
    navigator.vibrate?.(30);
    showToast({ type: "success", message: `已为 ${okCount} 名成员${issuePoint.value > 0 ? "发放" : "扣除"} ${Math.abs(issuePoint.value)} 分` });
    batchMode.value = false;
    selectedIds.value = [];
  } else {
    const fail = results.find((r) => r.status === "rejected");
    showToast(`成功 ${okCount}/${selectedIds.value.length}，失败：${fail && fail.status === "rejected" ? (fail.reason as Error)?.message ?? "未知错误" : "未知错误"}`);
  }
}

/* ---------- 批量加入分组 ---------- */
const showBatchGroup = ref(false);
const groups = ref<GroupPreset[]>([]);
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
    selectedIds.value = [];
  } else {
    showToast(`成功 ${okCount}/${selectedIds.value.length}（重复加入会失败）`);
  }
}

/* ---------- 批量归档/恢复（当前页签的反向操作） ---------- */
const batchArchiving = ref(false);
async function batchSetActive() {
  if (!selectedIds.value.length) return showToast("请先选择成员");
  const toActive = !active.value;
  try {
    await showConfirmDialog({
      title: toActive ? "批量恢复成员" : "批量归档成员",
      message: toActive
        ? `恢复选中的 ${selectedIds.value.length} 名成员为在用？`
        : `归档选中的 ${selectedIds.value.length} 名成员？积分与历史流水保留，可在「归档数据」页恢复。`,
    });
  } catch {
    return;
  }
  batchArchiving.value = true;
  const results = await Promise.allSettled(
    selectedIds.value.map((id) =>
      orgApi.updateUser(id, { orgId: ctx.orgId!, active: toActive, archiveReason: toActive ? undefined : "手动归档" })
    )
  );
  batchArchiving.value = false;
  const okCount = results.filter((r) => r.status === "fulfilled").length;
  navigator.vibrate?.(20);
  showToast({ type: "success", message: `成功 ${okCount}/${selectedIds.value.length}` });
  batchMode.value = false;
  selectedIds.value = [];
  loadPage(true);
}

onMounted(() => loadPage(true));
</script>

<template>
  <div>
    <van-nav-bar
      title="成员管理"
      left-arrow
      fixed
      placeholder
      @click-left="batchMode ? toggleBatchMode() : router.back()"
    >
      <template #right>
        <span class="nav-batch" @click="toggleBatchMode">{{ batchMode ? "取消" : "批量" }}</span>
      </template>
    </van-nav-bar>
    <van-search v-model="q" placeholder="搜索姓名/描述/绑定邮箱" @update:model-value="onSearch" />
    <div class="switch-row">
      <van-switch v-model="active" size="20px" active-label="在用" inactive-label="已归档" @change="() => loadPage(true)" />
      <span class="total-hint">共 {{ total }} 人</span>
    </div>
    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <van-list v-model:loading="loading" :finished="finished" finished-text="没有更多了" @update:loading="(v: boolean) => v && !refreshing && loadPage()">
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
                <span class="name">{{ m.name }}</span>
                <van-tag v-if="!m.active" type="default">已归档</van-tag>
                <van-tag v-if="m.gender === 'male'" plain type="primary">男</van-tag>
                <van-tag v-else-if="m.gender === 'female'" plain type="danger">女</van-tag>
              </div>
              <div class="desc">{{ m.description ?? "" }}{{ boundEmail(m) ? ` · ${boundEmail(m)}` : "" }}</div>
            </div>
            <van-icon name="arrow" color="#c8c9cc" />
          </div>
          <template #right>
            <van-button square type="primary" text="编辑" class="sq" @click="openForm(m)" />
            <van-button square type="warning" text="绑定" class="sq" @click="openBind(m)" />
            <van-button square :type="m.active ? 'danger' : 'success'" :text="m.active ? '归档' : '恢复'" class="sq" @click="archiveMember(m)" />
          </template>
        </van-swipe-cell>
        <van-empty v-if="finished && !members.length" :description="q ? '没有匹配的成员' : active ? '暂无在用成员' : '暂无归档成员'" />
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
      <van-button
        size="small"
        round
        plain
        :type="active ? 'danger' : 'success'"
        :loading="batchArchiving"
        :disabled="!selectedIds.length"
        @click="batchSetActive"
      >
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
          <van-field
            v-if="issueTplId === null"
            v-model.number="issueCustom"
            type="number"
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
          <van-field
            v-if="issueTplId === t.id && issueIsRange"
            v-model.number="issueCustom"
            type="number"
            label="分值"
            :placeholder="`默认 ${t.point}`"
            class="tpl-point-input"
            @click.stop
          />
          <span v-else-if="issueTplId === t.id" class="tpl-point" :class="{ minus: t.point < 0 }">{{ t.point > 0 ? `+${t.point}` : t.point }}</span>
        </div>
      </div>
      <van-field v-model="issueNote" label="备注" placeholder="备注（选填，将记入流水）" class="issue-note" />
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

    <!-- 绑定账号 -->
    <van-popup :show="!!bindTarget" position="bottom" round @update:show="(v: boolean) => !v && (bindTarget = null)">
      <div class="popup-title">绑定账号 · {{ bindTarget?.name }}</div>
      <van-search v-model="bindSearch" placeholder="搜索用户邮箱/昵称" />
      <div class="bind-list">
        <div v-for="u in bindOptions" :key="u.id" class="bind-row" @click="doBind(u)">
          <span class="bind-email">{{ u.email }}</span>
          <span class="bind-name">{{ u.name }}</span>
        </div>
        <van-empty v-if="!bindOptions.length" description="无可绑定的用户" :image-size="50" />
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.switch-row { display: flex; align-items: center; gap: 12px; padding: 6px 16px; }
.total-hint { font-size: 12px; color: #969799; }
.member-row { display: flex; align-items: center; gap: 12px; cursor: pointer; }
.member-row:active { background: #f2f3f5; }
.avatar { width: 42px; height: 42px; border-radius: 50%; background: #1989fa; color: #fff; font-size: 18px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.avatar.inactive { background: #c8c9cc; }
.info { flex: 1; min-width: 0; }
.name-line { display: flex; align-items: center; gap: 6px; }
.name { font-size: 15px; color: #323233; font-weight: 500; }
.desc { font-size: 12px; color: #969799; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sq { height: 100%; }
.nav-batch { color: #1989fa; font-size: 14px; }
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
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + var(--safe-bottom)); }
.bind-list { max-height: 50vh; overflow-y: auto; padding-bottom: calc(12px + var(--safe-bottom)); }
.bind-row { display: flex; justify-content: space-between; align-items: center; padding: 13px 18px; font-size: 14px; border-bottom: 1px solid #f2f3f5; }
.bind-row:active { background: #f2f3f5; }
.bind-email { color: #323233; }
.bind-name { font-size: 12px; color: #969799; }
</style>
