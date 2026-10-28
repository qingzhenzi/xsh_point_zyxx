<script setup lang="ts">
/** 公告：组织公告（可发布，管理员可编辑/删除）+ 系统公告（只读，对齐桌面 OrgAlerts + AlertsView） */
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { orgApi, alertApi, type Alert, type AlertAttachment, type AlertReadStats } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { useOrgCtx } from "@app/stores/orgctx";
import FilesUpload from "@app/components/FilesUpload.vue";
import { useSafeBack } from "@app/composables/navigation";
import { useLatest, withRefresh } from "@app/composables/latest";
import { createResume, hydrateList, saveList, trackSync } from "@app/utils/dataCache";

const onBack = useSafeBack();

const router = useRouter();
const route = useRoute();
const ctx = useOrgCtx();
/** 竞态守卫：快速切「组织公告/系统公告」tab 时旧响应丢弃 */
const L = useLatest();
const auth = useAuthStore();

const tab = ref<"org" | "system">("org");
const canManage = computed(
  () => auth.user?.prems === "superadmin" || auth.user?.prems === "admin" || (ctx.org && auth.user && ctx.org.ownerUserId === auth.user.id)
);
/** 系统公告管理（admin+） */
const isSysAdmin = computed(() => auth.user?.prems === "superadmin" || auth.user?.prems === "admin");

/* ---------- 组织公告列表 ---------- */
const items = ref<Alert[]>([]);
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const loading = ref(false);
const finished = ref(false);
const refreshing = ref(false);

/** 缓存兕底（组织/系统公告分 key）：冷启动/切 tab 先渲染缓存 */
const hadCache = ref(false);
const hadSysCache = ref(false);
/** 进度重放（缓冲式）：重拉数据先攒缓冲不碰列表，补齐到缓存原进度后一次性覆盖，避免先缩回第一页的闪烁 */
const resume = createResume<Alert>();
const sysResume = createResume<Alert>();
/** 挂载/切 tab 首拉标志：区分缓存重拉（保持重放）与用户下拉刷新（放弃重放直接覆盖） */
let resumeBoot = false;
function hydrateCurrent() {
  resume.abort();
  sysResume.abort();
  if (tab.value === "system") {
    hadSysCache.value = hydrateList("ntc:sys", { list: sysItems, total: sysTotal, finished: sysFinished, page: sysPage });
    if (hadSysCache.value) sysResume.start(sysPage.value);
  } else {
    hadCache.value = ctx.orgId
      ? hydrateList(`ntc:${ctx.orgId}`, { list: items, total, finished, page })
      : false;
    if (hadCache.value) resume.start(page.value);
  }
}
/** 挂载/切 tab 的首拉：保持重放（reset 分支不 abort） */
function bootLoad() {
  resumeBoot = true;
  if (tab.value === "system") loadSystem(true);
  else loadPage(true);
  resumeBoot = false;
}

async function loadPage(reset = false) {
  const orgId = ctx.orgId;
  if (!orgId) return;
  const s = L.begin();
  if (reset) {
    if (!resumeBoot) resume.abort(); // 用户下拉刷新：放弃重放缓冲，直接覆盖模式
    page.value = 1;
    finished.value = false;
  }
  loading.value = true;
  try {
    const data = await trackSync(() => orgApi.listAlerts(orgId, { page: page.value, pageSize }));
    if (!L.is(s)) return; // 快速切 tab 时旧响应丢弃
    total.value = data.total;
    if (resume.active) {
      const r = resume.push(data.list, data.total, pageSize, page.value);
      finished.value = r.finished;
      page.value = r.page;
      if (r.go) {
        saveList(`ntc:${orgId}`, r.list, total.value, false, r.page);
        void loadPage();
        return;
      }
      items.value = resume.take(); // 一次性覆盖
      tryOpenPending(items.value);
    } else {
      items.value = reset ? data.list : [...items.value, ...data.list];
      if (items.value.length >= data.total || data.list.length < pageSize) finished.value = true;
      else page.value += 1;
      tryOpenPending(items.value);
    }
    saveList(`ntc:${orgId}`, items.value, total.value, finished.value, page.value);
    hadCache.value = false;
  } catch (e) {
    resume.abort(); // 重放失败：保留原列表（缓存数据）
    if (L.is(s) && !hadCache.value) showToast(e instanceof Error ? e.message : "加载失败");
    if (L.is(s)) finished.value = true;
  } finally {
    if (L.is(s)) {
      loading.value = false;
      refreshing.value = false;
    }
  }
}

