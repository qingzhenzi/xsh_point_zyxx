<script setup lang="ts">
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showConfirmDialog, showToast } from "vant";
import { orgApi, type PointTemplate, type TimeSlot } from "@/api";
import { useOrgCtx } from "@app/stores/orgctx";
import FilesUpload from "@app/components/FilesUpload.vue";
import PointField from "@app/components/PointField.vue";
import HighlightText from "@app/components/HighlightText.vue";
import { useSafeBack } from "@app/composables/navigation";
import { useLatest, withRefresh } from "@app/composables/latest";
import { loadAwardLast, saveAwardLast } from "@app/utils/awardCache";
import { invalidatePointCaches } from "@app/utils/dataCache";

const onBack = useSafeBack();

const router = useRouter();
const ctx = useOrgCtx();
/** 竞态守卫：搜索/快速刷新时旧响应丢弃 */
const L = useLatest();

/* ---------- 第一步：选成员（多选） ---------- */
interface MemberItem {
  id: string;
  name: string;
  description: string | null;
}
const members = ref<MemberItem[]>([]);
const pickedIds = ref<string[]>([]);
const memberLoading = ref(false);
const memberFinished = ref(false);
const memberPage = ref(1);
const q = ref("");
const refreshing = ref(false);

async function onRefreshMembers() {
  navigator.vibrate?.(10);
  await withRefresh(refreshing, () => loadMembers(true));
}

async function loadMembers(reset = false) {
  if (!ctx.orgId) return;
  const s = L.begin();
  if (reset) {
    memberPage.value = 1;
    memberFinished.value = false;
  }
  memberLoading.value = true;
  try {
    const data = await orgApi.pointMembers(ctx.orgId, {
      page: memberPage.value,
      pageSize: 30,
      q: q.value || undefined,
    });
    if (!L.is(s)) return; // 搜索/快速刷新时旧响应丢弃
    const list: MemberItem[] = data.list.map((m) => ({
      id: m.id,
      name: m.name,
      description: m.description ?? null,
    }));
    members.value = reset ? list : [...members.value, ...list];
    if (members.value.length >= data.total || list.length < 30) memberFinished.value = true;
    else memberPage.value += 1;
  } catch (e) {
    if (L.is(s)) {
      showToast(e instanceof Error ? e.message : "加载成员失败");
      memberFinished.value = true;
    }
  } finally {
    if (L.is(s)) memberLoading.value = false;
  }
}

let searchTimer: ReturnType<typeof setTimeout> | undefined;
function onSearch() {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadMembers(true), 350);
}

function toggleMember(id: string) {
  const i = pickedIds.value.indexOf(id);
  if (i >= 0) pickedIds.value.splice(i, 1);
  else pickedIds.value.push(id);
  navigator.vibrate?.(8);
}
const pickedNames = computed(() => pickedIds.value.map((id) => members.value.find((m) => m.id === id)?.name ?? "?"));

/* ---------- 第二步：选模板 ---------- */
const templates = ref<PointTemplate[]>([]);
const tplLoading = ref(false);
const tplId = ref<string | null>(null); // null = 自定义分值
const customPoint = ref<number | undefined>(undefined);

const activeTpl = computed(() => templates.value.find((t) => t.id === tplId.value) ?? null);
const isRangeTpl = computed(() => !!activeTpl.value && (activeTpl.value.minPoint != null || activeTpl.value.maxPoint != null));

const pointValue = computed<number | null>(() => {
  if (tplId.value == null) return customPoint.value ?? null;
  const t = activeTpl.value;
  if (!t) return null;
  // 范围分模板：以输入框为准（留空 = 模板默认分）；固定分模板：模板分。
  // 修复：此前选中模板时固定返回模板默认分，输入框填写的分值被无视（UI 让填 2 实发 1）。
  return isRangeTpl.value ? customPoint.value ?? t.point : t.point;
});

function pickTpl(id: string | null) {
  tplId.value = id;
  if (id) customPoint.value = undefined;
}

const STEP = [
  { title: "选择成员", desc: "支持多选" },
  { title: "选择模板", desc: "或自定义分值" },
  { title: "确认发放", desc: "" },
];
const step = ref(0);

async function loadTemplates() {
  if (!ctx.orgId) return;
  tplLoading.value = true;
  try {
    const [t, s] = await Promise.all([
      orgApi.listTemplates(ctx.orgId, { page: 1, pageSize: 100, active: true }),
      orgApi.listTimeSlots(ctx.orgId, { page: 1, pageSize: 100, active: true }).catch(() => ({ list: [] as TimeSlot[] })),
    ]);
    templates.value = t.list;
    slots.value = s.list;
    // 缓存里的时段可能已被归档/删除：不在列表则回退为不指定
    if (slotId.value && !s.list.some((x) => x.id === slotId.value)) slotId.value = "";
  } catch {
    templates.value = [];
  } finally {
    tplLoading.value = false;
  }
}

