<script setup lang="ts">
/** 组织用户（管理端账号）RBAC：邀请/改权限/启停/移除（对齐桌面 OrgPermissions 的管理操作） */
import { onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { orgApi, systemApi, type OrgUser, type PermissionCatalog } from "@/api";
import { useOrgCtx } from "@app/stores/orgctx";
import { useSafeBack } from "@app/composables/navigation";
import { useLatest } from "@app/composables/latest";

const onBack = useSafeBack();

const router = useRouter();
const ctx = useOrgCtx();
/** 竞态守卫：搜索/重拉时旧响应丢弃 */
const L = useLatest();

const list = ref<OrgUser[]>([]);
const loading = ref(false);
const catalog = ref<PermissionCatalog | null>(null);

async function load() {
  if (!ctx.orgId) return;
  const s = L.begin();
  loading.value = true;
  try {
    const [d, c] = await Promise.all([
      orgApi.listOrgUsers(ctx.orgId, { page: 1, pageSize: 100 }),
      systemApi.getPermissions().catch(() => null),
    ]);
    if (!L.is(s)) return;
    list.value = d.list;
    catalog.value = c;
  } catch (e) {
    if (L.is(s)) showToast(e instanceof Error ? e.message : "加载失败");
  } finally {
    loading.value = false;
  }
}

/* ---------- 邀请 ---------- */
const showInvite = ref(false);
const inviteSearch = ref("");
const candidates = ref<{ id: string; name: string; email: string; prems: string }[]>([]);

async function openInvite() {
  showInvite.value = true;
  inviteSearch.value = "";
  loadCandidates("");
}

async function loadCandidates(q: string) {
  const s = L.begin();
  try {
    const d = await orgApi.candidates(ctx.orgId!, q || undefined);
    if (!L.is(s)) return; // 搜索防抖后仍可能交错，旧响应丢弃
    candidates.value = d.list;
  } catch {
    if (L.is(s)) candidates.value = [];
  }
}

watch(inviteSearch, (v) => loadCandidates(v));

async function invite(u: { id: string; name: string; email: string }) {
  try {
    await orgApi.inviteOrgUser(ctx.orgId!, u.id);
    navigator.vibrate?.(15);
    showToast({ type: "success", message: `已邀请 ${u.email}` });
    showInvite.value = false;
    load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "邀请失败");
  }
}

/* ---------- 权限编辑 ---------- */
const editing = ref<OrgUser | null>(null);
const perms = ref<Set<string>>(new Set());

function openPerms(u: OrgUser) {
  editing.value = u;
  let parsed: string[] = [];
  try {
    parsed = u.permissions ? (JSON.parse(u.permissions) as string[]) : [];
  } catch {
    parsed = [];
  }
  perms.value = new Set(parsed);
}

function togglePerm(key: string) {
  if (perms.value.has(key)) perms.value.delete(key);
  else perms.value.add(key);
  perms.value = new Set(perms.value);
  navigator.vibrate?.(5);
}

async function savePerms() {
  if (!editing.value) return;
  try {
    await orgApi.updateOrgUser(editing.value.id, { permissions: [...perms.value] });
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "权限已更新" });
    editing.value = null;
    load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  }
}

/* ---------- 启停 / 移除 ---------- */
async function toggleActive(u: OrgUser) {
  try {
    await showConfirmDialog({ title: u.active ? "停用账号" : "启用账号", message: u.active ? `停用后 ${u.user.email} 将失去组织端访问` : `恢复 ${u.user.email} 访问？` });
  } catch {
    return;
  }
  try {
    await orgApi.updateOrgUser(u.id, { active: !u.active });
    showToast({ type: "success", message: u.active ? "已停用" : "已启用" });
    load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}

async function removeU(u: OrgUser) {
  try {
    await showConfirmDialog({ title: "移除组织用户", message: `移除 ${u.user.email}？该账号将无法访问本组织管理端` });
  } catch {
    return;
  }
  try {
    await orgApi.removeOrgUser(u.id);
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "已移除" });
    load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "移除失败");
  }
}

const PREMS_TEXT: Record<string, string> = { superadmin: "超级管理员", admin: "管理员", user: "普通用户" };
const PERM_LABELS: Record<string, string> = {
  "org:members:read": "成员查看",
  "org:members:write": "成员管理",
  "org:points:read": "积分查看",
  "org:points:exec": "积分发放",
  "org:points:archive": "流水归档",
  "org:templates:write": "模板管理",
  "org:schedule:write": "日程管理",
  "org:schedule:review": "日程审核",
  "org:tasks:write": "任务管理",
  "org:audit:read": "审计查看",
  "org:orgusers:write": "组织用户管理",
  "org:archive:read": "归档查看",
};

onMounted(load);
</script>

