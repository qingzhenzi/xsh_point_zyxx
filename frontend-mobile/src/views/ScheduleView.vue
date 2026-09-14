<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showToast } from "vant";
import { orgApi, type Schedule } from "@/api";
import { useOrgCtx } from "@app/stores/orgctx";

const ctx = useOrgCtx();

const items = ref<Schedule[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 15;
const finished = ref(false);
const refreshing = ref(false);
const loading = ref(false);
const status = ref<"all" | "pending" | "done" | "failed">("all");
const memberName = ref("");

const STATUS: Record<string, { text: string; type: "primary" | "success" | "danger" | "warning" }> = {
  pending: { text: "待处理", type: "warning" },
  done: { text: "已完成", type: "success" },
  failed: { text: "失败", type: "danger" },
  error: { text: "异常", type: "danger" },
};

async function loadPage(reset = false) {
  if (!ctx.orgId) return;
  if (reset) {
    page.value = 1;
    finished.value = false;
  }
  loading.value = true;
  try {
    const data = await orgApi.mySchedule.list(ctx.orgId, {
      page: page.value,
      pageSize,
      status: status.value === "all" ? undefined : status.value,
    });
    memberName.value = data.memberName ?? memberName.value;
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

function switchStatus(s: typeof status.value) {
  status.value = s;
  loadPage(true);
}

function openDetail(item: Schedule) {
  router.push(`/schedule/${item.id}`);
}

const emptyText = computed(() => (ctx.org ? "当前组织暂无日程" : "请先在「我的」中选择组织"));

onMounted(() => loadPage(true));
</script>

<template>
  <div>
    <van-nav-bar title="我的日程" fixed placeholder />
    <div class="status-chips">
      <van-tag
        v-for="s in [
          ['all', '全部'],
          ['pending', '待处理'],
          ['done', '已完成'],
          ['failed', '失败'],
        ]"
        :key="s[0]"
        size="large"
        :type="status === s[0] ? 'primary' : 'default'"
        class="chip"
        @click="switchStatus(s[0] as typeof status)"
      >
        {{ s[1] }}
      </van-tag>
    </div>

    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <van-list
        v-model:loading="loading"
        :finished="finished"
        finished-text="没有更多了"
        @update:loading="(v: boolean) => v && !refreshing && loadPage()"
      >
        <div v-for="item in items" :key="item.id" class="m-card sch-card" @click="openDetail(item)">
          <div class="sch-top">
            <span class="sch-title">{{ item.title }}</span>
            <van-tag :type="STATUS[item.status]?.type ?? 'default'">{{ STATUS[item.status]?.text ?? item.status }}</van-tag>
          </div>
          <div class="sch-meta">
            <span v-if="item.timeSlot">{{ item.timeSlot.name }}</span>
            <span v-if="(item.slots?.length ?? 0) > 1" class="multi-slot">{{ item.slots!.length }} 个时段</span>
            <span v-if="item._count?.changeRequests" class="pending-count">{{ item._count.changeRequests }} 条申请待审</span>
          </div>
          <div class="sch-foot">
            <span>{{ new Date(item.createdAt).toLocaleDateString() }}</span>
            <span v-if="item.expireTime" class="expire">到期 {{ new Date(item.expireTime).toLocaleDateString() }}</span>
          </div>
        </div>
        <van-empty v-if="finished && !items.length" :description="emptyText" />
      </van-list>
    </van-pull-refresh>
  </div>
</template>

<style scoped>
.status-chips {
  display: flex;
  gap: 8px;
  padding: 10px 12px 2px;
}
.chip {
  padding: 6px 14px;
  border-radius: 14px;
  cursor: pointer;
}
.sch-card:active {
  background: #f2f3f5;
}
.sch-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
}
.sch-title {
  font-size: 16px;
  font-weight: 600;
  color: #323233;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sch-meta {
  margin-top: 8px;
  display: flex;
  gap: 10px;
  font-size: 12px;
  color: #969799;
  flex-wrap: wrap;
}
.multi-slot {
  color: #1989fa;
}
.pending-count {
  color: #ee9c01;
}
.sch-foot {
  margin-top: 8px;
  display: flex;
  justify-content: space-between;
  font-size: 12px;
  color: #c8c9cc;
}
.expire {
  color: #ee0a24;
}
</style>
