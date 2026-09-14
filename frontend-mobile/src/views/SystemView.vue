<script setup lang="ts">
/** 超管聚合页：系统状态 / 系统配置 / 公共配置 / 全局公告 / 用户管理（对齐桌面 SystemView + UsersView + AlertsView） */
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { systemApi, alertApi, userApi, type SystemStatus, type Alert, type User, type PermissionCatalog } from "@/api";
import { useAuthStore } from "@/stores/auth";

const router = useRouter();
const auth = useAuthStore();
const isSuper = computed(() => auth.user?.prems === "superadmin");

const tab = ref(0);

/* ---------- 系统状态 ---------- */
const status = ref<SystemStatus | null>(null);
async function loadStatus() {
  try {
    status.value = await systemApi.getStatus();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  }
}
function fmtUptime(sec: number) {
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return d ? `${d}天${h}时` : h ? `${h}时${m}分` : `${m}分`;
}

/* ---------- 配置（系统 config + 公共 cfg） ---------- */
const configKv = ref<{ key: string; value: string }[]>([]);
const cfgKv = ref<{ key: string; value: string }[]>([]);
const editingKv = ref<{ list: "config" | "cfg"; key: string; value: string; isNew: boolean } | null>(null);

async function loadConfig() {
  try {
    const [c, g] = await Promise.all([systemApi.getConfig(), systemApi.getCfg()]);
    configKv.value = Object.entries(c).map(([key, value]) => ({ key, value }));
    cfgKv.value = Object.entries(g).map(([key, value]) => ({ key, value }));
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  }
}

function openKv(list: "config" | "cfg", key = "", value = "") {
  editingKv.value = { list, key, value, isNew: !key };
}
async function saveKv() {
  if (!editingKv.value) return;
  if (!editingKv.value.key.trim()) return showToast("请输入键名");
  try {
    if (editingKv.value.list === "config") await systemApi.setConfig(editingKv.value.key.trim(), editingKv.value.value);
    else await systemApi.setCfg(editingKv.value.key.trim(), editingKv.value.value);
    showToast({ type: "success", message: "已保存" });
    editingKv.value = null;
    loadConfig();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  }
}

/* ---------- 全局公告 ---------- */
const alerts = ref<Alert[]>([]);
const showAlert = ref(false);
const alertForm = ref({ id: "", content: "" });
async function loadAlerts() {
  try {
    const d = await alertApi.list({ page: 1, pageSize: 50 });
    alerts.value = d.list;
  } catch {
    alerts.value = [];
  }
}
function openAlert(a?: Alert) {
  alertForm.value = a ? { id: a.id, content: a.content } : { id: "", content: "" };
  showAlert.value = true;
}
async function saveAlert() {
  if (!alertForm.value.content.trim()) return showToast("请输入内容");
  try {
    if (alertForm.value.id) await alertApi.update(alertForm.value.id, { content: alertForm.value.content.trim() });
    else await alertApi.create(alertForm.value.content.trim());
    showToast({ type: "success", message: "已保存" });
    showAlert.value = false;
    loadAlerts();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  }
}
async function toggleAlert(a: Alert) {
  try {
    await alertApi.update(a.id, { active: !a.active });
    showToast({ type: "success", message: a.active ? "已停用" : "已启用" });
    loadAlerts();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "操作失败");
  }
}

/* ---------- 用户管理 ---------- */
const users = ref<User[]>([]);
const userQ = ref("");
const showUser = ref(false);
const userForm = ref({ id: "", email: "", name: "", password: "", prems: "user" as "user" | "admin" | "superadmin", active: true });
const userSaving = ref(false);

async function loadUsers() {
  try {
    const d = await userApi.manage.list({ page: 1, pageSize: 100, q: userQ.value || undefined });
    users.value = d.list;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  }
}

function openUser(u?: User) {
  userForm.value = u
    ? { id: u.id, email: u.email, name: u.name, password: "", prems: u.prems, active: u.active }
    : { id: "", email: "", name: "", password: "", prems: "user", active: true };
  showUser.value = true;
}

async function saveUser() {
  const f = userForm.value;
  if (!f.id && !f.email.trim()) return showToast("请输入邮箱");
  if (!f.name.trim()) return showToast("请输入姓名");
  if (!f.id && !f.password) return showToast("请设置初始密码");
  userSaving.value = true;
  try {
    if (f.id) {
      await userApi.manage.update(f.id, {
        name: f.name.trim(),
        prems: f.prems,
        active: f.active,
        ...(f.password && { password: f.password }),
      });
    } else {
      await userApi.manage.create({ email: f.email.trim(), name: f.name.trim(), password: f.password, prems: f.prems });
    }
    navigator.vibrate?.(15);
    showToast({ type: "success", message: f.id ? "已保存" : "已创建" });
    showUser.value = false;
    loadUsers();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    userSaving.value = false;
  }
}

