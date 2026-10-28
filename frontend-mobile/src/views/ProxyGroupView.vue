<script setup lang="ts">
/** 成员端代打卡 · 组日程页（/schedule/proxy/:batchId）
 *  按批次聚合「我代打卡」授权日程：整组成员一览（状态/时段/进度）+ 单人提交 + 批量代提交。
 *  防越权设计：
 *  1. 数据仅来自 GET /org/schedule?proxy=1（后端按 schedule_proxy_submitter 授权过滤），
 *     前端只做同 batchId 内存聚合，未授权成员的日程根本不会出现在响应里；
 *  2. 提交逐条走 POST /org/schedule/:id/request，后端每条独立校验授权/归档/状态/时段占用；
 *  3. 进度分母 = 授权条数（不泄露同批次未授权成员的存在）。 */
import { computed, onActivated, onMounted, ref } from "vue";
import { useRoute } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { useSafeBack, usePopupBack } from "@app/composables/navigation";
import { orgApi, type Schedule, type ScheduleSlotInfo } from "@/api";
import { fmtDateTime } from "@app/utils/datetime";
import { useOrgCtx } from "@app/stores/orgctx";

defineOptions({ name: "ProxyGroupView" });
const onBack = useSafeBack("/schedule");

const route = useRoute();
const ctx = useOrgCtx();
// 响应式批次 id：TabLayout keep-alive 复用实例时，从组页 A 返回再进组页 B 需要重新按新批次加载
const batchId = computed(() => route.params.batchId as string);
let loadedBatch = "";

const loading = ref(true);
const error = ref("");
const rows = ref<Schedule[]>([]);

const STATUS: Record<string, { text: string; type: "primary" | "success" | "danger" | "warning" }> = {
  pending: { text: "待打卡", type: "warning" },
  done: { text: "已完成", type: "success" },
  failed: { text: "失败", type: "danger" },
  error: { text: "异常", type: "danger" },
};

const isExpired = (r: Schedule) => !!r.expireTime && new Date(r.expireTime) < new Date();
/** 行是否可代提交（与后端拦截规则对齐的前端预判；多时段待审时仍可能有余下时段，交后端逐时段判定） */
/** 已过期但未处理的日程允许代提交（代打卡的核心场景即过期补交，后端同样放行） */
const rowSubmittable = (r: Schedule) => {
  if (r.status !== "pending") return false;
  if (r.openAwaiting) return (r.slots?.length ?? 0) > 1;
  return true;
};

/** 组信息：同批次 title/时段集合一致，取首条为样本 */
const head = computed(() => rows.value[0]);
const multiSlot = computed(() => (head.value?.slots?.length ?? 0) > 1);
const stat = computed(() => {
  const pending = rows.value.filter((r) => r.status === "pending");
  const expired = pending.filter(isExpired).length;
  const done = rows.value.filter((r) => r.status === "done").length;
  const failed = rows.value.filter((r) => r.status === "failed").length;
  const auditing = pending.filter((r) => (r._count?.changeRequests ?? 0) > 0 && (r.slots?.length ?? 0) <= 1).length;
  // 已过期未处理日程现在可代提交，计入待办；已过期数仅作角标提示
  return { n: rows.value.length, done, failed, auditing, expired, todo: pending.length - auditing };
});
const slotNames = computed(() => {
  const seen = new Map<string, string>();
  for (const s of head.value?.slots ?? []) if (s.timeSlot) seen.set(s.timeSlot.id, s.timeSlot.name);
  return [...seen.entries()].map(([id, name]) => ({ id, name }));
});

/** ---------- 数据：仅 proxy=1 授权列表，前端按 batchId 过滤 ---------- */
async function load() {
  const orgId = ctx.orgId;
  if (!orgId) return;
  loading.value = true;
  error.value = "";
  try {
    // 后端单页上限 100，循环翻页取全（授权日程通常少量）
    const first = await orgApi.mySchedule.list(orgId, { page: 1, pageSize: 100, proxy: "1" });
    const all: Schedule[] = [...first.list];
    let total = first.total;
    for (let p = 2; all.length < total && p <= 10; p++) {
      const d = await orgApi.mySchedule.list(orgId, { page: p, pageSize: 100, proxy: "1" });
      all.push(...d.list);
      total = d.total;
    }
    rows.value = all.filter((s) => s.batchId === batchId.value);
    if (!rows.value.length) error.value = "该日程不存在，或你已没有它的代打卡授权";
    else loadedBatch = batchId.value;
  } catch (e) {
    error.value = e instanceof Error ? e.message : "加载失败";
  } finally {
    loading.value = false;
  }
}
onMounted(load);
// keep-alive 复用：切回/再进不同批次时重拉（同批次且已有数据则不重复请求）
onActivated(() => {
  if (loadedBatch !== batchId.value || !rows.value.length) load();
});

