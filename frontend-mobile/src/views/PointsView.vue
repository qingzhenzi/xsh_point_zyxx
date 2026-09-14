<script setup lang="ts">
import { onMounted, ref } from "vue";
import { showToast } from "vant";
import { myApi, type MyPointLog, type MySummary } from "@app/api/my";
import { useOrgCtx } from "@app/stores/orgctx";

const ctx = useOrgCtx();

const summary = ref<MySummary | null>(null);
const logs = ref<MyPointLog[]>([]);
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
    const data = await myApi.pointLogs(ctx.orgId, { page: page.value, pageSize });
    total.value = data.total;
    logs.value = reset ? data.list : [...logs.value, ...data.list];
    if (logs.value.length >= data.total || data.list.length < pageSize) finished.value = true;
    else page.value += 1;
  } catch (e) {
    showToast(e instanceof Error ? e.message : "加载失败");
    finished.value = true;
  } finally {
    loading.value = false;
    refreshing.value = false;
  }
}

async function onRefresh() {
  if (ctx.orgId) {
    try {
      summary.value = await myApi.summary(ctx.orgId);
    } catch {
      /* 概要失败不阻塞流水 */
    }
  }
  loadPage(true);
  navigator.vibrate?.(10);
}

onMounted(async () => {
  if (ctx.orgId) {
    try {
      summary.value = await myApi.summary(ctx.orgId);
    } catch {
      /* 空 */
    }
  }
  loadPage(true);
});

function fmtDate(iso: string) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
</script>

<template>
  <div>
    <van-nav-bar title="我的积分" fixed placeholder />
    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <!-- 余额卡 -->
      <div class="balance-card">
        <div class="balance-label">当前余额</div>
        <div class="balance-num">{{ summary?.member.balance ?? "—" }}</div>
        <div class="balance-sub" v-if="summary">{{ summary.org.name }} · 累计 {{ summary.member.logCount }} 笔流水</div>
      </div>

      <van-list v-model:loading="loading" :finished="finished" finished-text="没有更多了" @update:loading="(v: boolean) => v && !refreshing && loadPage()">
        <div v-for="log in logs" :key="log.id" class="m-card log-row">
          <div class="log-main">
            <div class="log-title">{{ log.pointTemplate?.name ?? log.note ?? "积分变动" }}</div>
            <div class="log-note">{{ log.note ?? "" }}<template v-if="log.timeSlot"> · {{ log.timeSlot.name }}</template></div>
            <div class="log-time">{{ fmtDate(log.createdAt) }}</div>
          </div>
          <div class="log-point" :class="log.point >= 0 ? 'plus' : 'minus'">
            {{ log.point >= 0 ? "+" : "" }}{{ log.point }}
          </div>
        </div>
        <van-empty v-if="finished && !logs.length" description="暂无积分流水" />
      </van-list>
    </van-pull-refresh>
  </div>
</template>

<style scoped>
.balance-card {
  margin: 10px 12px;
  padding: 22px 18px;
  border-radius: 14px;
  background: linear-gradient(135deg, #1989fa, #3ea6ff);
  color: #fff;
  text-align: center;
}
.balance-label {
  font-size: 13px;
  opacity: 0.85;
}
.balance-num {
  font-size: 42px;
  font-weight: 700;
  margin: 4px 0;
}
.balance-sub {
  font-size: 12px;
  opacity: 0.8;
}
.log-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.log-title {
  font-size: 15px;
  color: #323233;
  font-weight: 500;
}
.log-note {
  font-size: 12px;
  color: #969799;
  margin-top: 2px;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.log-time {
  font-size: 11px;
  color: #c8c9cc;
  margin-top: 3px;
}
.log-point {
  font-size: 18px;
  font-weight: 700;
}
.log-point.plus {
  color: #07c160;
}
.log-point.minus {
  color: #ee0a24;
}
</style>