async function removeUser(u: User) {
  try {
    await showConfirmDialog({ title: "删除用户", message: `删除 ${u.email}？该操作不可恢复` });
  } catch {
    return;
  }
  try {
    await userApi.manage.remove(u.id);
    showToast({ type: "success", message: "已删除" });
    loadUsers();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "删除失败");
  }
}

const PREMS_TEXT: Record<string, string> = { superadmin: "超管", admin: "管理员", user: "用户" };

/* ---------- 权限目录 ---------- */
const permCatalog = ref<PermissionCatalog | null>(null);
async function loadPerms() {
  try {
    permCatalog.value = await systemApi.getPermissions();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
  }
}

function onTabChange() {
  if (tab.value === 0) loadStatus();
  else if (tab.value === 1) loadConfig();
  else if (tab.value === 2) loadAlerts();
  else if (tab.value === 3) loadUsers();
  else if (tab.value === 4) loadPerms();
}

onMounted(() => {
  if (!isSuper.value) {
    showToast("需要超级管理员权限");
    router.back();
    return;
  }
  loadStatus();
});
</script>

<template>
  <div>
    <van-nav-bar title="系统管理" left-arrow fixed placeholder @click-left="router.back()" />
    <van-tabs v-model:active="tab" sticky @change="onTabChange">
      <van-tab title="状态">
        <template v-if="status">
          <div class="stat-block">
            <div class="sec-title">运行时</div>
            <div class="kv-grid">
              <div class="kv"><span>运行时长</span><b>{{ fmtUptime(status.runtime.uptimeSec) }}</b></div>
              <div class="kv"><span>Node</span><b>{{ status.runtime.nodeVersion }}</b></div>
              <div class="kv"><span>平台</span><b>{{ status.runtime.platform }}</b></div>
              <div class="kv"><span>CPU</span><b>{{ status.runtime.cpuCount }} 核</b></div>
              <div class="kv"><span>内存 RSS</span><b>{{ status.runtime.memory.rssMB }} MB</b></div>
              <div class="kv"><span>堆使用</span><b>{{ status.runtime.memory.heapUsedMB }} MB</b></div>
            </div>
            <div class="sec-title">请求 / 登录</div>
            <div class="kv-grid">
              <div class="kv"><span>总请求</span><b>{{ status.requests.total }}</b></div>
              <div class="kv"><span>成功</span><b class="ok">{{ status.requests.ok }}</b></div>
              <div class="kv"><span>4xx</span><b>{{ status.requests.clientError }}</b></div>
              <div class="kv"><span>5xx</span><b class="bad">{{ status.requests.serverError }}</b></div>
              <div class="kv"><span>登录成功</span><b class="ok">{{ status.logins.success }}</b></div>
              <div class="kv"><span>登录失败</span><b class="bad">{{ status.logins.failed }}</b></div>
            </div>
            <div class="sec-title">数据统计</div>
            <div class="kv-grid">
              <div class="kv"><span>用户</span><b>{{ status.stats.users }} / {{ status.stats.activeUsers }}</b></div>
              <div class="kv"><span>组织</span><b>{{ status.stats.orgs }} / {{ status.stats.activeOrgs }}</b></div>
              <div class="kv"><span>成员</span><b>{{ status.stats.orgMembers }}</b></div>
              <div class="kv"><span>流水</span><b>{{ status.stats.pointLogs }} / {{ status.stats.activePointLogs }}</b></div>
              <div class="kv"><span>日程</span><b>{{ status.stats.schedules }}</b></div>
              <div class="kv"><span>审计</span><b>{{ status.stats.auditLogs }}</b></div>
            </div>
          </div>
        </template>
        <van-loading v-else class="pg-pad" vertical>加载中…</van-loading>
      </van-tab>

      <van-tab title="配置">
        <div class="sec-title with-btn">
          系统配置（敏感项）
          <van-button size="mini" plain round icon="plus" @click="openKv('config')">新增</van-button>
        </div>
        <div v-for="kv in configKv" :key="kv.key" class="kv-row" @click="openKv('config', kv.key, kv.value)">
          <span class="k">{{ kv.key }}</span>
          <span class="v">{{ kv.value.length > 24 ? kv.value.slice(0, 24) + "…" : kv.value }}</span>
        </div>
        <div class="sec-title with-btn">
          公共配置（站点展示）
          <van-button size="mini" plain round icon="plus" @click="openKv('cfg')">新增</van-button>
        </div>
        <div v-for="kv in cfgKv" :key="kv.key" class="kv-row" @click="openKv('cfg', kv.key, kv.value)">
          <span class="k">{{ kv.key }}</span>
          <span class="v">{{ kv.value.length > 24 ? kv.value.slice(0, 24) + "…" : kv.value }}</span>
        </div>
        <van-empty v-if="!configKv.length && !cfgKv.length" description="暂无配置项" :image-size="60" />
      </van-tab>

      <van-tab title="全局公告">
        <div class="sec-title with-btn">
          系统公告（登录后可见）
          <van-button size="mini" plain round icon="plus" @click="openAlert()">新增</van-button>
        </div>
        <div v-for="a in alerts" :key="a.id" class="m-card alert-row" @click="openAlert(a)">
          <div class="alert-content">{{ a.content }}</div>
          <div class="alert-meta">
            <van-tag :type="a.active ? 'success' : 'default'">{{ a.active ? "启用中" : "已停用" }}</van-tag>
            <span>{{ new Date(a.createdAt).toLocaleDateString() }}</span>
            <van-button size="mini" plain round :type="a.active ? 'danger' : 'success'" @click.stop="toggleAlert(a)">{{ a.active ? "停用" : "启用" }}</van-button>
          </div>
        </div>
        <van-empty v-if="!alerts.length" description="暂无公告" :image-size="60" />
      </van-tab>

      <van-tab title="用户管理">
        <van-search v-model="userQ" placeholder="搜索邮箱/姓名" @search="loadUsers" />
        <van-swipe-cell v-for="u in users" :key="u.id">
          <div class="m-card user-row" @click="openUser(u)">
            <div class="info">
              <div class="name-line">
                <span class="name">{{ u.name }}</span>
                <van-tag plain :type="u.prems === 'superadmin' ? 'danger' : u.prems === 'admin' ? 'warning' : 'primary'">{{ PREMS_TEXT[u.prems] }}</van-tag>
                <van-tag v-if="!u.active" type="default">停用</van-tag>
              </div>
              <div class="email">{{ u.email }}</div>
            </div>
          </div>
          <template #right>
            <van-button square type="primary" text="编辑" class="sq" @click="openUser(u)" />
            <van-button square type="danger" text="删除" class="sq" @click="removeUser(u)" />
          </template>
        </van-swipe-cell>
        <van-empty v-if="!users.length" description="无匹配用户" :image-size="60" />
      </van-tab>

      <!-- 权限目录（只读） -->
      <van-tab title="权限目录">
        <template v-if="permCatalog">
          <div class="stat-block">
            <div class="sec-title">系统级权限（User.permissions）</div>
            <div v-for="p in permCatalog.system" :key="p.key" class="perm-row">
              <div class="perm-key">{{ p.key }}</div>
              <div class="perm-desc"><b>{{ p.label }}</b> {{ p.desc }}</div>
            </div>
          </div>
          <div class="stat-block">
            <div class="sec-title">组织级权限（OrgUser.permissions）</div>
            <div v-for="p in permCatalog.org" :key="p.key" class="perm-row">
              <div class="perm-key">{{ p.key }}</div>
              <div class="perm-desc"><b>{{ p.label }}</b> {{ p.desc }}</div>
            </div>
            <div class="perm-hint">owner / superadmin 天然拥有全部组织级权限，无需单独授权。</div>
          </div>
          <div class="stat-block">
            <div class="sec-title">授权预设模板（组织）</div>
            <div v-for="t in permCatalog.templates.org" :key="t.key" class="perm-row">
              <div class="perm-key">{{ t.name }}</div>
              <div class="perm-desc">{{ t.description }}</div>
              <div class="perm-tags"><van-tag v-for="k in t.permissions" :key="k" plain size="medium" class="ptag">{{ k }}</van-tag></div>
            </div>
          </div>
        </template>
        <van-empty v-else description="上拉加载权限目录" :image-size="60" />
      </van-tab>
    </van-tabs>

    <van-floating-bubble v-if="tab === 2" axis="y" icon="plus" @click="openAlert()" />

    <!-- KV 编辑 -->
    <van-popup :show="!!editingKv" position="bottom" round @update:show="(v: boolean) => !v && (editingKv = null)">
      <div class="popup-title">{{ editingKv?.isNew ? "新增配置" : "编辑配置" }}（{{ editingKv?.list === "config" ? "系统" : "公共" }}）</div>
      <van-cell-group inset>
        <van-field v-model="editingKv!.key" label="键" :disabled="!editingKv?.isNew" placeholder="配置键" />
        <van-field v-model="editingKv!.value" label="值" type="textarea" rows="3" autosize placeholder="配置值" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="editingKv = null">取消</van-button>
        <van-button block round type="primary" @click="saveKv">保存</van-button>
      </div>
    </van-popup>

    <!-- 公告编辑 -->
    <van-popup v-model:show="showAlert" position="bottom" round>
      <div class="popup-title">{{ alertForm.id ? "编辑公告" : "发布公告" }}</div>
      <van-cell-group inset>
        <van-field v-model="alertForm.content" type="textarea" rows="4" autosize maxlength="500" show-word-limit placeholder="公告内容" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showAlert = false">取消</van-button>
        <van-button block round type="primary" @click="saveAlert">保存</van-button>
      </div>
    </van-popup>

    <!-- 用户编辑 -->
    <van-popup v-model:show="showUser" position="bottom" round>
      <div class="popup-title">{{ userForm.id ? "编辑用户" : "创建用户" }}</div>
      <van-cell-group inset>
        <van-field v-if="!userForm.id" v-model="userForm.email" label="邮箱" placeholder="登录邮箱" />
        <van-field v-else :model-value="userForm.email" label="邮箱" disabled />
        <van-field v-model="userForm.name" label="姓名" maxlength="20" />
        <van-field v-model="userForm.password" label="密码" type="password" :placeholder="userForm.id ? '留空不修改' : '初始密码'" />
        <van-field label="角色">
          <template #input>
            <van-radio-group v-model="userForm.prems" direction="horizontal">
              <van-radio name="user">用户</van-radio>
              <van-radio name="admin">管理员</van-radio>
              <van-radio name="superadmin">超管</van-radio>
            </van-radio-group>
          </template>
        </van-field>
        <van-cell v-if="userForm.id" title="启用">
          <template #right-icon>
            <van-switch v-model="userForm.active" size="22" />
          </template>
        </van-cell>
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showUser = false">取消</van-button>
        <van-button block round type="primary" :loading="userSaving" @click="saveUser">保存</van-button>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.sec-title { font-size: 14px; font-weight: 600; color: #323233; padding: 14px 16px 8px; }
.sec-title.with-btn { display: flex; justify-content: space-between; align-items: center; }
.kv-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; padding: 0 12px; }
.kv { background: #fff; border-radius: 10px; padding: 10px 6px; text-align: center; }
.kv span { display: block; font-size: 11px; color: #969799; }
.kv b { font-size: 14px; color: #323233; }
.kv b.ok { color: #07c160; }
.kv b.bad { color: #ee0a24; }
.kv-row { display: flex; justify-content: space-between; align-items: center; padding: 12px 16px; background: #fff; border-bottom: 1px solid #f7f8fa; }
.kv-row .k { font-size: 13px; color: #323233; font-family: monospace; }
.kv-row .v { font-size: 12px; color: #969799; max-width: 55%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.alert-row { display: flex; flex-direction: column; gap: 6px; }
.alert-content { font-size: 14px; color: #323233; white-space: pre-wrap; }
.alert-meta { display: flex; align-items: center; gap: 10px; font-size: 12px; color: #969799; }
.alert-meta .van-button { margin-left: auto; }
.user-row { display: flex; align-items: center; }
.info { flex: 1; min-width: 0; }
.name-line { display: flex; align-items: center; gap: 6px; }
.name { font-size: 15px; font-weight: 500; color: #323233; }
.email { font-size: 12px; color: #969799; margin-top: 2px; }
.sq { height: 100%; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + var(--safe-bottom)); }
.perm-row { background: #fff; border-radius: 10px; padding: 10px 12px; margin: 0 12px 8px; }
.perm-key { font-family: monospace; font-size: 12px; color: #1989fa; margin-bottom: 4px; }
.perm-desc { font-size: 12px; color: #646566; }
.perm-desc b { color: #323233; margin-right: 6px; }
.perm-tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; }
.ptag { font-size: 10px; }
.perm-hint { font-size: 11px; color: #969799; padding: 2px 12px 12px; }
</style>