/** ---------- 勾选（批量） ---------- */
const checked = ref<string[]>([]);
const toggle = (r: Schedule) => {
  if (!rowSubmittable(r)) return;
  const i = checked.value.indexOf(r.id);
  if (i >= 0) checked.value.splice(i, 1);
  else checked.value.push(r.id);
};
const checkedRows = computed(() => rows.value.filter((r) => checked.value.includes(r.id)));

/** ---------- 单人提交 ---------- */
const showSubmit = ref(false);
usePopupBack(showSubmit);
const submitting = ref(false);
const singleTarget = ref<Schedule | null>(null);
const form = ref({ targetType: "done" as "done" | "failed", scheduleSlotId: "", content: "" });
function openSingle(r: Schedule) {
  singleTarget.value = r;
  form.value = { targetType: "done", scheduleSlotId: "", content: "" };
  showSubmit.value = true;
}
async function submitOne() {
  const r = singleTarget.value;
  if (!r) return;
  if (multiSlot.value && !form.value.scheduleSlotId) return showToast("该日程包含多个时段，请选择本次申请对应的时段");
  submitting.value = true;
  try {
    await orgApi.mySchedule.submit(r.id, {
      targetType: form.value.targetType,
      ...(form.value.scheduleSlotId && { scheduleSlotId: form.value.scheduleSlotId }),
      ...(form.value.content.trim() && { content: form.value.content.trim() }),
    });
    navigator.vibrate?.(20);
    showSubmit.value = false;
    showToast({ type: "success", message: `已代 ${r.orgMember?.name ?? "成员"} 提交申请，等待审核` });
    await load();
  } catch (e) {
    showToast(e instanceof Error ? e.message : "提交失败");
  } finally {
    submitting.value = false;
  }
}

/** ---------- 批量代提交 ---------- */
const showBatch = ref(false);
usePopupBack(showBatch);
const batchForm = ref({ targetType: "done" as "done" | "failed", slotKey: "all", content: "" });
const batchSubmitting = ref(false);
function openBatch() {
  if (!checkedRows.value.length) return;
  batchForm.value = { targetType: "done", slotKey: "all", content: "" };
  showBatch.value = true;
}
async function submitBatch() {
  const targets = checkedRows.value;
  if (!targets.length) return;
  const chosenSlot = batchForm.value.slotKey === "all" ? null : batchForm.value.slotKey;
  // 展开提交计划：每人 × 指定时段（或全部时段）；「全部时段」= 逐时段尝试，已占用/已处理的由后端拦截计入跳过
  const plan: { row: Schedule; slotId?: string; slotName?: string }[] = [];
  for (const row of targets) {
    if (chosenSlot) {
      const s = (row.slots ?? []).find((x) => x.timeSlot?.id === chosenSlot);
      plan.push({ row, slotId: s?.id, slotName: s?.timeSlot?.name });
    } else if (multiSlot.value) {
      for (const s of row.slots ?? []) plan.push({ row, slotId: s.id, slotName: s.timeSlot?.name });
    } else plan.push({ row });
  }
  const act = batchForm.value.targetType === "done" ? "完成" : "失败";
  try {
    await showConfirmDialog({
      title: "批量代提交",
      message: `将为 ${targets.length} 名成员提交「${act}」申请${multiSlot.value && !chosenSlot ? "（全部时段）" : ""}，确认提交？`,
    });
  } catch {
    return;
  }
  batchSubmitting.value = true;
  let ok = 0, skip = 0, fail = 0;
  try {
    for (const p of plan) {
      try {
        await orgApi.mySchedule.submit(p.row.id, {
          targetType: batchForm.value.targetType,
          ...(p.slotId && { scheduleSlotId: p.slotId }),
          ...(batchForm.value.content.trim() && { content: batchForm.value.content.trim() }),
        });
        ok++;
      } catch (e) {
        const msg = e instanceof Error ? e.message : "";
        // 该时段已有待审申请 / 日程已处理：预期内的重复，计为跳过
        if (msg.includes("已存在") || msg.includes("待审核") || msg.includes("无需提交") || msg.includes("已处理")) skip++;
        else fail++;
      }
    }
    checked.value = [];
    showBatch.value = false;
    const parts = [`成功 ${ok}`, `跳过 ${skip}`];
    if (fail) parts.push(`失败 ${fail}`);
    showToast({ type: fail ? "warning" : "success", message: `代提交完成：${parts.join(" · ")}` });
    navigator.vibrate?.(20);
    await load();
  } finally {
    batchSubmitting.value = false;
  }
}
</script>

