<script setup lang="ts">
/** 流水分析（权限 org.stats.view，对齐桌面 OrgAnalyze）：汇总卡 + 成员排行 + 趋势 + 模板/时段构成（纯 CSS/SVG 图表） */
import { computed, onMounted, ref } from "vue";
import { useRouter } from "vue-router";
import { showToast } from "vant";
import { orgApi, type AnalyzeResult } from "@/api";
import { useOrgCtx } from "@app/stores/orgctx";
import RangeChips from "@app/components/RangeChips.vue";
import { useSafeBack } from "@app/composables/navigation";
import { useLatest } from "@app/composables/latest";

const onBack = useSafeBack();

const router = useRouter();
const ctx = useOrgCtx();
/** 竞态守卫：快速切筛选时旧响应丢弃 */
const L = useLatest();

const data = ref<AnalyzeResult | null>(null);
const loading = ref(false);

/* ---------- 快捷时间范围（公共组件 RangeChips：全部/今天/昨天/近7天/近30天/本周/上周/本月/上个月/今年/自定义；成员排行跟随所选时期） ---------- */
const dateFrom = ref("");
const dateTo = ref("");
// 默认只统计计入中流水（归档不计入余额，排行/汇总对齐余额口径）；可在筛选里切换看归档
/* 下拉选项必须引用稳定（内联字面量每次渲染产生新数组，会触发 DropdownMenu 无限递归） */
const typeOptions = [
  { text: "全部状态", value: "" },
  { text: "计入中", value: "active" },
  { text: "已归档", value: "archive" },
];
const directionOptions = [
  { text: "全部变动", value: "" },
  { text: "仅加分", value: "plus" },
  { text: "仅扣分", value: "minus" },
];
const qType = ref<"" | "active" | "archive">("active");
const qDirection = ref<"" | "plus" | "minus">("");

async function load() {
  if (!ctx.orgId) return;
  const s = L.begin();
  loading.value = true;
  try {
    const d = await orgApi.analyze(ctx.orgId, {
      ...(dateFrom.value && { startDate: dateFrom.value }),
      ...(dateTo.value && { endDate: dateTo.value }),
      ...(qType.value && { type: qType.value }),
      ...(qDirection.value && { direction: qDirection.value }),
    });
    if (!L.is(s)) return; // 快速切筛选时旧响应丢弃
    data.value = d;
  } catch (e) {
    if (L.is(s)) showToast(e instanceof Error ? e.message : "加载失败");
  } finally {
    if (L.is(s)) loading.value = false;
  }
}

/* ---------- 成员排行 ---------- */
const rankMode = ref<"net" | "plus" | "minus">("net");
const rankList = computed(() => {
  const ms = [...(data.value?.members ?? [])];
  if (rankMode.value === "plus") ms.sort((a, b) => b.plus - a.plus);
  else if (rankMode.value === "minus") ms.sort((a, b) => b.minus - a.minus);
  else ms.sort((a, b) => b.net - a.net || Math.abs(b.plus) - Math.abs(a.plus));
  // 同分同名次（并列）：如两人同 10 分都是第 1 名，下一个不同分接着排第 2 名
  let rank = 0;
  let prev: number | undefined;
  const withRank = ms.map((m) => {
    const v = rankVal(m);
    if (prev === undefined || v !== prev) {
      rank++;
      prev = v;
    }
    return { ...m, rank };
  });
  return withRank.slice(0, 15);
});
const rankMax = computed(() => Math.max(1, ...rankList.value.map((m) => (rankMode.value === "net" ? Math.abs(m.net) : rankMode.value === "plus" ? m.plus : m.minus))));
function rankVal(m: { plus: number; minus: number; net: number }) {
  return rankMode.value === "net" ? m.net : rankMode.value === "plus" ? m.plus : m.minus;
}

/* ---------- 趋势（SVG 柱状：每日/每月净变动） ---------- */
const trend = computed(() => data.value?.trend ?? []);
const trendMax = computed(() => Math.max(1, ...trend.value.map((t) => Math.abs(t.net)), ...trend.value.map((t) => t.plus)));
const trendSvgH = 90;
function barH(v: number) {
  return (Math.abs(v) / trendMax.value) * (trendSvgH / 2 - 4);
}
function trendLabel(b: string) {
  return data.value?.trendInterval === "month" ? b.slice(0, 7) : b.slice(5);
}

