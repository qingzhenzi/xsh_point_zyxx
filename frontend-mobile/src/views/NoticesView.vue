<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showToast } from "vant";
import { orgApi, type Alert } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { useOrgCtx } from "@app/stores/orgctx";

const router = useRouter();
const ctx = useOrgCtx();
const auth = useAuthStore();

/** 管理入口：超管/管理员 或 组织所有者 */
const canManage = computed(
  () => auth.user?.prems === "superadmin" || auth.user?.prems === "admin" || (ctx.org && auth.user && ctx.org.ownerUserId === auth.user.id)
);

/* ---------- 发布公告 ---------- */
const showPublish = ref(false);
const content = ref("");
const publishing = ref(false);
async function publish() {
  if (!content.value.trim()) return showToast("请输入公告内容");
  publishing.value = true;
  try {
    await orgApi.createAlert(ctx.orgId!, content.value.trim());
    navigator.vibrate?.(15);
    showToast({ type: "success", message: "已发布" });
    showPublish.value = false;
    content.value = "";
    loadPage(true);
  } catch (e) {
    showToast(e instanceof Error ? e.message : "发布失败");
  } finally {
    publishing.value = false;
  }
}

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
  loadPage(true);
  navigator.vibrate?.(10);
}

function fmt(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

onMounted(() => loadPage(true));
</script>

<template>
  <div>
    <van-nav-bar title="组织公告" left-arrow fixed placeholder @click-left="router.back()" />
    <van-nav-bar v-if="canManage" title="组织公告" left-arrow fixed placeholder @click-left="router.back()">
      <template #right>
        <van-icon name="plus" size="18" @click="showPublish = true" />
      </template>
    </van-nav-bar>
    <van-nav-bar v-else title="组织公告" left-arrow fixed placeholder @click-left="router.back()" />
    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <van-list v-model:loading="loading" :finished="finished" finished-text="没有更多了" @update:loading="(v: boolean) => v && !refreshing && loadPage()">
        <div v-for="a in items" :key="a.id" class="m-card notice-card">
          <div class="notice-content">{{ a.content }}</div>
          <div class="notice-time">{{ fmt(a.createdAt) }}</div>
        </div>
        <van-empty v-if="finished && !items.length" description="暂无公告" />
      </van-list>
    </van-pull-refresh>

    <!-- 发布公告 -->
    <van-popup v-model:show="showPublish" position="bottom" round>
      <div class="popup-title">发布公告</div>
      <van-cell-group inset>
        <van-field v-model="content" type="textarea" rows="4" autosize maxlength="500" show-word-limit placeholder="公告内容（成员端「首页/公告」可见）" />
      </van-cell-group>
      <div class="popup-foot safe-bottom">
        <van-button block round @click="showPublish = false">取消</van-button>
        <van-button block round type="primary" :loading="publishing" @click="publish">发布</van-button>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.notice-card {
  white-space: pre-wrap;
}
.notice-content {
  font-size: 14px;
  color: #323233;
  line-height: 1.6;
}
.notice-time {
  margin-top: 8px;
  font-size: 12px;
  color: #c8c9cc;
}
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + var(--safe-bottom)); }
</style>
