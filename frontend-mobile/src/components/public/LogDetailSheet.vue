<script setup lang="ts">
/** 单条流水详情：备注、发生日、余额快照、归档原因、事件留痕；由父页控制显示 */
import { fmtDate } from "@app/utils/datetime";
import { fmtPoint } from "@/utils/points";

export interface DetailLog {
  point: number;
  active: boolean;
  createdAt: string;
  note: string | null;
  logDate?: string | null;
  balanceBefore?: number | null;
  balanceAfter?: number | null;
  archiveReason: string | null;
  templateName: string | null;
  slotName: string | null;
  slotTime: string | null;
  events?: { type: string; content: string | null; createdAt: string }[];
}
const props = defineProps<{
  show: boolean;
  log: DetailLog | null;
  detailName: string | null;
  memberName?: string | null;
}>();
const emit = defineEmits<{ (e: "update:show", v: boolean): void }>();
</script>

<template>
  <van-popup
    :show="props.show"
    position="bottom"
    round
    closeable
    style="max-height: 80vh"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <div v-if="props.log" class="log-detail">
      <div class="ld-point" :class="{ minus: props.log.point < 0 }">
        {{ fmtPoint(props.log.point, { sign: true, minDp: 1 }) }}<span class="ld-unit">分</span>
      </div>
      <div class="ld-grid">
        <span class="k">成员</span><span>{{ props.detailName ?? props.memberName ?? "-" }}</span>
        <template v-if="props.log.logDate">
          <span class="k">发生日期</span><span>{{ fmtDate(props.log.logDate) }}</span>
        </template>
        <span class="k">入账时间</span><span>{{ new Date(props.log.createdAt).toLocaleString() }}</span>
        <span class="k">模板</span><span>{{ props.log.templateName || "未用模板" }}</span>
        <span class="k">时段</span><span>{{ props.log.slotName ? `${props.log.slotName}（${props.log.slotTime ?? ""}）` : "未标记时段" }}</span>
        <span class="k">状态</span><span>{{ props.log.active ? "计入余额" : "已归档（不计入余额）" }}</span>
        <template v-if="props.log.balanceBefore != null && props.log.balanceAfter != null">
          <span class="k">变动前余额</span><span>{{ fmtPoint(props.log.balanceBefore, { minDp: 1 }) }}</span>
          <span class="k">变动后余额</span><span>{{ fmtPoint(props.log.balanceAfter, { minDp: 1 }) }}</span>
        </template>
        <template v-if="props.log.note">
          <span class="k">原因备注</span><span class="ld-note">{{ props.log.note }}</span>
        </template>
        <template v-if="!props.log.active && props.log.archiveReason">
          <span class="k">归档原因</span><span class="ld-note">{{ props.log.archiveReason }}</span>
        </template>
      </div>
      <div v-if="props.log.events?.length" class="ld-events">
        <div class="ld-events-title">变动记录（公开留痕）</div>
        <div v-for="(ev, i) in props.log.events" :key="`${ev.createdAt}-${i}`" class="ld-event-row">
          <span class="ev-tag" :class="ev.type">{{ ev.type === "correct" ? "修正" : ev.type === "restore" ? "恢复" : "归档" }}</span>
          <span class="ld-event-content">{{ ev.content || "—" }}</span>
          <span class="ld-event-time">{{ new Date(ev.createdAt).toLocaleString() }}</span>
        </div>
      </div>
    </div>
  </van-popup>
</template>

<style scoped>
.log-detail { max-height: 80vh; overflow-y: auto; padding: 22px 18px calc(18px + env(safe-area-inset-bottom)); }
.ld-point { font-size: 32px; font-weight: 700; color: #07c160; text-align: center; margin-bottom: 16px; }
.ld-point.minus { color: #ee0a24; }
.ld-unit { font-size: 13px; margin-left: 3px; }
.ld-grid { display: grid; grid-template-columns: 76px minmax(0, 1fr); gap: 7px 10px; font-size: 12px; color: #323233; }
.ld-grid .k { color: #969799; }
.ld-note { word-break: break-word; }
.ld-events { margin-top: 16px; border-top: 1px solid #f2f3f5; padding-top: 10px; }
.ld-events-title { font-size: 12px; font-weight: 600; color: #646566; margin-bottom: 6px; }
.ld-event-row { display: flex; align-items: baseline; gap: 6px; padding: 4px 0; font-size: 11px; color: #969799; }
.ev-tag { flex: none; padding: 1px 5px; border-radius: 4px; background: #f2f3f5; color: #646566; }
.ev-tag.correct { background: #e8f3ff; color: #1989fa; }
.ev-tag.restore { background: #e8f8ef; color: #07c160; }
.ld-event-content { flex: 1; min-width: 0; color: #323233; word-break: break-word; }
.ld-event-time { flex: none; color: #c8c9cc; }
</style>
