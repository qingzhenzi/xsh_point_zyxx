<script setup lang="ts">
/** 成员管理：新增/批量创建/编辑/绑定账号/归档恢复（对齐桌面 OrgMembers） */
import { onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast, type ActionSheetAction } from "vant";
import { orgApi, type OrgMember } from "@/api";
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
];
function onFab(action: ActionSheetAction) {
  showFab.value = false;
  if (action.key === "single") openForm();
  else showBatch.value = true;
}

onMounted(() => loadPage(true));
</script>

<template>
  <div>
    <van-nav-bar title="成员管理" left-arrow fixed placeholder @click-left="router.back()" />
    <van-search v-model="q" placeholder="搜索姓名/描述/绑定邮箱" @update:model-value="onSearch" />
    <div class="switch-row">
      <van-switch v-model="active" size="20px" active-label="在用" inactive-label="已归档" @change="() => loadPage(true)" />
      <span class="total-hint">共 {{ total }} 人</span>
    </div>
    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <van-list v-model:loading="loading" :finished="finished" finished-text="没有更多了" @update:loading="(v: boolean) => v && !refreshing && loadPage()">
        <van-swipe-cell v-for="m in members" :key="m.id">
          <div class="m-card member-row" @click="router.push(`/members/${m.id}`)">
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
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + var(--safe-bottom)); }
.bind-list { max-height: 50vh; overflow-y: auto; padding-bottom: calc(12px + var(--safe-bottom)); }
.bind-row { display: flex; justify-content: space-between; align-items: center; padding: 13px 18px; font-size: 14px; border-bottom: 1px solid #f2f3f5; }
.bind-row:active { background: #f2f3f5; }
.bind-email { color: #323233; }
.bind-name { font-size: 12px; color: #969799; }
</style>