<template>
  <div class="schedule-page">
    <van-nav-bar :title="head?.title ?? '代打卡'" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack" />

    <div v-if="loading && !rows.length" class="sk-skeleton" aria-hidden="true">
      <div v-for="n in 3" :key="n" class="sk-card">
        <div class="sk-block" style="height: 15px; width: 55%; margin-bottom: 10px" />
        <div class="sk-block" style="height: 12px; width: 80%" />
      </div>
    </div>

    <van-empty v-else-if="error" :description="error" />

    <template v-else-if="head">
      <!-- 组头：进度总览（分母 = 授权条数） -->
      <div class="m-card">
        <div class="g-head">
          <span class="sch-title">{{ head.title }}</span>
          <van-tag plain type="primary">代打卡</van-tag>
        </div>
        <div class="g-meta">
          <span>{{ stat.n }} 名成员</span>
          <span v-if="head.timeSlot">{{ head.timeSlot.name }}</span>
          <span v-if="multiSlot">{{ head.slots!.length }} 个时段</span>
          <span v-if="head.expireTime" class="expire">到期 {{ fmtDateTime(head.expireTime) }}</span>
        </div>
        <div class="g-stat">
          <span class="st st-done">已完成 {{ stat.done }}</span>
          <span class="st st-warn">待打卡 {{ stat.todo }}</span>
          <span v-if="stat.auditing" class="st st-audit">审核中 {{ stat.auditing }}</span>
          <span v-if="stat.failed" class="st st-fail">失败 {{ stat.failed }}</span>
          <span v-if="stat.expired" class="st st-expired">已过期 {{ stat.expired }}</span>
        </div>
        <div v-if="multiSlot" class="g-slots">
          <van-tag v-for="s in slotNames" :key="s.id" plain size="large">{{ s.name }}</van-tag>
        </div>
      </div>

      <!-- 成员列表 -->
      <div class="m-card">
        <div class="card-title">成员（{{ stat.n }}）</div>
        <div
          v-for="r in rows"
          :key="r.id"
          class="row"
          :class="{ off: !rowSubmittable(r), pick: rowSubmittable(r) }"
          @click="rowSubmittable(r) && toggle(r)"
        >
          <input
            type="checkbox"
            class="row-check"
            :checked="checked.includes(r.id)"
            :disabled="!rowSubmittable(r)"
            @click.stop
          />
          <div class="row-main">
            <div class="row-name">
              {{ r.orgMember?.name ?? "未绑定成员" }}
              <van-tag v-if="r.openRejected && r.status === 'pending'" plain type="danger">已驳回可重提</van-tag>
              <van-tag v-else-if="r.status === 'pending' && r.openAwaiting" plain type="warning">
                {{ multiSlot ? `审核中 ${r._count?.changeRequests ?? 0} 条` : "审核中" }}
              </van-tag>
              <van-tag :type="isExpired(r) && r.status === 'pending' ? 'default' : STATUS[r.status]?.type ?? 'default'">
                {{ isExpired(r) && r.status === "pending" ? "已过期" : STATUS[r.status]?.text ?? r.status }}
              </van-tag>
            </div>
            <div v-if="multiSlot" class="row-sub">
              {{ (r.slots ?? []).map((s) => s.timeSlot?.name ?? "").filter(Boolean).join("、") }}
            </div>
          </div>
          <van-button
            v-if="rowSubmittable(r)"
            size="small"
            type="primary"
            plain
            class="row-btn"
            @click.stop="openSingle(r)"
          >
            提交
          </van-button>
        </div>
      </div>

      <div class="m-card tip-card">
        如需上传附件或自定义分值，请从「我代打卡」列表进入单条日程详情页代提交。
      </div>
    </template>

    <!-- 底部批量栏 -->
    <div v-if="!error && head" class="batch-bar">
      <span class="batch-info">已选 {{ checkedRows.length }} 人</span>
      <van-button type="primary" size="small" round :disabled="!checkedRows.length" :loading="batchSubmitting" @click="openBatch">
        批量代提交
      </van-button>
    </div>

    <!-- 单人提交弹层 -->
    <van-popup v-model:show="showSubmit" position="bottom" round :style="{ maxHeight: '85%' }">
      <div class="submit-popup">
        <div class="popup-title">代提交 · {{ singleTarget?.orgMember?.name ?? "成员" }}</div>
        <div v-if="multiSlot" class="popup-sec">
          <div class="sec-label">时段</div>
          <div class="chips">
            <van-tag
              v-for="s in singleTarget?.slots ?? []"
              :key="s.id"
              size="large"
              :type="form.scheduleSlotId === s.id ? 'primary' : 'default'"
              class="chip-slot"
              @click="form.scheduleSlotId = form.scheduleSlotId === s.id ? '' : s.id"
            >
              {{ s.timeSlot?.name ?? "时段" }}
            </van-tag>
          </div>
        </div>
        <div class="popup-sec">
          <div class="sec-label">主张</div>
          <van-radio-group v-model="form.targetType" direction="horizontal">
            <van-radio name="done">完成（申领奖励）</van-radio>
            <van-radio name="failed">失败（触发负奖励）</van-radio>
          </van-radio-group>
        </div>
        <div class="popup-sec">
          <div class="sec-label">备注（可选）</div>
          <van-field v-model="form.content" type="textarea" rows="2" maxlength="200" placeholder="补充说明" />
        </div>
        <van-button type="primary" block round :loading="submitting" @click="submitOne">确认提交</van-button>
      </div>
    </van-popup>

    <!-- 批量代提交弹层 -->
    <van-popup v-model:show="showBatch" position="bottom" round :style="{ maxHeight: '85%' }">
      <div class="submit-popup">
        <div class="popup-title">批量代提交 · {{ checkedRows.length }} 名成员</div>
        <div class="popup-sec">
          <div class="sec-label">主张</div>
          <van-radio-group v-model="batchForm.targetType" direction="horizontal">
            <van-radio name="done">完成（申领奖励）</van-radio>
            <van-radio name="failed">失败（触发负奖励）</van-radio>
          </van-radio-group>
        </div>
        <div v-if="multiSlot" class="popup-sec">
          <div class="sec-label">时段</div>
          <div class="chips">
            <van-tag
              size="large"
              :type="batchForm.slotKey === 'all' ? 'primary' : 'default'"
              class="chip-slot"
              @click="batchForm.slotKey = 'all'"
            >
              全部可提交时段
            </van-tag>
            <van-tag
              v-for="s in slotNames"
              :key="s.id"
              size="large"
              :type="batchForm.slotKey === s.id ? 'primary' : 'default'"
              class="chip-slot"
              @click="batchForm.slotKey = s.id"
            >
              {{ s.name }}
            </van-tag>
          </div>
          <div class="sec-note">「全部时段」会逐时段尝试，成员已有待审申请的时段自动跳过。</div>
        </div>
        <div class="popup-sec">
          <div class="sec-label">备注（可选）</div>
          <van-field v-model="batchForm.content" type="textarea" rows="2" maxlength="200" placeholder="补充说明" />
        </div>
        <van-button type="primary" block round :loading="batchSubmitting" @click="submitBatch">确认批量提交</van-button>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.schedule-page { padding-bottom: calc(90px + var(--safe-bottom)); }