/* ---------- 模板 / 时段构成 ---------- */
function topBy<T extends { plus: number; minus: number; net: number; name: string; id?: string | null }>(arr: T[], key: "plus" | "minus", n = 6): T[] {
  return [...arr].filter((x) => x[key] > 0).sort((a, b) => b[key] - a[key]).slice(0, n);
}
const plusTpls = computed(() => topBy(data.value?.templates ?? [], "plus"));
const minusTpls = computed(() => topBy(data.value?.templates ?? [], "minus"));
const slotRows = computed(() => [...(data.value?.slots ?? [])].sort((a, b) => Math.abs(b.net) - Math.abs(a.net)).slice(0, 6));
function maxOf<T>(arr: T[], get: (x: T) => number) {
  return Math.max(1, ...arr.map(get));
}

function openMember(id: string) {
  router.push(`/members/${id}`);
}
function fmtSigned(v: number) {
  return v > 0 ? `+${v}` : String(v);
}

/* ---------- 全屏模式（隐藏导航栏，专注看板） ---------- */
const fullscreen = ref(false);

/* ---------- 成员 × 模板 透视表（对齐桌面流水分析表格） ---------- */
const pivotTpls = computed(() =>
  (data.value?.templates ?? []).filter((t) => (data.value?.members ?? []).some((m) => (m.byTemplate?.[t.id] ?? 0) !== 0))
);
const pivotRows = computed(() =>
  [...(data.value?.members ?? [])]
    .filter((m) => pivotTpls.value.some((t) => (m.byTemplate?.[t.id] ?? 0) !== 0))
    .sort((a, b) => b.net - a.net)
    .slice(0, 30)
);
function tplVal(m: { byTemplate?: Record<string, number> }, tplId: string) {
  return m.byTemplate?.[tplId] ?? 0;
}