function onRefresh() {
  navigator.vibrate?.(10);
  void withRefresh(refreshing, () => (tab.value === "org" ? loadPage(true) : loadSystem(true)));
}

/* ---------- 系统公告（只读） ---------- */
const sysItems = ref<Alert[]>([]);
const sysPage = ref(1);
const sysTotal = ref(0);
const sysLoading = ref(false);
const sysFinished = ref(false);

async function loadSystem(reset = false) {
  const s = L.begin();
  if (reset) {
    sysPage.value = 1;
    sysFinished.value = false;
  }
  sysLoading.value = true;
  try {
    const d = await trackSync(() => alertApi.list({ page: sysPage.value, pageSize }));
    if (!L.is(s)) return; // 快速切 tab 时旧响应丢弃
    sysTotal.value = d.total;
    if (sysResume.active) {
      const r = sysResume.push(d.list, d.total, pageSize, sysPage.value);
      sysFinished.value = r.finished;
      sysPage.value = r.page;
      if (r.go) {
        saveList("ntc:sys", r.list, sysTotal.value, false, r.page);
        void loadSystem();
        return;
      }
      sysItems.value = sysResume.take(); // 一次性覆盖
      tryOpenPending(sysItems.value);
    } else {
      sysItems.value = reset ? d.list : [...sysItems.value, ...d.list];
      if (sysItems.value.length >= d.total || d.list.length < pageSize) sysFinished.value = true;
      else sysPage.value += 1;
      tryOpenPending(sysItems.value);
    }
    saveList("ntc:sys", sysItems.value, sysTotal.value, sysFinished.value, sysPage.value);
    hadSysCache.value = false;
  } catch {
    sysResume.abort();
    if (L.is(s)) sysFinished.value = true;
  } finally {
    if (L.is(s)) sysLoading.value = false;
  }
}

/* ---------- 发布 / 编辑 ---------- */
const showPublish = ref(false);
const content = ref("");
const publishing = ref(false);
const pubFiles = ref<File[]>([]);
/** 新上传附件是否公开（免登录可下载） */
const pubPublic = ref(false);
/** 弹窗公告开关（可选：开启后成员进入时自动弹出，需确认已读） */
const pubPopup = ref(false);

/** 打开公告附件（新窗口；图片 inline 预览，其他自动下载） */
function openAtt(id: string) {
  window.open(`/api/alert/attachment/${id}`, "_blank");
}

/** 公告详情弹层（完整内容 + 附件）；打开时自动记录已读 */
const detail = ref<Alert | null>(null);
async function openDetail(a: Alert) {
  detail.value = a;
  if (auth.user && !a.readAt) {
    try {
      await alertApi.markRead([a.id]);
      a.readAt = new Date().toISOString();
      if (detail.value?.id === a.id) detail.value = { ...a };
    } catch {
      /* 已读记录失败不影响查看 */
    }
  }
}

/** 从首页横幅跳入：/notices?tab=org|system&open=<公告id> —— 加载完自动打开对应公告详情 */
let pendingOpen = typeof route.query.open === "string" ? route.query.open : "";
function tryOpenPending(list: Alert[]) {
  if (!pendingOpen) return;
  const hit = list.find((a) => a.id === pendingOpen);
  if (hit) {
    pendingOpen = "";
    openDetail(hit);
  }
}

async function publish() {
  if (!content.value.trim()) return showToast("请输入公告内容");
  publishing.value = true;
  try {
    const alert = await orgApi.createAlert(ctx.orgId!, content.value.trim(), { isPopup: pubPopup.value });
    if (pubFiles.value.length) {
      try {
        await alertApi.uploadAttachments(alert.id, pubFiles.value, pubPublic.value);
      } catch (err) {
        showToast(`公告已发布，但附件上传失败：${err instanceof Error ? err.message : "未知错误"}`);
      }
    }
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "已发布" });
    showPublish.value = false;
    content.value = "";
    pubFiles.value = [];
    pubPopup.value = false;
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "发布失败");
  } finally {
    publishing.value = false;
  }
}