.g-head { display: flex; align-items: center; gap: 8px; }
.sch-title { font-size: 15px; font-weight: 600; color: var(--text, #323233); }
.g-meta { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 8px; font-size: 12px; color: var(--text-secondary, #969799); }
.expire { color: #ee0a24; }
.g-stat { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; font-size: 12px; }
.st { padding: 2px 8px; border-radius: 4px; }
.st-done { background: #e8f7ee; color: #07c160; }
.st-warn { background: #fff7e8; color: #ff976a; }
.st-audit { background: #e8f3ff; color: #1989fa; }
.st-fail { background: #ffecec; color: #ee0a24; }
.st-expired { background: #f2f3f5; color: #969799; }
.g-slots { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 10px; }
.card-title { font-size: 13px; font-weight: 600; margin-bottom: 6px; color: var(--text, #323233); }
.row { display: flex; align-items: center; gap: 10px; padding: 10px 0; border-bottom: 1px solid var(--border, #f0f0f0); }
.row:last-child { border-bottom: none; }
.row.off { opacity: 0.55; }
.row.pick { cursor: pointer; }
.row-check { width: 18px; height: 18px; accent-color: #1989fa; flex: none; }
.row-main { flex: 1; min-width: 0; }
.row-name { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; font-size: 14px; color: var(--text, #323233); }
.row-sub { font-size: 11px; color: var(--text-secondary, #969799); margin-top: 2px; }
.row-btn { flex: none; }
.tip-card { font-size: 12px; color: var(--text-secondary, #969799); }
.batch-bar {
  position: fixed; left: 0; right: 0; bottom: 0; z-index: 10;
  display: flex; align-items: center; justify-content: space-between;
  padding: 10px 16px calc(10px + max(var(--app-kb), var(--safe-bottom)));
  background: var(--bg, #fff); border-top: 1px solid var(--border, #f0f0f0);
}
.batch-info { font-size: 13px; color: var(--text, #323233); }
.submit-popup { padding: 16px; max-height: 85vh; overflow-y: auto; }
.popup-title { font-size: 15px; font-weight: 600; text-align: center; margin-bottom: 12px; }
.popup-sec { margin-bottom: 12px; }
.sec-label { font-size: 12px; color: var(--text-secondary, #969799); margin-bottom: 6px; }
.sec-note { font-size: 11px; color: var(--text-secondary, #969799); margin-top: 4px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; }
.chip-slot { padding: 6px 12px; cursor: pointer; }
</style>
