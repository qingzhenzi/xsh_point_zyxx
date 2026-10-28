<script setup lang="ts">
/** 组织管理：我管理的组织 + 创建/编辑/归档/公示开关；超管可看全部组织并批量归档 */
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { orgApi, type Org } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { useOrgCtx } from "@app/stores/orgctx";
import ArchiveReasonDialog from "@app/components/ArchiveReasonDialog.vue";
import { useSafeBack } from "@app/composables/navigation";

const onBack = useSafeBack();

const router = useRouter();
const auth = useAuthStore();
const ctx = useOrgCtx();

const isSuper = computed(() => auth.user?.prems === "superadmin");
const scope = ref<"mine" | "all">("mine");
const keyword = ref("");
const list = ref<Org[]>([]);
const loading = ref(false);

async function load() {
  loading.value = true;
  try {
    if (scope.value === "all" && isSuper.value) {
      const d = await orgApi.allOrgs({ keyword: keyword.value || undefined, page: 1, pageSize: 100 });
      list.value = d.list;
    } else {
      await ctx.load(true);
      list.value = ctx.orgs;
    }
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  } finally {
    loading.value = false;
  }
}

function switchScope() {
  load();
}

/* ---------- 创建/编辑 ---------- */
const showForm = ref(false);
const editing = ref<Org | null>(null);
const form = ref({ name: "", description: "", publicStats: false });
const saving = ref(false);

function openCreate() {
  editing.value = null;
  form.value = { name: "", description: "", publicStats: false };
  showForm.value = true;
}
function openEdit(o: Org) {
  editing.value = o;
  form.value = { name: o.name, description: o.description ?? "", publicStats: o.publicStats };
  showForm.value = true;
}

/* ---------- 公示链接 ---------- */
function publicUrl() {
  return `${window.location.origin}/public/org/${editing.value?.id ?? ""}`;
}
function openPublicPage() {
  window.open(publicUrl(), "_blank");
}
async function copyPublicLink() {
  const url = publicUrl();
  try {
    await navigator.clipboard.writeText(url);
    showToast({ type: "success", message: "已复制公示链接" });
  } catch {
    showToast(url); // 剪贴板不可用时至少让用户看到完整地址
  }
}

async function saveForm() {
  if (!form.value.name.trim()) return showToast("请输入组织名称");
  saving.value = true;
  try {
    if (editing.value) {
      await orgApi.update(editing.value.id, {
        name: form.value.name.trim(),
        description: form.value.description.trim() || undefined,
        publicStats: form.value.publicStats,
      });
    } else {
      await orgApi.create(form.value.name.trim(), form.value.description.trim() || undefined);
    }
    navigator.vibrate?.(20);
    showToast({ type: "success", message: editing.value ? "已保存" : "已创建" });
    showForm.value = false;
    load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    saving.value = false;
  }
}

/* ---------- 归档/还原（归档必须填写原因，与桌面端一致） ---------- */
const showArchReason = ref(false);
const archOrgSingle = ref<Org | null>(null); // 单个归档目标；null = 批量归档模式
const archOrgMsg = computed(() => {
  if (archOrgSingle.value) return `归档「${archOrgSingle.value.name}」后组织数据只读，可随时还原。`;
  return `对选中的 ${selected.value.length} 个组织执行归档？归档后组织数据只读，可随时还原。`;
});

async function archiveOrg(o: Org) {
  if (!o.active) {
    try {
      await showConfirmDialog({ title: "还原组织", message: `还原「${o.name}」？` });
    } catch {
      return;
    }
    try {
      await orgApi.update(o.id, { active: true });
      navigator.vibrate?.(20);
      showToast({ type: "success", message: "已还原" });
      load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "操作失败");
    }
    return;
  }
  archOrgSingle.value = o;
  showArchReason.value = true;
}