const editing = ref<Alert | null>(null);
const editContent = ref("");
const editSaving = ref(false);
const editAtts = ref<AlertAttachment[]>([]);
const editFiles = ref<File[]>([]);
/** 新增附件是否公开 */
const editPublic = ref(false);
/** 编辑弹窗公告开关 */
const editPopup = ref(false);

function openEdit(a: Alert) {
  editing.value = a;
  editContent.value = a.content;
  editAtts.value = [...(a.attachments ?? [])];
  editFiles.value = [];
  editPublic.value = false;
  editPopup.value = a.isPopup;
}

async function removeEditAtt(att: AlertAttachment) {
  try {
    await alertApi.removeAttachment(att.id);
    editAtts.value = editAtts.value.filter((x) => x.id !== att.id);
    navigator.vibrate?.(10);
    showToast("附件已删除");
  } catch (e) {
    showToast(e instanceof Error ? e.message : "删除失败");
  }
}

async function saveEdit() {
  if (!editing.value) return;
  if (!editContent.value.trim()) return showToast("请输入公告内容");
  editSaving.value = true;
  try {
    await alertApi.update(editing.value.id, { content: editContent.value.trim(), isPopup: editPopup.value });
    if (editFiles.value.length) {
      try {
        await alertApi.uploadAttachments(editing.value.id, editFiles.value, editPublic.value);
      } catch (err) {
        showToast(`内容已保存，但附件上传失败：${err instanceof Error ? err.message : "未知错误"}`);
      }
    }
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "已保存" });
    editing.value = null;
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "保存失败");
  } finally {
    editSaving.value = false;
  }
}

async function removeAlert(a: Alert) {
  try {
    await showConfirmDialog({ title: "删除公告", message: "删除后成员端不可见，确认删除？" });
  } catch {
    return;
  }
  try {
    await alertApi.remove(a.id);
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "已删除" });
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "删除失败");
  }
}

function onTabChange(name: string | number) {
  tab.value = name as "org" | "system";
  hydrateCurrent();
  bootLoad();
}

/** 支持 /notices?tab=system 直达指定页签（首页系统公告横幅跳入） */
const qTab = route.query.tab === "system" ? "system" : "org";
tab.value = qTab;

