<script setup lang="ts">
/** 公告：组织公告（可发布，管理员可编辑/删除）+ 系统公告（只读，对齐桌面 OrgAlerts + AlertsView） */
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { orgApi, alertApi, type Alert, type AlertAttachment } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { useOrgCtx } from "@app/stores/orgctx";
import FilesUpload from "@app/components/FilesUpload.vue";

const router = useRouter();
const ctx = useOrgCtx();
const auth = useAuthStore();

const tab = ref<"org" | "system">("org");
const canManage = computed(
  () => auth.user?.prems === "superadmin" || auth.user?.prems === "admin" || (ctx.org && auth.user && ctx.org.ownerUserId === auth.user.id)
);

/* ---------- 组织公告列表 ---------- */
const items = ref<Alert[]>([]);
const page = ref(1);
const pageSize = 20;
const total = ref(0);
const loading = ref(false);
const finished = ref(false);
const refreshing = ref(false);

async function loadPage(reset = false) {
  if (!ctx.orgId) return;
  if (reset) {
    page.value = 1;
    finished.value = false;
  }
  loading.value = true;
  try {
    const data = await orgApi.listAlerts(ctx.orgId, { page: page.value, pageSize });
    total.value = data.total;
    items.value = reset ? data.list : [...items.value, ...data.list];
    if (items.value.length >= data.total || data.list.length < pageSize) finished.value = true;
    else page.value += 1;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
    finished.value = true;
  } finally {
    loading.value = false;
    refreshing.value = false;
  }
}

function onRefresh() {
  if (tab.value === "org") loadPage(true);
  else loadSystem(true);
  navigator.vibrate?.(10);
}

/* ---------- 系统公告（只读） ---------- */
const sysItems = ref<Alert[]>([]);
const sysPage = ref(1);
const sysTotal = ref(0);
const sysLoading = ref(false);
const sysFinished = ref(false);

async function loadSystem(reset = false) {
  if (reset) {
    sysPage.value = 1;
    sysFinished.value = false;
  }
  sysLoading.value = true;
  try {
    const d = await alertApi.list({ page: sysPage.value, pageSize });
    sysTotal.value = d.total;
    sysItems.value = reset ? d.list : [...sysItems.value, ...d.list];
    if (sysItems.value.length >= d.total || d.list.length < pageSize) sysFinished.value = true;
    else sysPage.value += 1;
  } catch {
    sysFinished.value = true;
  } finally {
    sysLoading.value = false;
  }
}

/* ---------- 发布 / 编辑 ---------- */
const showPublish = ref(false);
const content = ref("");
const publishing = ref(false);
const pubFiles = ref<File[]>([]);
/** 新上传附件是否公开（免登录可下载） */
const pubPublic = ref(false);

/** 打开公告附件（新窗口；图片 inline 预览，其他自动下载） */
function openAtt(id: string) {
  window.open(`/api/alert/attachment/${id}`, "_blank");
}

/** 公告详情弹层（完整内容 + 附件） */
const detail = ref<Alert | null>(null);
function openDetail(a: Alert) {
  detail.value = a;
}

async function publish() {
  if (!content.value.trim()) return showToast("请输入公告内容");
  publishing.value = true;
  try {
    const alert = await orgApi.createAlert(ctx.orgId!, content.value.trim());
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

function openEdit(a: Alert) {
  editing.value = a;
  editContent.value = a.content;
  editAtts.value = [...(a.attachments ?? [])];
  editFiles.value = [];
  editPublic.value = false;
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
    await alertApi.update(editing.value.id, { content: editContent.value.trim() });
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
  if (tab.value === "org") loadPage(true);
  else loadSystem(true);
}

function fmt(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

onMounted(() => loadPage(true));
</script>

<template>
  <div>
    <van-nav-bar title="公告" left-arrow fixed placeholder @click-left="router.back()">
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
          <div class="notice-content">{{ a.content }}</div>
          <div v-if="a.attachments?.length" class="notice-atts">
            <span v-for="att in a.attachments" :key="att.id" class="att-chip" @click.stop="openAtt(att.id)">{{ att.isPublic ? '📎' : '🔒' }} {{ att.fileName }}</span>
          </div>
          <div class="notice-foot">
            <span class="notice-time">{{ fmt(a.createdAt) }}</span>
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
          <div class="notice-content">{{ a.content }}</div>
          <div v-if="a.attachments?.length" class="notice-atts">
            <span v-for="att in a.attachments" :key="att.id" class="att-chip" @click.stop="openAtt(att.id)">{{ att.isPublic ? '📎' : '🔒' }} {{ att.fileName }}</span>
          </div>
          <div class="notice-foot"><span class="notice-time">{{ fmt(a.createdAt) }}</span></div>
        </div>
        <van-empty v-if="sysFinished && !sysItems.length" description="暂无系统公告" />
      </van-list>
    </van-pull-refresh>

    <!-- 发布公告 -->
    <van-popup v-model:show="showPublish" position="bottom" round>
      <div class="popup-title">发布公告</div>
      <van-cell-group inset>
        <van-field v-model="content" type="textarea" rows="4" autosize maxlength="500" show-word-limit placeholder="公告内容（成员端「首页/公告」可见）" />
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
        <div class="detail-meta">{{ fmt(detail.createdAt) }}</div>
        <div class="detail-content">{{ detail.content }}</div>
        <template v-if="detail.attachments?.length">
          <div class="form-sec">附件（{{ detail.attachments.length }}）</div>
          <div class="notice-atts detail-atts">
            <span v-for="att in detail.attachments" :key="att.id" class="att-chip" @click="openAtt(att.id)">{{ att.isPublic ? '📎' : '🔒' }} {{ att.fileName }}</span>
          </div>
        </template>
      </template>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="detail = null">关闭</van-button>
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
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + var(--safe-bottom)); }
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
