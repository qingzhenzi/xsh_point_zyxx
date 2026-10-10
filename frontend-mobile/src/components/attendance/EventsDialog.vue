<script setup lang="ts">
import { ref } from "vue";
import { attendanceApi, type AttendanceRecord, type AttendanceEvent } from "@/api";
import { dateLabel, hm, STATUS_TAG, STATUS_TEXT, REVIEW_TAG, REVIEW_TEXT, REVIEW_TARGET_TAG, EVENT_TEXT, makeupAt, makeupText, noteClass } from "./shared";

/** 考勤记录流水详情（打卡/审核/归档事件时间线） */
defineExpose({
  open,
});

const show = ref(false);
const record = ref<AttendanceRecord | null>(null);
const events = ref<AttendanceEvent[]>([]);
const loading = ref(false);

async function open(r: AttendanceRecord) {
  if (!r.id) return;
  record.value = r;
  show.value = true;
  loading.value = true;
  events.value = [];
  try {
    const data = await attendanceApi.events(r.orgId, r.id);
    events.value = data.events;
  } finally {
    loading.value = false;
  }
}

function eventTime(v: string): string {
  const d = new Date(v);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${hm(v)}`;
}

const canSeeMakeup = defineModel<boolean>("canSeeMakeup", { default: false });
const notes = defineModel<Record<string, { in?: string; out?: string }>>("notes", { default: () => ({}) });
function noteOf(r: AttendanceRecord): string {
  const n = r.id ? notes.value[r.id] : undefined;
  return n?.in || n?.out || "";
}
</script>

<template>
  <van-popup :show="show" position="bottom" round :style="{ height: '72vh' }" @update:show="(v: boolean) => !v && (show = false)">
    <div class="popup-title">考勤流水</div>
    <div class="popup-body" v-if="record">
      <div class="rv-target">
        <b>{{ record.orgMember?.name ?? "成员" }}</b>
        <span>{{ dateLabel(record.date) }}<template v-if="record.slotName"> · {{ record.slotName }}</template></span>
        <span>{{ hm(record.clockInAt) }} ~ {{ hm(record.clockOutAt) }}</span>
        <van-tag :type="(STATUS_TAG[record.status] as 'success')" plain>{{ STATUS_TEXT[record.status] ?? "—" }}</van-tag>
        <van-tag v-if="record.reviewStatus" :type="(REVIEW_TAG[record.reviewStatus] as 'success')" plain>{{ REVIEW_TEXT[record.reviewStatus] }}</van-tag>
        <van-tag v-if="record.reviewTarget" :type="(REVIEW_TARGET_TAG[record.reviewTarget]?.type ?? 'warning') as 'primary'" plain>
          {{ REVIEW_TARGET_TAG[record.reviewTarget]?.text ?? "整条记录" }}
        </van-tag>
        <van-tag v-if="canSeeMakeup && makeupAt(record)" type="warning" plain>补卡</van-tag>
      </div>
      <div v-if="canSeeMakeup && makeupAt(record)" class="makeup-hint">{{ makeupText(record) }}<template v-if="noteOf(record)"> · 原因：{{ noteOf(record) }}</template></div>
      <div v-else-if="noteOf(record)" class="ev-content" :class="noteClass(noteOf(record))">原因：{{ noteOf(record) }}</div>
      <div v-if="loading" class="no-records">加载中…</div>
      <div v-else-if="!events.length" class="no-records">暂无事件</div>
      <div v-else class="ev-list">
        <div v-for="ev in events" :key="ev.id" class="ev-row">
          <div class="ev-dot" :class="ev.type" />
          <div class="ev-body">
            <div class="ev-head">
              <span class="ev-type" :class="ev.type">{{ EVENT_TEXT[ev.type] ?? ev.type }}</span>
              <span v-if="ev.issuedPoint != null" class="ev-point">{{ ev.issuedPoint > 0 ? "+" : "" }}{{ ev.issuedPoint }} 分</span>
              <span class="ev-time">{{ eventTime(ev.createdAt) }}</span>
            </div>
            <div v-if="ev.content" class="ev-content">{{ ev.content }}</div>
            <div class="ev-meta">
              {{ ev.operatorName ?? "系统" }}
              <template v-if="ev.proxy"> · 代操作</template>
              <template v-if="ev.attachments.length"> · {{ ev.attachments.length }} 个附件</template>
            </div>
            <div v-if="ev.attachments.length" class="ev-files">
              <a v-for="a in ev.attachments" :key="a.id" class="ev-file" :href="attendanceApi.attachmentUrl(a.id)" target="_blank">
                <van-icon :name="a.mimeType.startsWith('image/') ? 'photo-o' : 'description-o'" />
                {{ a.fileName }}
              </a>
            </div>
          </div>
        </div>
      </div>
    </div>
  </van-popup>
</template>

<style src="./dialogs.css"></style>