function fmt(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}
function fmtDateTime(iso: string) {
  const d = new Date(iso);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${fmt(iso)} ${hh}:${mm}`;
}

/* ---------- 已读统计（管理员：完整记录应读/已读/未读名单） ---------- */
const showReads = ref(false);
const readStats = ref<AlertReadStats | null>(null);
const readStatsLoading = ref(false);
const canSeeStats = computed(() => (detail.value ? (detail.value.orgId ? canManage.value : isSysAdmin.value) : false));
async function openReads() {
  if (!detail.value) return;
  showReads.value = true;
  readStatsLoading.value = true;
  try {
    readStats.value = await alertApi.reads(detail.value.id);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "获取已读统计失败");
    showReads.value = false;
  } finally {
    readStatsLoading.value = false;
  }
}

onMounted(() => {
  hydrateCurrent();
  bootLoad();
});
</script>

<template>
  <div>
    <van-nav-bar title="公告" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack">
      <template #right>
        <span v-if="tab === 'org' && canManage" class="nav-add" @click="showPublish = true">发布</span>
      </template>
    </van-nav-bar>
    <van-tabs v-model:active="tab" @change="onTabChange">
      <van-tab title="组织公告" name="org" />
      <van-tab title="系统公告" name="system" />
    </van-tabs>

    <!-- 组织公告 -->
    <van-pull-refresh v-if="tab === 'org'" v-model="refreshing" @refresh="onRefresh">
      <van-list v-model:loading="loading" :finished="finished" finished-text="没有更多了" @update:loading="(v: boolean) => v && !refreshing && loadPage()">
        <div v-for="a in items" :key="a.id" class="m-card notice-card" role="button" @click="openDetail(a)">
          <div class="notice-content">
            <span v-if="auth.user && !a.readAt" class="unread-dot" />
            <van-tag v-if="a.isPopup" plain type="primary" class="pop-tag">弹窗</van-tag>{{ a.content }}
          </div>
          <div v-if="a.attachments?.length" class="notice-atts">
            <span v-for="att in a.attachments" :key="att.id" class="att-chip" @click.stop="openAtt(att.id)">{{ att.isPublic ? '📎' : '🔒' }} {{ att.fileName }}</span>
          </div>
          <div class="notice-foot">
            <span class="notice-time">{{ fmt(a.createdAt) }}<template v-if="auth.user"> · {{ a.readAt ? "已读" : "未读" }}</template></span>
            <span v-if="canManage" class="notice-ops">
              <span class="op" @click.stop="openEdit(a)">编辑</span>
              <span class="op danger" @click.stop="removeAlert(a)">删除</span>
            </span>
          </div>
        </div>
        <van-empty v-if="finished && !items.length" description="暂无公告" />
      </van-list>
    </van-pull-refresh>

    <!-- 系统公告 -->
    <van-pull-refresh v-else v-model="refreshing" @refresh="onRefresh">
      <van-list v-model:loading="sysLoading" :finished="sysFinished" finished-text="没有更多了" @update:loading="(v: boolean) => v && !refreshing && loadSystem()">
        <div v-for="a in sysItems" :key="a.id" class="m-card notice-card sys" role="button" @click="openDetail(a)">
          <div class="notice-content">
            <span v-if="auth.user && !a.readAt" class="unread-dot" />
            <van-tag v-if="a.isPopup" plain type="primary" class="pop-tag">弹窗</van-tag>{{ a.content }}
          </div>
          <div v-if="a.attachments?.length" class="notice-atts">
            <span v-for="att in a.attachments" :key="att.id" class="att-chip" @click.stop="openAtt(att.id)">{{ att.isPublic ? '📎' : '🔒' }} {{ att.fileName }}</span>
          </div>
          <div class="notice-foot"><span class="notice-time">{{ fmt(a.createdAt) }}<template v-if="auth.user"> · {{ a.readAt ? "已读" : "未读" }}</template></span></div>
        </div>
        <van-empty v-if="sysFinished && !sysItems.length" description="暂无系统公告" />
      </van-list>
    </van-pull-refresh>

    <!-- 发布公告 -->
    <van-popup v-model:show="showPublish" position="bottom" round>
      <div class="popup-title">发布公告</div>
      <van-cell-group inset>
        <van-field v-model="content" type="textarea" rows="4" autosize maxlength="500" show-word-limit placeholder="公告内容（成员端「首页/公告」可见）" />
        <van-cell title="弹窗公告" label="成员进入时自动弹出，确认后记录已读">
          <template #right-icon>
            <van-switch v-model="pubPopup" size="20px" />
          </template>
        </van-cell>
      </van-cell-group>
      <div class="form-sec">附件（选填）</div>
      <FilesUpload v-model="pubFiles" />
      <div class="public-row" @click="pubPublic = !pubPublic">
        <span>{{ pubPublic ? '🔓' : '🔒' }} 公开附件（未登录也可下载）</span>
        <van-switch v-model="pubPublic" size="20px" @click.stop />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showPublish = false">取消</van-button>
        <van-button block round type="primary" :loading="publishing" @click="publish">发布</van-button>
      </div>
    </van-popup>

    <!-- 编辑公告 -->
    <van-popup :show="!!editing" position="bottom" round @update:show="(v: boolean) => !v && (editing = null)">
      <div class="popup-title">编辑公告</div>
      <van-cell-group inset>
        <van-field v-model="editContent" type="textarea" rows="4" autosize maxlength="500" show-word-limit />
        <van-cell title="弹窗公告" label="成员进入时自动弹出，确认后记录已读">
          <template #right-icon>
            <van-switch v-model="editPopup" size="20px" />
          </template>
        </van-cell>
      </van-cell-group>
      <template v-if="editAtts.length">
        <div class="form-sec">已有附件</div>
        <div class="edit-atts">
          <div v-for="att in editAtts" :key="att.id" class="edit-att-row">
            <span class="att-chip" @click="openAtt(att.id)">{{ att.isPublic ? '📎' : '🔒' }} {{ att.fileName }}<template v-if="!att.isPublic">（不公开）</template></span>
            <span class="att-del" @click="removeEditAtt(att)">删除</span>
          </div>
        </div>
      </template>
      <div class="form-sec">新增附件（选填）</div>
      <FilesUpload v-model="editFiles" />
      <div class="public-row" @click="editPublic = !editPublic">
        <span>{{ editPublic ? '🔓' : '🔒' }} 公开新增附件（未登录也可下载）</span>
        <van-switch v-model="editPublic" size="20px" @click.stop />
      </div>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="editing = null">取消</van-button>
        <van-button block round type="primary" :loading="editSaving" @click="saveEdit">保存</van-button>
      </div>
    </van-popup>

    <!-- 公告详情（完整内容 + 附件） -->
    <van-popup :show="!!detail" position="bottom" round style="min-height: 40vh" @update:show="(v: boolean) => !v && (detail = null)">
      <template v-if="detail">
        <div class="popup-title">公告详情</div>
        <div class="detail-meta">
          <span class="d-src" :class="detail.orgId ? 'org' : 'sys'">{{ detail.orgId ? "组织公告" : "系统公告" }}</span>
          <span v-if="detail.isPopup" class="d-pop">弹窗</span>
          · {{ fmt(detail.createdAt) }}
          <template v-if="auth.user"> · {{ detail.readAt ? "已读" : "未读" }}</template>
        </div>
        <div class="detail-content">{{ detail.content }}</div>
        <template v-if="detail.attachments?.length">
          <div class="form-sec">附件（{{ detail.attachments.length }}）</div>
          <div class="notice-atts detail-atts">
            <span v-for="att in detail.attachments" :key="att.id" class="att-chip" @click="openAtt(att.id)">{{ att.isPublic ? '📎' : '🔒' }} {{ att.fileName }}</span>
          </div>
        </template>
        <div v-if="canSeeStats" class="read-entry" @click="openReads">
          <van-icon name="eye-o" color="#1989fa" />
          <span>已读统计（应读/已读/未读名单）</span>
          <van-icon name="arrow" color="#c8c9cc" />
        </div>
      </template>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="detail = null">关闭</van-button>
      </div>
    </van-popup>

    <!-- 已读统计名单（管理员） -->
    <van-popup :show="showReads" position="bottom" round :style="{ height: '72vh' }" @update:show="(v: boolean) => !v && (showReads = false)">
      <div class="popup-title">已读统计</div>
      <div v-if="readStatsLoading" class="reads-loading"><van-loading size="24" /></div>
      <template v-else-if="readStats">
        <div class="reads-summary">
          <div class="rs-item"><b>{{ readStats.total }}</b><span>应读</span></div>
          <div class="rs-item ok"><b>{{ readStats.readCount }}</b><span>已读</span></div>
          <div class="rs-item warn"><b>{{ readStats.unreadCount }}</b><span>未读</span></div>
        </div>
        <div class="form-sec">已读名单（{{ readStats.read.length }}）</div>
        <div class="reads-list">
          <div v-for="u in readStats.read" :key="u.userId" class="read-row">
            <span class="r-dot ok">✓</span>
            <span class="r-name">{{ u.name }}</span>
            <span class="r-time">{{ u.readAt ? fmtDateTime(u.readAt) : "" }}</span>
          </div>
          <div v-if="!readStats.read.length" class="reads-empty">还没有人已读</div>
        </div>
        <div class="form-sec">未读名单（{{ readStats.unread.length }}）</div>
        <div class="reads-list">
          <div v-for="u in readStats.unread" :key="u.userId" class="read-row">
            <span class="r-dot warn">!</span>
            <span class="r-name">{{ u.name }}</span>
            <span class="r-mail">{{ u.email }}</span>
          </div>
          <div v-if="!readStats.unread.length" class="reads-empty">全部已读 🎉</div>
        </div>
      </template>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showReads = false">关闭</van-button>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.nav-add { color: #1989fa; font-size: 14px; }
.notice-card {
  white-space: pre-wrap;
}
.notice-card.sys { border-left: 3px solid #1989fa; }
.notice-content {
  font-size: 14px;
  color: #323233;
  line-height: 1.6;
}
.notice-foot { display: flex; align-items: center; justify-content: space-between; margin-top: 8px; }
.notice-time { font-size: 12px; color: #c8c9cc; }
.notice-ops { display: flex; gap: 14px; }
.op { font-size: 12px; color: #1989fa; }
.op.danger { color: #ee0a24; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
/* 未读红点 + 弹窗标签 */
.unread-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #ee0a24;
  margin-right: 6px;
  vertical-align: middle;
}
.pop-tag { margin-right: 6px; vertical-align: middle; transform: scale(0.9); }
/* 详情来源徽标：系统（蓝）/ 组织（绿）明显区分 */
.d-src { color: #fff; font-size: 11px; border-radius: 4px; padding: 2px 6px; }
.d-src.sys { background: #1989fa; }
.d-src.org { background: #07c160; }
.d-pop { color: #ee9c01; font-size: 11px; border: 1px solid #ee9c01; border-radius: 4px; padding: 1px 5px; }
/* 已读统计 */
.read-entry {
  display: flex; align-items: center; gap: 8px;
  margin: 14px 16px 0; padding: 11px 12px;
  background: #f7f8fa; border-radius: 8px;
  font-size: 13px; color: #323233;
}
.read-entry span { flex: 1; }
.reads-loading { display: flex; justify-content: center; padding: 40px 0; }
.reads-summary { display: flex; justify-content: space-around; padding: 6px 16px 2px; }
.rs-item { text-align: center; }
.rs-item b { display: block; font-size: 22px; color: #323233; }
.rs-item span { font-size: 11px; color: #969799; }
.rs-item.ok b { color: #07c160; }
.rs-item.warn b { color: #ee9c01; }
.reads-list { max-height: 30vh; overflow-y: auto; padding: 0 16px; }
.read-row { display: flex; align-items: center; gap: 10px; padding: 9px 0; border-bottom: 1px solid #f2f3f5; }
.r-dot { flex: none; width: 18px; height: 18px; border-radius: 50%; font-size: 11px; color: #fff; display: flex; align-items: center; justify-content: center; }
.r-dot.ok { background: #07c160; }
.r-dot.warn { background: #ee9c01; }
.r-name { font-size: 14px; color: #323233; }
.r-time { margin-left: auto; font-size: 12px; color: #969799; }
.r-mail { margin-left: auto; font-size: 12px; color: #c8c9cc; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.reads-empty { text-align: center; font-size: 12px; color: #c8c9cc; padding: 16px 0; }
/* 附件公开开关 */
.public-row {
  display: flex; align-items: center; justify-content: space-between;
  margin: 12px 16px 0; padding: 10px 12px;
  background: #f7f8fa; border-radius: 8px;
  font-size: 13px; color: #323233;
}
/* 公告详情弹层 */
.detail-meta { text-align: center; font-size: 12px; color: #c8c9cc; padding-bottom: 6px; }
.detail-content {
  margin: 4px 16px 0; font-size: 14px; color: #323233;
  line-height: 1.7; white-space: pre-wrap; word-break: break-word;
}
.detail-atts { padding: 10px 16px 0; }
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + max(var(--app-kb), var(--safe-bottom))); }
.form-sec { font-size: 13px; font-weight: 600; color: #646566; padding: 14px 16px 0; }
.notice-atts { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.att-chip {
  font-size: 12px;
  color: #1989fa;
  background: #f0f8ff;
  border-radius: 6px;
  padding: 4px 8px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.edit-atts { padding: 8px 16px 0; }
.edit-att-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 6px 0; }
.att-del { font-size: 12px; color: #ee0a24; flex: none; }
</style>