const slots = ref<TimeSlot[]>([]);
const slotId = ref("");

onMounted(() => {
  // 上次发分使用的时段/发生日期缓存（按组织隔离，7 天有效）
  const last = loadAwardLast(ctx.orgId);
  slotId.value = last.slotId ?? "";
  logDate.value = last.logDate ?? "";
  loadMembers(true);
  loadTemplates();
});

/* ---------- 提交 ---------- */
const submitting = ref(false);
const note = ref("");
const files = ref<File[]>([]);
const logDate = ref("");

/** 发生日期：项目统一 van-calendar（替代原生 type=date） */
const showLogDateCal = ref(false);
const logDateCalMin = new Date(new Date().getFullYear() - 5, 0, 1);
const logDateCalMax = new Date(new Date().getFullYear() + 1, 11, 31);
function onLogDateConfirm(d: Date | Date[]) {
  const x = d as Date;
  logDate.value = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  showLogDateCal.value = false;
}


async function doSubmit() {
  if (pointValue.value == null) return;
  submitting.value = true;
  const results = await Promise.allSettled(
    pickedIds.value.map((mid) =>
      orgApi.execPoint(
        {
          orgId: ctx.orgId!,
          orgMemberId: mid,
          point: pointValue.value!,
          ...(tplId.value && { pointTemplateId: tplId.value }),
          ...(slotId.value && { timeSlotId: slotId.value }),
          ...(note.value.trim() && { note: note.value.trim() }),
          ...(logDate.value.trim() && { logDate: logDate.value.trim() }),
          action: "add",
        },
        files.value.length ? files.value : undefined
      )
    )
  );
  submitting.value = false;
  const okCount = results.filter((r) => r.status === "fulfilled").length;
  const fail = results.find((r) => r.status === "rejected");
  if (okCount === pickedIds.value.length) {
    navigator.vibrate?.(30);
    showToast({
      type: "success",
      message: `已为 ${okCount} 名成员${(pointValue.value ?? 0) >= 0 ? "发放" : "扣除"} ${Math.abs(pointValue.value ?? 0)} 分${logDate.value ? `（流水归入 ${logDate.value}）` : ""}`,
    });
    // 记住本次使用的时段/发生日期，方便连续发分时复用（用户可手动清空）
    saveAwardLast(ctx.orgId, { slotId: slotId.value, logDate: logDate.value });
    // 发分成功后失效流水/余额列表缓存，避免进流水页先看到旧缓存
    invalidatePointCaches(ctx.orgId);
    // 重置流程（保留时段/发生日期缓存）
    step.value = 0;
    pickedIds.value = [];
    note.value = "";
    files.value = [];
    customPoint.value = undefined;
    tplId.value = null;
  } else {
    const msg = fail && fail.status === "rejected" ? ((fail.reason as Error)?.message ?? "未知错误") : "未知错误";
    showToast(`成功 ${okCount}/${pickedIds.value.length}，失败：${msg}`);
  }
}

async function submit() {
  if (!pickedIds.value.length) return showToast("请先选择成员");
  // 0 分合法（仅记录操作，不改变余额），只拦未选模板且未填分值
  if (pointValue.value == null) return showToast("请选择模板或填写分值");
  // 范围分模板：输入框分值需在模板范围内（留空 = 模板默认分）
  if (tplId.value && isRangeTpl.value && customPoint.value != null) {
    const t = activeTpl.value!;
    const lo = Math.min(t.minPoint ?? t.point, t.maxPoint ?? t.point);
    const hi = Math.max(t.minPoint ?? t.point, t.maxPoint ?? t.point);
    if (customPoint.value < lo || customPoint.value > hi) return showToast(`分值需在 ${lo} ~ ${hi} 之间`);
  }
  try {
    await showConfirmDialog({
      title: (pointValue.value ?? 0) >= 0 ? "确认发分" : "确认扣分",
      message: `将为 ${pickedNames.value.join("、")} ${(pointValue.value ?? 0) >= 0 ? "发放" : "扣除"} ${Math.abs(pointValue.value ?? 0)} 分${(pointValue.value ?? 0) === 0 ? "（0 分，仅记录操作）" : ""}${note.value.trim() ? `\n备注：${note.value.trim()}` : ""}`,
    });
    doSubmit();
  } catch {
    /* 取消 */
  }
}
</script>

