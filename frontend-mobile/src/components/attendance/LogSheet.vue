<script setup lang="ts">
import { computed, ref } from "vue";
import { useOrgCtx } from "@app/stores/orgctx";
import { attendanceApi } from "@/api";
import { showToast } from "vant";
import { dateLabel, hm, STATUS_TAG, STATUS_TEXT, weekRange, type LogEvent } from "./shared";

/** 打卡流水弹层：代打者看自己代打历史；管理看全员流水 + 成员分析 */
const props = defineProps<{ today: string }>();
const ctx = useOrgCtx();

const canManage = computed(() => ctx.perm("org.attendance.manage"));
const canReview = computed(() => ctx.attendReview);
const canProxy = computed(() => ctx.perm("member.attendance.proxy") || ctx.perm("org.attendance.manage"));

const show = ref(false);
const logScope = ref<"mine" | "all">("mine");
const logTabAll = computed(() => canManage.value || canReview.value);
const logTabMine = computed(() => canProxy.value);
const logPreset = ref("month");
const logRange = ref<[string, string]>(["", ""]);
const logMemberId = ref("");
const logMemberName = ref("");
const logAction = ref<"" | "in" | "out">("");
const logEvents = ref<LogEvent[]>([]);
const logStats = ref<any>(null);
const logTotal = ref(0);
const logPage = ref(1);
const logLoading = ref(false);
const logFinished = computed(() => logEvents.value.length >= logTotal.value);
const LOG_PRESETS: { v: string; t: string }[] = [
  { v: "today", t: "今天" },
  { v: "week", t: "本周" },
  { v: "month", t: "本月" },
];
function logRangeOf(p: string): [string, string] {
  const today = props.today;
  if (p === "today") return [today, today];
  if (p === "week") return weekRange(today);
  const [y, m] = today.split("-");
  const last = new Date(Date.UTC(Number(y), Number(m), 0)).toISOString().slice(0, 10);
  return [`${y}-${m}-01`, last];
}
function setLogPreset(p: string) {
  logPreset.value = p;
  logRange.value = logRangeOf(p);
  void loadLog();
}
/** 请求序号守卫：快速切范围/成员/动作时旧响应后到不覆盖新数据（旧实现 logLoading 防重入会直接丢新请求，导致 tab 与数据错配） */
let logSeq = 0;
async function loadLog(append = false) {
  if (!ctx.orgId) return;
  const seq = ++logSeq;
  logLoading.value = true;
  if (!append) logPage.value = 1;
  try {
    const r = await attendanceApi.eventLog(ctx.orgId, {
      scope: logScope.value,
      start: logRange.value[0],
      end: logRange.value[1],
      orgMemberId: logMemberId.value || undefined,
      action: logAction.value || undefined,
      page: logPage.value,
      pageSize: 20,
    });
    if (seq !== logSeq) return; // 已有更新的请求，丢弃本次旧响应
    logEvents.value = append ? [...logEvents.value, ...(r.events as LogEvent[])] : (r.events as LogEvent[]);
    logStats.value = r.stats;
    logTotal.value = r.total;
  } catch (e) {
    if (seq === logSeq) showToast(e instanceof Error ? e.message : "加载打卡流水失败");
  } finally {
    if (seq === logSeq) logLoading.value = false;
  }
}
function loadMoreLog() {
  if (logLoading.value) return; // 分页加载中不叠加页码，防连点跳页
  logPage.value++;
  void loadLog(true);
}
function switchLogScope(s: "mine" | "all") {
  if (logScope.value === s) return;
  logScope.value = s;
  logMemberId.value = "";
  logMemberName.value = "";
  logAction.value = "";
  void loadLog();
}
/** 点统计卡 = 只看该成员流水（再点取消） */
function pickLogMember(id: string, name: string) {
  if (logMemberId.value === id) {
    logMemberId.value = "";
    logMemberName.value = "";
  } else {
    logMemberId.value = id;
    logMemberName.value = name;
  }
  void loadLog();
}
function open() {
  logScope.value = logTabAll.value ? "all" : "mine";
  logMemberId.value = "";
  logMemberName.value = "";
  logAction.value = "";
  logPreset.value = "month";
  logRange.value = logRangeOf("month");
  show.value = true;
  void loadLog();
}
defineExpose({ open });
</script>

