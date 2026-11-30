<script setup lang="ts">
/**
 * 积分申请（移动端；权限点 org.point.request 授权后入口可见）
 * - 我提交的申请列表（分页；受理中可撤销）
 * - 新建申请：选积分对象（可给自己/他人）、选模板或自定义、分值、事由、附件
 */
import { computed, reactive, ref } from "vue";
import { showConfirmDialog, showToast, type UploaderFileListItem } from "vant";
import { useOrgCtx } from "@app/stores/orgctx";
import { useSafeBack, usePopupBack } from "@app/composables/navigation";
import { withRefresh } from "@app/composables/latest";
import { pointRequestApi, orgApi, type PointRequest, type PointTemplate } from "@/api";
import { createResume, hydrateList, saveList, trackSync } from "@app/utils/dataCache";
import HighlightText from "@app/components/HighlightText.vue";

const onBack = useSafeBack("/profile");
const ctx = useOrgCtx();

/* ---------- 列表（我提交的申请） ---------- */
const rows = ref<PointRequest[]>([]);
const page = ref(1);
const loading = ref(false);
const finished = ref(false);
const refreshing = ref(false);

const STATUS_TEXT: Record<string, string> = { open: "受理中", approved: "已通过", rejected: "已驳回", cancelled: "已撤销" };
const STATUS_TAG: Record<string, string> = { open: "warning", approved: "success", rejected: "danger", cancelled: "default" };

/** 请求序号：下拉刷新/分页/撤销后刷新可能并发，仅最新一次生效，避免旧响应覆盖新数据 */
let loadSeq = 0;
const loadError = ref(false);
async function loadPage() {
  const orgId = ctx.orgId;
  if (!orgId) return;
  const seq = ++loadSeq;
  try {
    const data = await trackSync(() => pointRequestApi.mine(orgId, { page: page.value, pageSize: 20 }));
    if (seq !== loadSeq) return;
    loadError.value = false;
    if (resume.active) {
      // 缓冲式重放：补齐到原进度前不触碰列表，避免先缩到一页再逐页增长的闪烁
      const r = resume.push(data.list, data.total, 20, page.value);
      finished.value = r.finished;
      page.value = r.page;
      if (r.go) {
        saveList(`preq:${orgId}`, r.list, data.total, false, r.page);
        void loadPage();
        return;
      }
      rows.value = resume.take(); // 一次性覆盖
    } else {
      rows.value = page.value === 1 ? data.list : [...rows.value, ...data.list];
      finished.value = rows.value.length >= data.total;
      page.value += 1;
      saveList(`preq:${orgId}`, rows.value, data.total, finished.value, page.value);
    }
    hadCache.value = false;
  } catch (e) {
    if (seq !== loadSeq) return;
    resume.abort(); // 重放失败：保留原列表（缓存数据）
    loadError.value = true;
    if (!hadCache.value) showToast((e as Error)?.message || "加载失败，请下拉重试");
    finished.value = true;
  } finally {
    if (seq === loadSeq) {
      loading.value = false;
      refreshing.value = false;
    }
  }
}

function onRefresh() {
  navigator.vibrate?.(10);
  void withRefresh(refreshing, async () => {
    resume.abort(); // 用户下拉刷新：放弃重放缓冲，直接覆盖模式
    page.value = 1;
    finished.value = false;
    loading.value = true;
    await loadPage();
  });
}

/** 缓存兕底：冷启动/离线先渲染上次数据（角标提示新鲜度），后台拉最新替换 */
const hadCache = ref(false);
/** 进度重放（缓冲式）：重拉数据先攒缓冲不碰列表，补齐到缓存原进度后一次性覆盖 */
const resume = createResume<PointRequest>();
let resumeBoot = false;
hadCache.value = hydrateList(`preq:${ctx.orgId}`, { list: rows, finished, page });
if (hadCache.value) resume.start(page.value); // 缓存真实进度页码
resumeBoot = true;
onRefresh();
resumeBoot = false;

async function onCancel(row: PointRequest) {
  try {
    await showConfirmDialog({ title: "撤销申请", message: `撤销「${row.orgMember?.name ?? ""}」的 ${row.point} 分申请？撤销后不可恢复。` });
  } catch {
    return;
  }
  try {
    await pointRequestApi.cancel(row.id);
    showToast("已撤销");
    onRefresh();
  } catch (e) {
    showToast((e as Error)?.message || "撤销失败");
  }
}