async function confirmOrgArchive(reason: string) {
  // 批量归档（超管）
  if (!archOrgSingle.value) {
    batchRunning.value = true;
    try {
      const r = await orgApi.batchOrgs({ ids: [...selected.value], action: "archive", archiveReason: reason });
      const failMsg = r.failed.length ? `，${r.failed.length} 个失败` : "";
      showToast({ type: r.failed.length ? "warning" : "success", message: `成功 ${r.succeeded}/${r.total}${failMsg}` });
      selected.value = [];
      batchMode.value = false;
      load();
    } catch (e) {
      showToast(e instanceof Error ? e.message : "操作失败");
    } finally {
      batchRunning.value = false;
    }
    return;
  }
  const o = archOrgSingle.value;
  archOrgSingle.value = null;
  try {
    await orgApi.update(o.id, { active: false, archiveReason: reason });
    navigator.vibrate?.(20);
    showToast({ type: "success", message: "已归档" });
    load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}

/** 切换当前组织上下文（我的组织） */
function switchTo(o: Org) {
  if (scope.value !== "mine") return;
  ctx.select(o.id);
  showToast(`已切换到「${o.name}」`);
  router.push("/home");
}

/* ---------- 多选批量归档/还原（超管） ---------- */
const batchMode = ref(false);
const selected = ref<string[]>([]);
function toggleSelect(id: string) {
  const i = selected.value.indexOf(id);
  if (i >= 0) selected.value.splice(i, 1);
  else selected.value.push(id);
  navigator.vibrate?.(8);
}
function exitBatch() {
  batchMode.value = false;
  selected.value = [];
}
function selectAll() {
  const archivable = list.value.filter((o) => o.active).map((o) => o.id);
  selected.value = selected.value.length === archivable.length ? [] : archivable;
}
const batchRunning = ref(false);
async function runBatch(action: "archive" | "restore") {
  if (!selected.value.length) return showToast("请先选择组织");
  // 归档：先填写原因（archOrgSingle 为 null → confirmOrgArchive 走批量分支）
  if (action === "archive") {
    archOrgSingle.value = null;
    showArchReason.value = true;
    return;
  }
  try {
    await showConfirmDialog({
      title: "批量还原",
      message: `对选中的 ${selected.value.length} 个组织执行还原？`,
    });
  } catch {
    return;
  }
  batchRunning.value = true;
  try {
    const r = await orgApi.batchOrgs({ ids: [...selected.value], action: "restore" });
    const failMsg = r.failed.length ? `，${r.failed.length} 个失败` : "";
    showToast({ type: r.failed.length ? "warning" : "success", message: `成功 ${r.succeeded}/${r.total}${failMsg}` });
    selected.value = [];
    batchMode.value = false;
    load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  } finally {
    batchRunning.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div>
    <van-nav-bar title="组织管理" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack">
      <template #right>
        <span class="nav-txt" @click="batchMode ? exitBatch() : (batchMode = true)">{{ batchMode ? "取消" : "批量" }}</span>
      </template>
    </van-nav-bar>

    <van-tabs v-if="isSuper" v-model:active="scope" @change="switchScope">
      <van-tab title="我的组织" name="mine" />
      <van-tab title="全部组织" name="all" />
    </van-tabs>
    <van-search v-if="isSuper && scope === 'all'" v-model="keyword" placeholder="搜索组织名称" @search="load" />

<div v-if="loading" class="sk-skeleton" aria-hidden="true">
      <div v-for="n in 4" :key="n" class="sk-row">
        <div class="sk-block round" style="width: 40px; height: 40px; flex-shrink: 0" />
        <div style="flex: 1">
          <div class="sk-block" style="height: 14px; width: 55%; margin-bottom: 8px" />
          <div class="sk-block" style="height: 12px; width: 85%" />
        </div>
      </div>
    </div>
    <template v-else>
      <!-- 批量工具条 -->
      <div v-if="batchMode" class="batch-bar">
        <van-checkbox :model-value="selected.length > 0 && selected.length === list.filter((o) => o.active).length" @click="selectAll()">全选未归档</van-checkbox>
        <span class="batch-count">已选 {{ selected.length }}</span>
      </div>

      <van-swipe-cell v-for="o in list" :key="o.id">
        <div class="m-card org-row" @click="batchMode ? toggleSelect(o.id) : switchTo(o)">
          <van-checkbox v-if="batchMode" :model-value="selected.includes(o.id)" :disabled="!o.active" class="batch-check" @click.stop />
          <div class="avatar" :class="{ inactive: !o.active }">{{ o.name.slice(0, 1) }}</div>
          <div class="info">
            <div class="name-line">
              <span class="name">{{ o.name }}</span>
              <van-tag v-if="ctx.orgId === o.id" type="primary">当前</van-tag>
              <van-tag v-if="!o.active" type="default">已归档</van-tag>
              <van-tag v-if="o.publicStats" plain type="success">公示中</van-tag>
            </div>
            <div class="desc">{{ o.description ?? "" }}{{ o._count?.orgMembers != null ? ` · ${o._count.orgMembers} 名成员` : "" }}</div>
            <div v-if="!o.active && o.archiveReason" class="desc">归档原因：{{ o.archiveReason }}</div>
          </div>
          <van-icon v-if="o.ownerUserId === auth.user?.id" name="manager" color="#ee9c01" />
        </div>
        <template #right>
          <van-button square type="primary" text="编辑" class="sq" @click="openEdit(o)" />
          <van-button square :type="o.active ? 'danger' : 'success'" :text="o.active ? '归档' : '还原'" class="sq" @click="archiveOrg(o)" />
        </template>
      </van-swipe-cell>
      <van-empty v-if="!list.length" description="暂无组织" :image-size="70" />
    </template>

    <van-floating-bubble v-if="!batchMode && auth.canCreateOrg" axis="y" icon="plus" @click="openCreate" />

    <!-- 批量操作条 -->
    <van-action-bar v-if="batchMode" class="safe-bottom">
      <van-action-bar-button text="还原选中" type="warning" :disabled="!selected.length" :loading="batchRunning" @click="runBatch('restore')" />
      <van-action-bar-button text="归档选中" type="danger" :disabled="!selected.length" :loading="batchRunning" @click="runBatch('archive')" />
    </van-action-bar>

    <!-- 创建/编辑 -->
    <van-popup v-model:show="showForm" position="bottom" round>
      <div class="popup-title">{{ editing ? "编辑组织" : "创建组织" }}</div>
      <van-cell-group inset>
        <van-field v-model="form.name" label="名称" placeholder="组织名称" maxlength="30" />
        <van-field v-model="form.description" label="描述" placeholder="选填" maxlength="100" />
        <van-cell v-if="editing" title="公开统计页" label="开启后任何人可通过链接查看成员积分榜">
          <template #right-icon>
            <van-switch v-model="form.publicStats" size="22" />
          </template>
        </van-cell>
      </van-cell-group>
      <div v-if="editing?.publicStats" class="pub-link" @click="openPublicPage">
        <van-icon name="link-o" />
        <span class="pub-url">/public/org/{{ editing.id }}</span>
        <van-tag plain type="primary">打开</van-tag>
        <van-tag plain type="default" @click.stop="copyPublicLink">复制</van-tag>
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showForm = false">取消</van-button>
        <van-button block round type="primary" :loading="saving" @click="saveForm">保存</van-button>
      </div>
    </van-popup>

    <!-- 归档原因（单个/批量归档共用） -->
    <ArchiveReasonDialog v-model:show="showArchReason" title="归档组织" :message="archOrgMsg" @confirm="confirmOrgArchive" />
  </div>
</template>

<style scoped>
.org-row { display: flex; align-items: center; gap: 12px; cursor: pointer; }
.nav-txt { font-size: 14px; color: #1989fa; }
.batch-bar { display: flex; align-items: center; justify-content: space-between; padding: 4px 20px; }
.batch-count { font-size: 12px; color: #969799; }
.batch-check { flex-shrink: 0; margin-right: 4px; }
.org-row:active { background: #f2f3f5; }
.avatar { width: 44px; height: 44px; border-radius: 10px; background: #1989fa; color: #fff; font-size: 20px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.avatar.inactive { background: #c8c9cc; }
.info { flex: 1; min-width: 0; }
.name-line { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.name { font-size: 15px; font-weight: 500; color: #323233; }
.desc { font-size: 12px; color: #969799; margin-top: 2px; }
.sq { height: 100%; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + max(var(--app-kb), var(--safe-bottom))); }
.pub-link { display: flex; align-items: center; gap: 6px; font-size: 11px; color: #969799; padding: 8px 20px; }
.pub-url { flex: 1; word-break: break-all; }
</style>
