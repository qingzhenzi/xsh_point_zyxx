<script setup lang="ts">
/** 弹窗公告队列：进入首页后逐条弹出未读弹窗公告；头部徽标明显区分「系统公告/组织公告」；点击「知道了」记录已读 */
import { computed, onMounted, ref, watch } from "vue";
import { showToast } from "vant";
import { alertApi, type Alert, type AlertAttachment } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { useOrgCtx } from "@app/stores/orgctx";

const auth = useAuthStore();
const ctx = useOrgCtx();

const queue = ref<Alert[]>([]);
const cur = computed(() => queue.value[0] ?? null);
const isSystem = computed(() => cur.value?.orgId == null);

const closing = ref(false);
const readSet = ref(new Set<string>());

async function load() {
  if (!auth.user) return;
  try {
    const d = await alertApi.popups(ctx.orgId ?? undefined);
    queue.value = d.list ?? [];
  } catch {
    /* 静默（未登录/网络异常均不打扰首页） */
  }
}

onMounted(load);
watch(
  () => ctx.orgId,
  () => load()
);

/** 确认已读并弹出下一条 */
async function ack() {
  const a = cur.value;
  if (!a || closing.value) return;
  closing.value = true;
  try {
    if (!readSet.value.has(a.id)) {
      await alertApi.markRead([a.id]);
      readSet.value.add(a.id);
    }
  } catch {
    /* 已读失败不阻塞关闭 */
  }
  queue.value.shift();
  closing.value = false;
}

/** 仅本次关闭（不记已读，下次进入仍会弹出） */
function dismiss() {
  queue.value.shift();
  showToast("本次已关闭，下次进入仍会提醒");
}

function openAtt(att: AlertAttachment) {
  window.open(`/api/alert/attachment/${att.id}`, "_blank");
}

function fmt(iso: string) {
  const d = new Date(iso);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}
</script>

<template>
  <van-popup
    :show="!!cur"
    position="center"
    round
    close-on-click-overlay
    :style="{ width: '86vw', maxHeight: '76vh', overflow: 'hidden' }"
    @update:show="(v: boolean) => !v && dismiss()"
  >
    <template v-if="cur">
      <!-- 头部：系统公告（蓝）/ 组织公告（绿）明显区分 -->
      <div class="ap-head" :class="isSystem ? 'sys' : 'org'">
        <span class="ap-badge">
          <van-icon :name="isSystem ? 'manager' : 'shop-o'" />
          {{ isSystem ? "系统公告" : "组织公告" }}
        </span>
        <span class="ap-pop-tag">弹窗</span>
        <van-icon name="cross" class="ap-close" @click="dismiss" />
      </div>

      <div class="ap-body">
        <div class="ap-content">{{ cur.content }}</div>
        <div v-if="cur.attachments?.length" class="ap-atts">
          <span v-for="att in cur.attachments" :key="att.id" class="att-chip" @click="openAtt(att)">
            {{ att.isPublic ? "📎" : "🔒" }} {{ att.fileName }}
          </span>
        </div>
        <div class="ap-time">{{ fmt(cur.createdAt) }} · 关闭后不再弹出</div>
      </div>

      <div class="ap-foot safe-bottom">
        <van-button block round type="primary" :class="isSystem ? 'sys-btn' : 'org-btn'" :loading="closing" @click="ack">
          知道了
        </van-button>
      </div>
    </template>
  </van-popup>
</template>

<style scoped>
.ap-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 14px 16px;
  color: #fff;
}
.ap-head.sys {
  background: linear-gradient(135deg, #1989fa, #3ea6ff);
}
.ap-head.org {
  background: linear-gradient(135deg, #07c160, #2ee08a);
}
.ap-badge {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 14px;
  font-weight: 600;
}
.ap-pop-tag {
  font-size: 10px;
  border: 1px solid rgba(255, 255, 255, 0.7);
  border-radius: 4px;
  padding: 1px 5px;
  opacity: 0.95;
}
.ap-close {
  margin-left: auto;
  opacity: 0.9;
}
.ap-body {
  padding: 14px 16px 4px;
  max-height: 52vh;
  overflow-y: auto;
}
.ap-content {
  font-size: 14px;
  color: #323233;
  line-height: 1.7;
  white-space: pre-wrap;
  word-break: break-word;
}
.ap-atts {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 10px;
}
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
.ap-time {
  margin-top: 12px;
  font-size: 11px;
  color: #c8c9cc;
}
.ap-foot {
  padding: 14px 16px calc(12px + var(--safe-bottom));
}
.ap-foot .sys-btn {
  background: #1989fa;
  border-color: #1989fa;
}
.ap-foot .org-btn {
  background: #07c160;
  border-color: #07c160;
}
</style>