<template>
  <div>
    <van-nav-bar title="快速发分" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack" />

    <van-steps :active="step" active-color="#1989fa">
      <van-step v-for="s in STEP" :key="s.title">{{ s.title }}<br /><span class="step-desc">{{ s.desc }}</span></van-step>
    </van-steps>

    <!-- 第一步：成员 -->
    <div v-if="step === 0" class="page">
      <van-search v-model="q" placeholder="搜索成员姓名" @update:model-value="onSearch" />
      <van-pull-refresh v-model="refreshing" @refresh="onRefreshMembers">
        <van-list v-model:loading="memberLoading" :finished="memberFinished" finished-text="没有更多了" @update:loading="(v: boolean) => v && loadMembers()">
          <div
            v-for="m in members"
            :key="m.id"
            class="m-card member-row"
            :class="{ picked: pickedIds.includes(m.id) }"
            @click="toggleMember(m.id)"
          >
            <div class="member-check">
              <van-icon :name="pickedIds.includes(m.id) ? 'checked' : 'circle'" :color="pickedIds.includes(m.id) ? '#1989fa' : '#c8c9cc'" size="22" />
            </div>
            <div class="member-info">
              <div class="member-name"><HighlightText :text="m.name" :query="q" /></div>
              <div v-if="m.description" class="member-desc"><HighlightText :text="m.description" :query="q" /></div>
            </div>
          </div>
          <van-empty v-if="memberFinished && !members.length" description="没有找到成员" />
        </van-list>
      </van-pull-refresh>
      <div class="step-bar safe-bottom">
        <span class="picked-count">已选 {{ pickedIds.length }} 人{{ pickedNames.length ? `：${pickedNames.join("、")}` : "" }}</span>
        <van-button type="primary" round :disabled="!pickedIds.length" @click="step = 1">下一步</van-button>
      </div>
    </div>

    <!-- 第二步：模板 -->
    <div v-if="step === 1" class="page">
      <div class="picked-bar">发给：{{ pickedNames.join("、") }}</div>

      <div class="m-card tpl-card" :class="{ picked: tplId === null }" @click="pickTpl(null)">
        <van-icon name="edit" size="20" color="#ee9c01" />
        <div class="tpl-info">
          <div class="tpl-name">自定义分值</div>
          <div class="tpl-desc">不挂模板，直接发放</div>
        </div>
        <PointField v-if="tplId === null" v-model="customPoint" optional label="分值" placeholder="正数发放 / 负数扣除" class="tpl-point-input" />
      </div>

      <div
        v-for="t in templates"
        :key="t.id"
        class="m-card tpl-card"
        :class="{ picked: tplId === t.id }"
        @click="pickTpl(t.id)"
      >
        <van-icon name="gold-coin-o" size="20" :color="t.point >= 0 ? '#07c160' : '#ee0a24'" />
        <div class="tpl-info">
          <div class="tpl-name">{{ t.name }}</div>
          <div class="tpl-desc">
            {{ t.minPoint != null || t.maxPoint != null ? `范围 ${t.minPoint ?? "-∞"} ~ ${t.maxPoint ?? "+∞"}` : `固定 ${t.point} 分` }}
            <template v-if="t.description"> · {{ t.description }}</template>
          </div>
        </div>
        <PointField
          v-if="tplId === t.id && isRangeTpl"
          v-model="customPoint"
          optional
          label="分值"
          :placeholder="`默认 ${t.point}`"
          class="tpl-point-input"
        />
        <span v-else class="tpl-point" :class="{ minus: t.point < 0 }">{{ t.point > 0 ? `+${t.point}` : t.point }}</span>
      </div>

      <van-field v-model="note" label="备注" placeholder="备注（选填，将记入流水）" class="note-field" />
      <div class="logdate-hint">发生日期决定流水归入哪一天（不填按入账时间）</div>
      <van-field :model-value="logDate" readonly is-link placeholder="发生日期（选填，不填则按入账时间记录）" class="note-field" @click="showLogDateCal = true">
        <template #button>
          <van-icon v-if="logDate" name="clear" class="date-clear" @click.stop="logDate = ''" />
        </template>
      </van-field>

      <div class="form-sec">时段（选填）</div>
      <div class="chips">
        <span class="chip" :class="{ on: !slotId }" @click="slotId = ''">不指定</span>
        <span v-for="s in slots" :key="s.id" class="chip" :class="{ on: slotId === s.id }" @click="slotId = s.id">{{ s.name }}</span>
        <span v-if="!slots.length" class="chip-empty">暂无可用时段</span>
      </div>

      <div class="form-sec">附件（选填）</div>
      <FilesUpload v-model="files" />

      <div class="step-bar safe-bottom">
        <van-button round @click="step = 0">上一步</van-button>
        <van-button type="primary" round @click="step = 2">下一步</van-button>
      </div>
    </div>

    <!-- 第三步：确认 -->
    <div v-if="step === 2" class="page">
      <div class="m-card confirm-card">
        <div class="confirm-row"><span class="confirm-label">成员</span><span>{{ pickedNames.join("、") }}（{{ pickedIds.length }} 人）</span></div>
        <div class="confirm-row">
          <span class="confirm-label">模板</span>
          <span>{{ activeTpl ? activeTpl.name : "自定义分值" }}</span>
        </div>
        <div class="confirm-row">
          <span class="confirm-label">分值</span>
          <span class="confirm-point" :class="{ minus: (pointValue ?? 0) < 0 }">{{ (pointValue ?? 0) > 0 ? "+" : "" }}{{ pointValue }}</span>
        </div>
        <div v-if="note.trim()" class="confirm-row"><span class="confirm-label">备注</span><span>{{ note }}</span></div>
        <div v-if="logDate.trim()" class="confirm-row"><span class="confirm-label">发生日期</span><span>{{ logDate }}</span></div>
      </div>
      <div class="step-bar safe-bottom">
        <van-button round @click="step = 1">上一步</van-button>
        <van-button type="primary" round :loading="submitting" @click="submit">确认{{ (pointValue ?? 0) >= 0 ? "发放" : "扣除" }}</van-button>
      </div>
    </div>

    <!-- 发生日期选择（项目统一 van-calendar） -->
    <van-calendar
      :show="showLogDateCal"
      type="single"
      :min-date="logDateCalMin"
      :max-date="logDateCalMax"
      :allow-same-day="true"
      title="选择发生日期"
      color="#1989fa"
      @confirm="onLogDateConfirm"
      @update:show="(v: boolean) => (showLogDateCal = v)"
    />
  </div>