<template>
  <div>
    <van-nav-bar title="组织用户" left-arrow fixed placeholder @click-left="onBack">
      <template #right>
        <span class="nav-add" @click="openInvite">邀请</span>
      </template>
    </van-nav-bar>

    <div class="page-hint">组织用户 = 可登录本组织管理端的系统账号。权限仅对普通用户生效，owner/超管全权。</div>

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
      <van-swipe-cell v-for="u in list" :key="u.id">
        <div class="m-card ou-row" @click="openPerms(u)">
          <div class="avatar" :class="{ inactive: !u.active }">{{ u.user.name.slice(0, 1) }}</div>
          <div class="info">
            <div class="name-line">
              <span class="name">{{ u.user.name }}</span>
              <van-tag plain :type="u.user.prems === 'user' ? 'primary' : 'warning'">{{ PREMS_TEXT[u.user.prems] ?? u.user.prems }}</van-tag>
              <van-tag v-if="!u.active" type="default">已停用</van-tag>
            </div>
            <div class="email">{{ u.user.email }}</div>
            <div v-if="u.user.prems === 'user' && u.permissions" class="perm-count">{{ Object.keys(JSON.parse(u.permissions || "[]")).length ? `${JSON.parse(u.permissions).length} 项权限` : "未配权限" }}</div>
          </div>
        </div>
        <template #right>
          <van-button square type="primary" text="权限" class="sq" @click="openPerms(u)" />
          <van-button square :type="u.active ? 'warning' : 'success'" :text="u.active ? '停用' : '启用'" class="sq" @click="toggleActive(u)" />
          <van-button square type="danger" text="移除" class="sq" @click="removeU(u)" />
        </template>
      </van-swipe-cell>
      <van-empty v-if="!list.length" description="暂无组织用户">
        <van-button round type="primary" size="small" class="empty-btn" @click="openInvite">邀请系统用户</van-button>
      </van-empty>
    </template>

    <!-- 邀请 -->
    <van-popup :show="showInvite" position="bottom" round @update:show="(v: boolean) => !v && (showInvite = false)">
      <div class="popup-title">邀请系统用户</div>
      <van-search v-model="inviteSearch" placeholder="搜索邮箱/姓名" />
      <div class="cand-list">
        <div v-for="u in candidates" :key="u.id" class="cand-row" @click="invite(u)">
          <span class="cand-email">{{ u.email }}</span>
          <span class="cand-name">{{ u.name }} · {{ PREMS_TEXT[u.prems] ?? u.prems }}</span>
        </div>
        <van-empty v-if="!candidates.length" :description="inviteSearch ? '未找到匹配的用户' : '所有系统账号都已在组织内'" :image-size="50" />
      </div>
    </van-popup>

    <!-- 权限编辑 -->
    <van-popup :show="!!editing" position="bottom" round :style="{ height: '80vh' }" @update:show="(v: boolean) => !v && (editing = null)">
      <div class="popup-title">权限 · {{ editing?.user.email }}</div>
      <div class="perm-list">
        <div class="perm-hint">点选开关权限（仅影响普通用户角色）</div>
        <div v-for="(label, key) in PERM_LABELS" :key="key" class="perm-row" @click="togglePerm(key)">
          <span>{{ label }}</span>
          <span class="perm-key">{{ key }}</span>
          <van-icon :name="perms.has(key) ? 'checked' : 'circle'" :color="perms.has(key) ? '#1989fa' : '#c8c9cc'" size="20" />
        </div>
        <div v-if="catalog" class="perm-catalog">
          <div class="perm-hint">组织权限目录（{{ catalog.org?.length ?? 0 }} 项）</div>
          <div v-for="p in catalog.org ?? []" :key="p.key" class="perm-row" @click="togglePerm(p.key)">
            <span>{{ p.label || p.key }}</span>
            <span class="perm-key">{{ p.key }}</span>
            <van-icon :name="perms.has(p.key) ? 'checked' : 'circle'" :color="perms.has(p.key) ? '#1989fa' : '#c8c9cc'" size="20" />
          </div>
        </div>
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="perms.clear(); perms = new Set(perms)">清空</van-button>
        <van-button block round type="primary" @click="savePerms">保存</van-button>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.page-hint { font-size: 12px; color: #969799; padding: 10px 16px; }
.nav-add { color: #1989fa; font-size: 14px; }
.empty-btn { margin-top: 8px; }
.ou-row { display: flex; align-items: center; gap: 12px; cursor: pointer; }
.ou-row:active { background: #f2f3f5; }
.avatar { width: 42px; height: 42px; border-radius: 50%; background: #ee9c01; color: #fff; font-size: 18px; display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.avatar.inactive { background: #c8c9cc; }
.info { flex: 1; min-width: 0; }
.name-line { display: flex; align-items: center; gap: 6px; }
.name { font-size: 15px; font-weight: 500; color: #323233; }
.email { font-size: 12px; color: #969799; margin-top: 2px; }
.perm-count { font-size: 11px; color: #1989fa; margin-top: 2px; }
.sq { height: 100%; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.cand-list { max-height: 55vh; overflow-y: auto; padding-bottom: calc(12px + var(--safe-bottom)); }
.cand-row { display: flex; justify-content: space-between; align-items: center; padding: 13px 18px; font-size: 14px; border-bottom: 1px solid #f2f3f5; }
.cand-row:active { background: #f2f3f5; }
.cand-email { color: #323233; }
.cand-name { font-size: 12px; color: #969799; }
.perm-list { overflow-y: auto; max-height: calc(80vh - 130px); }
.perm-hint { font-size: 12px; color: #969799; padding: 8px 16px; }
.perm-row { display: flex; align-items: center; gap: 10px; padding: 12px 16px; border-bottom: 1px solid #f7f8fa; font-size: 14px; color: #323233; }
.perm-key { flex: 1; text-align: right; font-size: 11px; color: #c8c9cc; font-family: monospace; }
.perm-catalog { margin-top: 10px; border-top: 1px solid #ebedf0; }
.popup-foot { display: flex; gap: 12px; padding: 10px 16px calc(12px + var(--safe-bottom)); }
</style>