/* ---------- 新建申请 ---------- */
const showCreate = ref(false);
usePopupBack(showCreate);
const templates = ref<PointTemplate[]>([]);
const members = ref<{ id: string; name: string }[]>([]);
const memberQ = ref("");
const showMemberPick = ref(false);

/** 发生日期：项目统一 van-calendar（替代原生 type=date） */
const showLogDateCal = ref(false);
const logDateCalMin = new Date(new Date().getFullYear() - 5, 0, 1);
const logDateCalMax = new Date(new Date().getFullYear() + 1, 11, 31);
function onLogDateConfirm(d: Date | Date[]) {
  const x = d as Date;
  form.logDate = `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
  showLogDateCal.value = false;
}

usePopupBack(showMemberPick); // 全屏选人弹层：侧滑/返回键只关弹层（必须在声明后调用，否则运行时 TDZ 报错白屏）

const form = reactive({
  targetId: "",
  targetName: "",
  templateId: "", // 空 = 自定义
  point: 0,
  content: "",
  logDate: "", // 发生日期（YYYY-MM-DD）
});

function openCreate() {
  form.targetId = "";
  form.targetName = "";
  form.templateId = "";
  form.point = 1;
  form.content = "";
  form.logDate = "";
  memberQ.value = "";
  showCreate.value = true;
  // 并行拉模板与成员列表（失败不阻断表单）
  orgApi.listTemplates(ctx.orgId!, { page: 1, pageSize: 100, active: true }).then((d) => (templates.value = d.list)).catch(() => {});
  loadMembers();
}

/** 全量拉取成员（后端上限 500），搜索在本地做：命中置顶、其余灰显跟随 */
async function loadMembers() {
  try {
    const data = await pointRequestApi.members(ctx.orgId!);
    members.value = data.list;
  } catch {
    members.value = [];
  }
}

/** 搜索过滤：命中成员置顶，未命中的按原顺序跟在后面（灰显） */
const memberHits = computed(() => {
  const q = memberQ.value.trim().toLowerCase();
  const rows = members.value.map((m) => ({ m, hit: !q || m.name.toLowerCase().includes(q) }));
  return rows.sort((a, b) => Number(b.hit) - Number(a.hit));
});

function pickMember(m: { id: string; name: string }) {
  form.targetId = m.id;
  form.targetName = m.name;
  showMemberPick.value = false;
}

/** 当前选中模板；null = 自定义 */
const curTpl = computed(() => templates.value.find((t) => t.id === form.templateId) ?? null);
/** 分值步进范围：固定分模板锁定；范围模板取 min/max；自定义 1~10000 */
const stepMin = computed(() => (curTpl.value ? (curTpl.value.minPoint ?? curTpl.value.maxPoint ?? curTpl.value.point) : -99999));
const stepMax = computed(() => (curTpl.value ? (curTpl.value.maxPoint ?? curTpl.value.minPoint ?? curTpl.value.point) : 100000));
const fixedTpl = computed(() => !!curTpl.value && curTpl.value.minPoint == null && curTpl.value.maxPoint == null);

function pickTemplate(t: PointTemplate | null) {
  form.templateId = t?.id ?? "";
  form.point = t ? (t.minPoint == null && t.maxPoint == null ? t.point : (t.minPoint ?? t.maxPoint ?? t.point)) : 1;
}

/* ---------- 附件（van-uploader fileList；提交时 multipart 直传） ---------- */
const upFiles = ref<UploaderFileListItem[]>([]);

const submitting = ref(false);
async function submit() {
  if (!form.targetId) return showToast("请选择积分对象成员");
  if (form.point == null) return showToast("请填写申请分值");
  if (!form.content.trim()) return showToast("请填写申请事由");
  const files = upFiles.value.map((f) => f.file).filter((f): f is File => !!f);
  submitting.value = true;
  try {
    await pointRequestApi.submit(
      {
        orgId: ctx.orgId!,
        targetOrgMemberId: form.targetId,
        pointTemplateId: form.templateId || null,
        point: form.point,
        content: form.content.trim(),
        ...(form.logDate && { logDate: form.logDate }),
      },
      files
    );
    showToast("已提交，等待审核");
    showCreate.value = false;
    upFiles.value = [];
    onRefresh();
  } catch (e) {
    showToast((e as Error)?.message || "提交失败");
  } finally {
    submitting.value = false;
  }
}

/* ---------- 附件预览（图片新窗口打开） ---------- */
function previewFiles(row: PointRequest) {
  const urls = row.attachments.filter((a) => a.mimeType.startsWith("image/")).map((a) => pointRequestApi.attachmentUrl(a.id));
  if (urls.length) window.open(urls[0], "_blank");
  else showToast("暂无可预览的图片附件");
}
</script>

<template>
  <div class="page">
    <van-nav-bar title="积分申请" left-arrow fixed placeholder safe-area-inset-top @click-left="onBack">
      <template #right>
        <span class="nav-add" @click="openCreate">＋ 新建</span>
      </template>
    </van-nav-bar>

    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <van-list v-model:loading="loading" :finished="finished" finished-text="没有更多了" @update:loading="(v: boolean) => v && loadPage()">
        <van-empty v-if="!rows.length && finished" :description="loadError ? '加载失败，请下拉重试' : '暂无申请记录，点右上角「＋ 新建」发起申请'" />
        <div v-for="r in rows" :key="r.id" class="req-card">
          <div class="req-head">
            <div class="req-title">
              <span class="req-member">{{ r.orgMember?.name ?? "成员" }}</span>
              <van-tag :type="(STATUS_TAG[r.status] as 'success' | 'danger' | 'warning' | 'default')" plain>{{ STATUS_TEXT[r.status] }}</van-tag>
            </div>
            <div class="req-point">{{ r.point > 0 ? "+" : "" }}{{ r.point }} 分</div>
          </div>
          <div class="req-tpl">{{ r.pointTemplate?.name ? `模板「${r.pointTemplate.name}」` : "自定义申请" }}</div>
          <div v-if="r.content" class="req-content">{{ r.content }}</div>
          <div v-if="r.reviewContent" class="req-review" :class="{ bad: r.status === 'rejected' }">审核意见：{{ r.reviewContent }}</div>
          <div class="req-foot">
            <span class="req-time">{{ (r.createdAt || "").slice(0, 16).replace("T", " ") }}</span>
            <span v-if="r.attachments?.length" class="req-att" @click="previewFiles(r)">
              <van-icon name="description-o" /> 附件 {{ r.attachments.length }}
            </span>
            <van-button v-if="r.status === 'open'" size="small" plain type="danger" @click="onCancel(r)">撤销</van-button>
          </div>
        </div>
      </van-list>
    </van-pull-refresh>

    <!-- 新建申请弹层 -->
    <van-popup :show="showCreate" position="bottom" round :style="{ maxHeight: '92vh' }" class="create-popup" @update:show="(v: boolean) => (showCreate = v)">
      <div class="popup-head">
        <span class="popup-title">新建积分申请</span>
        <van-icon name="cross" size="20" @click="showCreate = false" />
      </div>
      <div class="popup-body">
        <div class="field-label">积分对象（可给自己或他人申请）</div>
        <van-field v-model="form.targetName" is-link readonly placeholder="点击选择成员" @click="showMemberPick = true" />

        <div class="field-label">选择模板（或自定义）</div>
        <div class="tpl-chips">
          <span class="tpl-chip" :class="{ on: !form.templateId }" @click="pickTemplate(null)">自定义</span>
          <span v-for="t in templates" :key="t.id" class="tpl-chip" :class="{ on: form.templateId === t.id }" @click="pickTemplate(t)">
            {{ t.name }}<em class="tpl-pt">{{ t.minPoint == null && t.maxPoint == null ? t.point : `${t.minPoint ?? "−"}~${t.maxPoint ?? "+"}` }}</em>
          </span>
          <span v-if="!templates.length" class="tpl-empty">无可用模板，直接填分值即可</span>
        </div>

        <div class="field-label">申请分值（0 分仅记录，正数加分，负数扣分）</div>
        <van-stepper v-model="form.point" :min="stepMin" :max="stepMax" :disabled="fixedTpl" input-width="72px" button-size="30px" />
        <div v-if="curTpl" class="field-hint">受模板「{{ curTpl.name }}」{{ fixedTpl ? "固定分值约束，不可调整" : `范围约束：${curTpl.minPoint ?? "无下限"} ~ ${curTpl.maxPoint ?? "无上限"}` }}</div>

        <div class="field-label">申请事由</div>
        <van-field v-model="form.content" type="textarea" rows="3" autosize maxlength="2000" show-word-limit placeholder="做了什么工作、为什么申请（必填）" />

        <div class="field-label">发生日期（选填，不填则按入账时间记录）</div>
        <van-field :model-value="form.logDate" readonly is-link placeholder="选择发生日期" @click="showLogDateCal = true">
          <template #button>
            <van-icon v-if="form.logDate" name="clear" class="date-clear" @click.stop="form.logDate = ''" />
          </template>
        </van-field>

        <div class="field-label">附件（选填，最多 5 个）</div>
        <van-uploader v-model="upFiles" :max-count="5" accept="*" />
      </div>
      <div class="popup-foot">
        <van-button block round type="primary" :loading="submitting" @click="submit">提交申请</van-button>
      </div>
    </van-popup>

    <!-- 成员单选弹层 -->
    <van-popup :show="showMemberPick" position="bottom" :style="{ height: '100dvh' }" class="create-popup" @update:show="(v: boolean) => (showMemberPick = v)">
      <div class="popup-head">
        <van-icon name="arrow-left" size="20" @click="showMemberPick = false" />
        <span class="popup-title">选择积分对象</span>
        <span class="popup-head-space"></span>
      </div>
      <!-- 全屏弹层：搜索框固定在视口顶部，输入法弹起不会遮挡 -->
      <van-search v-model="memberQ" placeholder="搜索成员姓名（命中的排在最上面）" />
      <div class="member-list">
        <div v-for="row in memberHits" :key="row.m.id" class="member-item" :class="{ on: form.targetId === row.m.id, dim: !row.hit }" @click="pickMember(row.m)">
          <van-icon name="manager" size="18" />
          <span><HighlightText :text="row.m.name" :query="memberQ" /></span>
          <van-icon v-if="form.targetId === row.m.id" name="success" color="#1989fa" />
        </div>
        <div v-if="!members.length" class="tpl-empty">暂无可选成员</div>
        <div v-else-if="!memberHits.some((r) => r.hit)" class="tpl-empty">没有匹配「{{ memberQ }}」的成员，其余成员在下方</div>
      </div>
    </van-popup>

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
.date-clear { color: #c8c9cc; font-size: 16px; }
.page {
  min-height: 100vh;
  min-height: 100dvh;
  background: #f7f8fa;
  padding-bottom: 40px;
}
.nav-add { color: #1989fa; font-size: 14px; }
.req-card { margin: 12px 16px 0; background: #fff; border-radius: 10px; padding: 14px; }
.req-head { display: flex; justify-content: space-between; align-items: center; }
.req-title { display: flex; align-items: center; gap: 8px; }
.req-member { font-weight: 600; font-size: 15px; }
.req-point { font-weight: 700; color: #ee0a24; font-size: 16px; }
.req-tpl { margin-top: 6px; font-size: 12px; color: #969799; }
.req-content { margin-top: 6px; font-size: 13px; color: #323233; white-space: pre-wrap; word-break: break-all; }
.req-review { margin-top: 6px; font-size: 12px; color: #07c160; background: #f0fff4; border-radius: 6px; padding: 6px 8px; }
.req-review.bad { color: #ee0a24; background: #fff1f0; }
.req-foot { margin-top: 10px; display: flex; align-items: center; gap: 12px; }
.req-time { font-size: 12px; color: #c8c9cc; flex: 1; }
.req-att { font-size: 12px; color: #1989fa; }
.create-popup { display: flex; flex-direction: column; }
.popup-head { display: flex; justify-content: space-between; align-items: center; padding: 16px 20px; }
.popup-head-space { width: 20px; }
.popup-head .popup-title { flex: 1; text-align: center; }
.popup-title { font-weight: 600; font-size: 16px; }
.popup-body { overflow-y: auto; padding: 0 16px 12px; flex: 1; }
.popup-foot { padding: 10px 16px calc(10px + env(safe-area-inset-bottom)); }
.field-label { margin: 12px 0 6px; font-size: 13px; color: #646566; }
.field-hint { margin-top: 4px; font-size: 12px; color: #969799; }
.tpl-chips { display: flex; flex-wrap: wrap; gap: 8px; }
.tpl-chip { border: 1px solid #dcdee0; border-radius: 8px; padding: 6px 10px; font-size: 13px; color: #323233; }
.tpl-chip.on { border-color: #1989fa; color: #1989fa; background: #e8f3ff; }
.tpl-chip em { font-style: normal; color: #969799; margin-left: 4px; font-size: 12px; }
.tpl-empty { font-size: 12px; color: #969799; padding: 4px 0; }
.member-list { flex: 1; overflow-y: auto; padding: 4px 16px calc(16px + env(safe-area-inset-bottom)); }
.member-item { display: flex; align-items: center; gap: 8px; padding: 11px 10px; border-bottom: 1px solid #f2f3f5; font-size: 14px; }
.member-item.on { color: #1989fa; }
.member-item.dim { opacity: 0.4; }
.member-item span { flex: 1; }
</style>