</template>

<style scoped>
.logdate-hint { font-size: 12px; color: #969799; padding: 8px 16px 0; }
.date-clear { color: #c8c9cc; font-size: 16px; }
.step-desc { font-size: 11px; font-weight: 400; }
.member-row { display: flex; align-items: center; gap: 12px; cursor: pointer; }
.member-row.picked { border: 1px solid #1989fa; background: #f0f8ff; }
.member-name { font-size: 15px; color: #323233; font-weight: 500; }
.member-desc { font-size: 12px; color: #969799; margin-top: 2px; }
.picked-count { font-size: 12px; color: #646566; flex: 1; margin-right: 8px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.step-bar { position: fixed; left: 12px; right: 12px; bottom: calc(12px + max(var(--app-kb), var(--safe-bottom))); display: flex; align-items: center; justify-content: flex-end; gap: 10px; z-index: 5; background: rgba(255,255,255,0.9); backdrop-filter: blur(6px); border-radius: 24px; padding: 8px 14px; box-shadow: 0 2px 12px rgba(0,0,0,0.08); }
.picked-bar { font-size: 12px; color: #1989fa; background: #f0f8ff; border-radius: 8px; padding: 8px 12px; margin-bottom: 10px; }
.tpl-card { display: flex; align-items: center; gap: 12px; cursor: pointer; }
.tpl-card.picked { border: 1px solid #1989fa; background: #f0f8ff; }
.tpl-info { flex: 1; min-width: 0; }
.tpl-name { font-size: 15px; color: #323233; font-weight: 500; }
.tpl-desc { font-size: 12px; color: #969799; margin-top: 2px; }
.tpl-point { font-size: 18px; font-weight: 700; color: #07c160; }
.tpl-point.minus { color: #ee0a24; }
.tpl-point-input { flex: none; width: 150px; padding: 4px 0; }
.note-field { margin-top: 12px; border-radius: 10px; background: #fff; }
.form-sec { font-size: 13px; font-weight: 600; color: #646566; padding: 14px 0 8px; }
.chips { display: flex; flex-wrap: wrap; gap: 8px; padding-bottom: 6px; }
.chip { padding: 7px 13px; border-radius: 16px; background: #fff; border: 1px solid #ebedf0; font-size: 13px; color: #323233; }
.chip.on { border-color: #1989fa; color: #1989fa; background: #e8f3ff; }
.chip-empty { font-size: 12px; color: #c8c9cc; }
.confirm-card { padding: 16px; }
.confirm-row { display: flex; gap: 12px; padding: 8px 0; font-size: 14px; color: #323233; align-items: baseline; }
.confirm-row + .confirm-row { border-top: 1px dashed #f2f3f5; }
.confirm-label { flex: none; width: 42px; font-size: 12px; color: #969799; }
.confirm-point { font-size: 22px; font-weight: 700; color: #07c160; }
.confirm-point.minus { color: #ee0a24; }
</style>