<template>
  <van-popup :show="show" position="bottom" round :style="{ height: '85vh' }" @update:show="(v: boolean) => !v && (show = false)">
    <div class="popup-title">
      打卡流水
      <span v-if="logTabAll && logTabMine" class="log-tabs">
        <span :class="{ on: logScope === 'all' }" @click="switchLogScope('all')">全员流水</span>
        <span :class="{ on: logScope === 'mine' }" @click="switchLogScope('mine')">我代打的</span>
      </span>
    </div>
    <div class="popup-body log-body">
      <!-- 范围 + 动作筛选 -->
      <div class="pt-dates">
        <span v-for="p in LOG_PRESETS" :key="p.v" class="chip" :class="{ on: logPreset === p.v }" @click="setLogPreset(p.v)">{{ p.t }}</span>
        <template v-if="logScope === 'all'">
          <span v-for="a in [{ v: '', t: '全部' }, { v: 'in', t: '上班' }, { v: 'out', t: '下班' }]" :key="a.v || 'all'" class="chip" :class="{ on: logAction === a.v }" @click="() => { logAction = a.v as '' | 'in' | 'out'; void loadLog(); }">{{ a.t }}</span>
        </template>
      </div>
      <!-- 已筛选成员提示 -->
      <div v-if="logMemberId" class="pt-dates">
        <span class="chip on">{{ logMemberName }}<van-icon name="cross" size="10" class="chip-x" @click="pickLogMember(logMemberId, '')" /></span>
      </div>
      <!-- 成员分析（全员流水） -->
      <template v-if="logScope === 'all'">
        <div v-if="logStats?.members?.length" class="log-stats">
          <div v-for="s in logStats.members" :key="s.id" class="stat-card" :class="{ on: logMemberId === s.id }" @click="pickLogMember(s.id, s.name)">
            <b>{{ s.name }}</b>
            <span>出勤 {{ s.attendDays }} 天</span>
            <span v-if="s.proxied">代打 {{ s.proxied }} 次</span>
            <i>{{ s.lastAt ? hm(s.lastAt) : "—" }}</i>
          </div>
        </div>
        <div v-else-if="!logLoading" class="no-records">该范围暂无打卡数据</div>
      </template>
      <!-- 我代打的汇总 -->
      <div v-else-if="logStats && !logLoading && logStats.total" class="log-mine-sum">共代打 {{ logStats.total }} 次 · 涉及 {{ logStats.members }} 人 · 最近 {{ hm(logStats.lastAt) }}</div>
      <!-- 流水列表：切范围/成员/动作时 fade 过渡（key 变化触发），配合 seq 守卫不闪错数据 -->
      <Transition name="fade" mode="out-in">
        <div class="log-list" :key="`${logScope}-${logRange.join('~')}-${logMemberId}-${logAction}`">
          <div v-for="ev in logEvents" :key="ev.id" class="log-row">
          <i class="log-dot" :class="ev.action">{{ ev.action === "in" ? "上" : "下" }}</i>
          <div class="log-main">
            <div class="log-name">
              {{ ev.memberName }}
              <span v-if="ev.slotName" class="rec-slot">{{ ev.slotName }}</span>
              <van-tag v-if="ev.batch" type="primary" plain>批量</van-tag>
            </div>
            <div class="log-sub">
              {{ dateLabel(ev.date) }} · {{ hm(ev.at) }} 打卡
              <span v-if="ev.proxy && ev.operatorName" class="log-proxy"> · {{ ev.operatorName }}代打</span>
            </div>
            <div v-if="ev.note" class="log-note">原因：{{ ev.note }}</div>
          </div>
          <van-tag :type="(STATUS_TAG[ev.status] as 'success')" plain>{{ STATUS_TEXT[ev.status] ?? "—" }}</van-tag>
        </div>
        <van-empty v-if="!logLoading && !logEvents.length" :description="logScope === 'mine' ? '暂无代打卡记录' : '该范围暂无打卡流水'" />
        <div v-if="logEvents.length && !logFinished" class="log-more" @click="loadMoreLog">加载更多（{{ logEvents.length }}/{{ logTotal }}）</div>
        <div v-else-if="logEvents.length" class="log-more done">共 {{ logTotal }} 条</div>
        </div>
      </Transition>
    </div>
  </van-popup>
</template>

<style src="./dialogs.css"></style>