/** 导出成员×模板透视 CSV（BOM + 转义，与桌面一致） */
function exportPivotCsv() {
  if (!data.value) return;
  const esc = (v: string | number) => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ["成员", ...pivotTpls.value.map((t) => t.name), "净变动"];
  const lines = [header.map(esc).join(",")];
  for (const m of pivotRows.value) {
    lines.push([esc(m.name), ...pivotTpls.value.map((t) => tplVal(m, t.id)), m.net].join(","));
  }
  // 合计行
  lines.push(
    [
      esc("合计"),
      ...pivotTpls.value.map((t) => data.value!.members.reduce((s, m) => s + tplVal(m, t.id), 0)),
      data.value!.summary.net,
    ].join(",")
  );
  const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `成员模板透视_${dateFrom.value || "all"}_${dateTo.value || "now"}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
  navigator.vibrate?.(10);
}

onMounted(async () => {
  await ctx.load().catch(() => {});
  if (!ctx.perm("org.stats.view") && !ctx.canManage) {
    showToast("无统计查看权限");
    return;
  }
  load();
});
</script>

<template>
  <div>
    <van-nav-bar v-if="!fullscreen" title="流水分析" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack">
      <template #right>
        <van-icon name="expand-o" size="18" @click="fullscreen = true" />
      </template>
    </van-nav-bar>
    <div v-else class="fs-exit" @click="fullscreen = false">
      <van-icon name="compress" />
      退出全屏
    </div>

    <!-- 筛选 -->
    <!-- 快捷时间范围 -->
    <RangeChips
      v-model:start="dateFrom"
      v-model:end="dateTo"
      :keys="['all', 'today', 'yesterday', '7d', '30d', 'thisWeek', 'lastWeek', 'thisMonth', 'lastMonth', 'year', 'custom']"
      title="选择流水范围"
      @change="load"
    />
    <van-dropdown-menu>
      <van-dropdown-item v-model="qType" :options="typeOptions" @change="load" />
      <van-dropdown-item v-model="qDirection" :options="directionOptions" @change="load" />
    </van-dropdown-menu>

<div v-if="loading" class="sk-skeleton" aria-hidden="true">
      <div v-for="n in 4" :key="n" class="sk-row">
        <div class="sk-block round" style="width: 40px; height: 40px; flex-shrink: 0" />
        <div style="flex: 1">
          <div class="sk-block" style="height: 14px; width: 55%; margin-bottom: 8px" />
          <div class="sk-block" style="height: 12px; width: 85%" />
        </div>
      </div>
    </div>

    <template v-else-if="data">
      <!-- 汇总卡 -->
      <div class="sum-grid">
        <div class="sum-cell"><b>{{ data.summary.count }}</b><span>流水笔数</span></div>
        <div class="sum-cell"><b class="plus">+{{ data.summary.plus }}</b><span>加分合计</span></div>
        <div class="sum-cell"><b class="minus">{{ data.summary.minus }}</b><span>扣分合计</span></div>
        <div class="sum-cell"><b :class="data.summary.net >= 0 ? 'plus' : 'minus'">{{ fmtSigned(data.summary.net) }}</b><span>净变动</span></div>
        <div class="sum-cell"><b>{{ data.summary.memberCount }}</b><span>参与成员</span></div>
        <div class="sum-cell"><b>{{ data.templates.length }}</b><span>涉及模板</span></div>
      </div>

      <template v-if="data.summary.count > 0">
        <!-- 成员排行 -->
        <div class="panel">
          <div class="panel-head">
            <span class="panel-title">成员排行</span>
            <div class="mini-tabs">
              <span :class="{ on: rankMode === 'net' }" @click="rankMode = 'net'">净变动</span>
              <span :class="{ on: rankMode === 'plus' }" @click="rankMode = 'plus'">加分</span>
              <span :class="{ on: rankMode === 'minus' }" @click="rankMode = 'minus'">扣分</span>
            </div>
          </div>
          <div v-for="m in rankList" :key="m.id" class="rank-row" @click="openMember(m.id)">
            <span class="rank-no" :class="{ top: m.rank <= 3 }">{{ m.rank }}</span>
            <span class="rank-name">{{ m.name }}</span>
            <div class="rank-bar">
              <div
                class="rank-fill"
                :class="{ minus: rankMode === 'minus' || (rankMode === 'net' && m.net < 0) }"
                :style="{ width: `${(Math.abs(rankVal(m)) / rankMax) * 100}%` }"
              />
            </div>
            <span class="rank-val" :class="{ minus: rankMode === 'minus' || (rankMode === 'net' && m.net < 0) }">{{ fmtSigned(rankVal(m)) }}</span>
          </div>
          <van-empty v-if="!rankList.length" description="暂无成员数据" :image-size="50" />
        </div>

        <!-- 趋势 -->
        <div class="panel">
          <div class="panel-head">
            <span class="panel-title">变动趋势</span>
            <span class="panel-tag">{{ data.trendInterval === "month" ? "按月聚合" : "按日聚合" }}</span>
          </div>
          <div class="trend-wrap">
            <svg :viewBox="`0 0 ${Math.max(trend.length * 14, 100)} ${trendSvgH}`" preserveAspectRatio="none" class="trend-svg">
              <line :x1="0" :y1="trendSvgH / 2" :x2="Math.max(trend.length * 14, 100)" :y2="trendSvgH / 2" stroke="#ebedf0" stroke-width="1" />
              <template v-for="(t, i) in trend" :key="t.bucket">
                <rect v-if="t.net > 0" :x="i * 14 + 2" :y="trendSvgH / 2 - barH(t.net)" width="10" :height="barH(t.net)" rx="2" fill="#07c160" />
                <rect v-else-if="t.net < 0" :x="i * 14 + 2" :y="trendSvgH / 2" width="10" :height="barH(t.net)" rx="2" fill="#ee0a24" />
                <rect v-else :x="i * 14 + 2" :y="trendSvgH / 2 - 1" width="10" height="2" rx="1" fill="#ebedf0" />
              </template>
            </svg>
            <div class="trend-labels">
              <span v-for="t in trend.slice(-8)" :key="t.bucket">{{ trendLabel(t.bucket) }}</span>
            </div>
          </div>
        </div>

        <!-- 加分构成 -->
        <div class="panel" v-if="plusTpls.length">
          <div class="panel-head"><span class="panel-title">加分构成（按模板）</span></div>
          <div v-for="t in plusTpls" :key="t.id" class="rank-row">
            <span class="rank-name">{{ t.name }}</span>
            <div class="rank-bar"><div class="rank-fill" :style="{ width: `${(t.plus / maxOf(plusTpls, (x) => x.plus)) * 100}%` }" /></div>
            <span class="rank-val plus">+{{ t.plus }}</span>
          </div>
        </div>

        <!-- 扣分构成 -->
        <div class="panel" v-if="minusTpls.length">
          <div class="panel-head"><span class="panel-title">扣分构成（按模板）</span></div>
          <div v-for="t in minusTpls" :key="t.id" class="rank-row">
            <span class="rank-name">{{ t.name }}</span>
            <div class="rank-bar"><div class="rank-fill minus" :style="{ width: `${(t.minus / maxOf(minusTpls, (x) => x.minus)) * 100}%` }" /></div>
            <span class="rank-val minus">-{{ t.minus }}</span>
          </div>
        </div>

        <!-- 时段分布 -->
        <div class="panel" v-if="slotRows.length">
          <div class="panel-head"><span class="panel-title">时段分布</span></div>
          <div v-for="s in slotRows" :key="s.id ?? s.name" class="rank-row">
            <span class="rank-name">{{ s.name }}</span>
            <div class="rank-bar"><div class="rank-fill" :class="{ minus: s.net < 0 }" :style="{ width: `${(Math.abs(s.net) / maxOf(slotRows, (x) => Math.abs(x.net))) * 100}%` }" /></div>
            <span class="rank-val" :class="{ minus: s.net < 0 }">{{ fmtSigned(s.net) }}</span>
          </div>
        </div>

        <!-- 成员 × 模板 透视 -->
        <div class="panel" v-if="pivotRows.length">
          <div class="panel-head">
            <span class="panel-title">成员 × 模板透视</span>
            <van-tag plain type="primary" @click="exportPivotCsv">导出 CSV</van-tag>
          </div>
          <div class="pivot-wrap">
            <table class="pivot-table">
              <thead>
                <tr>
                  <th class="sticky-col">成员</th>
                  <th v-for="t in pivotTpls" :key="t.id">{{ t.name }}</th>
                  <th>净变动</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="m in pivotRows" :key="m.id" @click="openMember(m.id)">
                  <td class="sticky-col">{{ m.name }}</td>
                  <td v-for="t in pivotTpls" :key="t.id" :class="{ plus: tplVal(m, t.id) > 0, minus: tplVal(m, t.id) < 0 }">{{ tplVal(m, t.id) || "—" }}</td>
                  <td class="total-col" :class="{ plus: m.net > 0, minus: m.net < 0 }">{{ fmtSigned(m.net) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </template>
      <van-empty v-else description="当前筛选范围内没有流水" :image-size="80" />
    </template>
  </div>
</template>

<style scoped>
.sum-grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; padding: 10px 12px; }
.sum-cell { background: #fff; border-radius: 10px; padding: 12px 4px; text-align: center; }
.sum-cell b { display: block; font-size: 18px; color: #323233; }
.sum-cell span { font-size: 11px; color: #969799; }
.plus { color: #07c160 !important; }
.minus { color: #ee0a24 !important; }
.panel { background: #fff; border-radius: 12px; margin: 10px 12px; padding: 12px; }
.panel-head { display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; }
.panel-title { font-size: 14px; font-weight: 600; color: #323233; }
.panel-tag { font-size: 11px; color: #969799; background: #f7f8fa; padding: 2px 8px; border-radius: 10px; }
.mini-tabs { display: flex; gap: 4px; background: #f7f8fa; border-radius: 8px; padding: 2px; }
.mini-tabs span { font-size: 11px; padding: 3px 8px; border-radius: 6px; color: #969799; }
.mini-tabs span.on { background: #fff; color: #1989fa; font-weight: 600; }
.rank-row { display: flex; align-items: center; gap: 8px; padding: 6px 0; }
.rank-no { width: 20px; text-align: center; font-size: 12px; font-weight: 600; color: #969799; flex-shrink: 0; }
.rank-no.top { color: #ee8c1e; }
.rank-name { width: 60px; font-size: 12px; color: #323233; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rank-bar { flex: 1; height: 14px; background: #f7f8fa; border-radius: 7px; overflow: hidden; }
.rank-fill { height: 100%; background: linear-gradient(90deg, #1989fa, #4a9bff); border-radius: 7px; min-width: 2px; }
.rank-fill.minus { background: linear-gradient(90deg, #ee0a24, #ff6b6b); }
.rank-val { width: 44px; text-align: right; font-size: 12px; font-weight: 600; color: #1989fa; }
.rank-val.minus { color: #ee0a24; }
.trend-wrap { overflow-x: auto; }
.trend-svg { width: 100%; height: 90px; display: block; }
.trend-labels { display: flex; justify-content: space-between; font-size: 10px; color: #c8c9cc; padding: 4px 2px 0; }
.fs-exit { position: fixed; top: 0; right: 0; z-index: 20; display: flex; align-items: center; gap: 4px; padding: 8px 12px; font-size: 12px; color: #969799; background: rgba(255, 255, 255, 0.9); border-radius: 0 0 0 12px; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08); }
.pivot-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; }
.pivot-table { border-collapse: collapse; font-size: 12px; white-space: nowrap; }
.pivot-table th, .pivot-table td { padding: 7px 10px; border-bottom: 1px solid #f2f3f5; text-align: right; }
.pivot-table th { color: #969799; font-weight: 500; background: #fafafa; position: sticky; top: 0; }
.pivot-table .sticky-col { position: sticky; left: 0; background: #fff; text-align: left; font-weight: 600; color: #323233; z-index: 1; }
.pivot-table th.sticky-col { background: #fafafa; }
.pivot-table .total-col { font-weight: 600; border-left: 1px solid #f2f3f5; }
.pivot-table tbody tr:active { background: #f7f8fa; }
.popup-title { text-align: center; font-weight: 600; padding: 16px 0 10px; color: #323233; }
.popup-foot { display: flex; gap: 12px; padding: 14px 16px calc(12px + max(var(--app-kb), var(--safe-bottom))); }
</style>
