<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { Plus, Refresh, View } from "@element-plus/icons-vue";
import { ElMessage } from "element-plus";
import { orgApi, systemApi, type Schedule, type ScheduleChangeRequest, type ScheduleEvent, type ScheduleSlotInfo, type TimeSlot } from "@/api";
import { scheduleEventChanges, scheduleEventInitial } from "@/utils/scheduleEventDiff";

const props = defineProps<{ orgId: string }>();

/* ---------- 列表 ---------- */
const list = ref<Schedule[]>([]);
const total = ref(0);
const loading = ref(false);
const bound = ref(true); // 是否已绑定组织成员
const memberName = ref("");
const query = reactive({ page: 1, pageSize: 20, status: "", expired: false, q: "" });

async function load() {
  loading.value = true;
  try {
    const data = await orgApi.mySchedule.list(props.orgId, {
      page: query.page,
      pageSize: query.pageSize,
      status: query.status || undefined,
      expired: query.expired ? "1" : undefined,
      q: query.q || undefined,
    });
    list.value = data.list;
    total.value = data.total;
    bound.value = true;
    memberName.value = data.memberName;
  } catch (e) {
    if (e instanceof Error && e.message.includes("未绑定")) {
      bound.value = false;
      list.value = [];
      total.value = 0;
    } else {
      throw e;
    }
  } finally {
    loading.value = false;
  }
}

function applyFilter() {
  query.page = 1;
  load();
}

defineExpose({ reload: load });

function fmtTime(d?: string | null) {
  return d ? new Date(d).toLocaleString("zh-CN", { hour12: false }) : "-";
}

function isExpired(row: Schedule) {
  return row.status === "pending" && !!row.expireTime && new Date(row.expireTime).getTime() < Date.now();
}

function expireLeft(row: Schedule) {
  if (row.status !== "pending" || !row.expireTime) return "";
  const diff = new Date(row.expireTime).getTime() - Date.now();
  if (diff <= 0) return "已过期";
  const h = Math.floor(diff / 3_600_000);
  if (h >= 24) return `剩 ${Math.floor(h / 24)} 天`;
  if (h >= 1) return `剩 ${h} 小时`;
  return `剩 ${Math.max(1, Math.floor(diff / 60_000))} 分钟`;
}

const statusMap: Record<string, { label: string; type: "warning" | "success" | "danger" | "info" }> = {
  pending: { label: "进行中", type: "warning" },
  done: { label: "已完成", type: "success" },
  failed: { label: "未完成", type: "danger" },
  error: { label: "异常", type: "info" },
};

/* ---------- 提交申请 ---------- */
// 上传限制来自系统设置（拉取失败回退默认 5MB/5个）
const upLimits = reactive({ maxSizeMb: 5, maxCount: 5 });
const maxFileSizeBytes = () => upLimits.maxSizeMb * 1024 * 1024;
const submitVisible = ref(false);
const submitting = ref(false);
const submitRow = ref<Schedule | null>(null);
const submitForm = reactive({
  targetType: "done" as "done" | "failed",
  scheduleSlotId: "",
  title: "",
  content: "",
  point: undefined as number | undefined,
});
const fileList = ref<never[]>([]);

/** 期望分对应模板（done→完成奖励） */
const submitActiveTpl = computed(() => (submitForm.targetType === "done" ? submitRow.value?.pointTemplate : submitRow.value?.failPointTemplate) ?? null);
/** 期望分可输入范围（范围分模板的 min/max） */
const submitPointBounds = computed(() => ({
  min: submitActiveTpl.value?.minPoint ?? undefined,
  max: submitActiveTpl.value?.maxPoint ?? undefined,
}));
/** 固定分模板（min/max 均未配置）→ 无需填写期望分 */
const submitPointLocked = computed(
  () => !!submitActiveTpl.value && submitActiveTpl.value.minPoint == null && submitActiveTpl.value.maxPoint == null
);

/** 多时段日程 → 提交时需选择时段；单时段/无时段 → 自动绑定不显示 */
const submitSlotChoices = computed(() => (submitRow.value?.slots ?? []).length > 1 ? (submitRow.value?.slots ?? []) : []);
/** 已发过奖励/负奖励的时段（按主张类型提示，仍可选——审核端防重） */
const slotIssuedText = (s: ScheduleSlotInfo) => {
  const parts: string[] = [];
  if (s.rewardIssuedAt) parts.push("奖励已发");
  if (s.punishIssuedAt) parts.push("负奖励已发");
  if (submitRow.value?.pendingSlotIds?.includes(s.id)) parts.push("审核中");
  return parts.length ? `（${parts.join("、")}）` : "";
};
/** 时段是否被锁（已发或审核中，不可再提交） */
const slotLocked = (s: ScheduleSlotInfo) => !!(s.rewardIssuedAt || s.punishIssuedAt || submitRow.value?.pendingSlotIds?.includes(s.id));
/** 日程是否仍有可提交时段（多时段日程部分时段锁定时其余时段仍可单独打卡） */
const rowHasFreeSlot = (row: Schedule) => {
  if (!row.slots?.length) return true;
  return row.slots.some((s) => !s.rewardIssuedAt && !s.punishIssuedAt && !row.pendingSlotIds?.includes(s.id));
};

function openSubmit(row: Schedule) {
  submitRow.value = row;
  submitForm.targetType = "done";
  submitForm.scheduleSlotId = "";
  submitForm.title = "";
  submitForm.content = "";
  submitForm.point = undefined;
  fileList.value = [];
  submitVisible.value = true;
}

function onFileChange(file: { raw?: File }) {
  if (file.raw && file.raw.size > maxFileSizeBytes()) {
    ElMessage.warning(`附件「${file.raw.name}」超过 ${upLimits.maxSizeMb}MB 限制`);
    fileList.value = fileList.value.filter((f: never) => (f as { uid?: number }).uid !== (file as { uid?: number }).uid) as never;
  }
}

function collectFiles(): File[] {
  return (fileList.value as unknown as { raw?: File }[]).map((f) => f.raw).filter((f): f is File => !!f);
}

/** 客户端 SHA-256（秒传去重；crypto 不可用返回 null 降级普通上传） */
async function fileSha256(f: File): Promise<string | null> {
  try {
    const digest = await crypto.subtle.digest("SHA-256", await f.arrayBuffer());
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

/** 逐文件上传进度（微信式）：每行独立字节级进度，传完定格，避免单条总进度卡 100% */
interface UploadItemState {
  name: string;
  loaded: number;
  total: number;
  status: "uploading" | "done" | "failed";
}
const uploadItems = ref<UploadItemState[]>([]);
const uploadingCount = ref(0);
const fmtKb = (n: number) => (n / 1024).toFixed(n < 1024 * 1024 ? 0 : 1) + "KB";

async function submitRequest() {
  if (!submitRow.value) return;
  if (submitSlotChoices.value.length && !submitForm.scheduleSlotId) return ElMessage.warning("该日程包含多个时段，请选择本次申请对应的时段");
  const files = collectFiles();
  // 微信式：每个附件独立一行进度（字节级），传完即定格为“已上传”，全部传完后进入提交阶段（不再用单条会卡在 100% 的总进度条）
  const kb = (n: number) => (n / 1024).toFixed(n < 1024 * 1024 ? 0 : 1) + "KB";
  uploadItems.value = files.map((f) => ({ name: f.name, loaded: 0, total: f.size, status: "uploading" as const }));
  uploadingCount.value = files.length;
  submitting.value = true;
  try {
    const attachmentIds: string[] = [];
    for (let i = 0; i < files.length; i++) {
      const item = uploadItems.value[i];
      try {
        const hash = await fileSha256(files[i]);
        const r = await orgApi.uploadAttachment(submitRow.value.orgId, files[i], (loaded, total) => {
          item.loaded = loaded;
          item.total = total;
        }, hash ?? undefined);
        item.status = "done";
        item.loaded = item.total;
        attachmentIds.push(r.id);
        uploadingCount.value++;
      } catch (err) {
        item.status = "failed";
        throw err;
      }
    }
    uploadingCount.value = 0; // 上传阶段结束，进入提交阶段（底部显示“正在提交申请…”）
    await orgApi.mySchedule.submit(
      submitRow.value.id,
      {
        targetType: submitForm.targetType,
        ...(submitForm.scheduleSlotId && { scheduleSlotId: submitForm.scheduleSlotId }),
        title: submitForm.title || undefined,
        content: submitForm.content || undefined,
        ...(submitForm.point != null && { point: submitForm.point }),
        ...(attachmentIds.length && { attachmentIds }),
      }
    );
    ElMessage.success("申请已提交，等待管理者审核");
    submitVisible.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "提交失败");
  } finally {
    submitting.value = false;
    uploadItems.value = [];
    uploadingCount.value = 0;
  }
}

/* ---------- 详情 ---------- */
const detailVisible = ref(false);
const detailLoading = ref(false);
const detail = ref<(Schedule & { events: ScheduleEvent[]; changeRequests: ScheduleChangeRequest[] }) | null>(null);

async function openDetail(row: Schedule) {
  detailVisible.value = true;
  detailLoading.value = true;
  detail.value = null;
  try {
    detail.value = await orgApi.mySchedule.detail(row.id);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "获取详情失败");
    detailVisible.value = false;
  } finally {
    detailLoading.value = false;
  }
}

const eventTypeMap: Record<string, string> = { create: "创建", edit: "修改", status: "状态变更", task: "定时生成" };
const evStatusLabels: Record<string, string> = { done: "已完成", failed: "未完成", error: "异常", pending: "进行中" };

/** 变更记录倒序展示（最新在最上）；字段 diff 的上一条 = 倒序数组的下一条 */
const detailEventsDesc = computed(() => (detail.value ? [...detail.value.events].reverse() : []));
function prevEventOf(idx: number) {
  const arr = detailEventsDesc.value;
  return idx < arr.length - 1 ? arr[idx + 1] : null;
}

/** 当前日程是否有待审核的提交（有则不能重复提交） */
function hasPendingSubmit(reqs: ScheduleChangeRequest[] | undefined) {
  return !!reqs?.some((r) => r.status === "open" && r.events.some((e) => e.getActive === null && e.active));
}

const canSubmit = computed(() => {
  if (!detail.value) return false;
  const d = detail.value;
  return d.active && d.status === "pending" && (!hasPendingSubmit(d.changeRequests) || detailHasFreeSlot.value);
});
/** 多时段日程：仍有可提交时段时，其余时段可单独打卡（锁粒度为时段而非整日程） */
const detailHasFreeSlot = computed(() => {
  const d = detail.value;
  if (!d) return false;
  if (!d.slots?.length) return true;
  const pendingIds = new Set(
    (d.changeRequests ?? [])
      .filter((r) => r.status === "open")
      .flatMap((r) => r.events ?? [])
      .filter((e) => e.getActive === null && e.active && e.scheduleSlotId)
      .map((e) => e.scheduleSlotId)
  );
  return d.slots.some((s) => !s.rewardIssuedAt && !s.punishIssuedAt && !pendingIds.has(s.id));
});

function attachmentUrl(id: string, download = false) {
  return orgApi.scheduleAttachmentUrl(id, download);
}

function slotLabel(s: TimeSlot) {
  return s.startTime && s.endTime ? `${s.name}（${s.startTime}~${s.endTime}）` : s.name;
}

onMounted(() => {
  load();
  systemApi.uploadLimits().then((d) => Object.assign(upLimits, d)).catch(() => {});
});
</script>

<template>
  <div class="my-schedule">
    <template v-if="bound">
      <div class="toolbar">
        <el-select v-model="query.status" placeholder="状态" clearable style="width: 120px" @change="applyFilter">
          <el-option label="进行中" value="pending" />
          <el-option label="已完成" value="done" />
          <el-option label="未完成" value="failed" />
        </el-select>
        <el-checkbox v-model="query.expired" @change="applyFilter">仅已过期</el-checkbox>
        <el-input v-model="query.q" placeholder="搜索标题/内容" clearable style="width: 180px" @keyup.enter="applyFilter" @clear="applyFilter" />
        <div class="toolbar-space" />
        <el-button :icon="Refresh" @click="load" />
      </div>

      <el-table :data="list" v-loading="loading" border stripe>
        <el-table-column label="标题" min-width="200" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="row-title" @click="openDetail(row)">{{ row.title }}</span>
            <div v-if="row.content" class="row-sub">{{ row.content }}</div>
          </template>
        </el-table-column>
        <el-table-column label="时段" min-width="140">
          <template #default="{ row }">
            <template v-if="(row.slots ?? []).length > 1">
              <el-tag v-for="s in row.slots" :key="s.id" size="small" effect="plain" style="margin: 1px 4px 1px 0">{{ s.timeSlot?.name ?? s.timeSlotId }}</el-tag>
            </template>
            <span v-else class="td-muted">{{ row.timeSlot?.name ?? "-" }}</span>
          </template>
        </el-table-column>
        <el-table-column label="创建时间" width="165">
          <template #default="{ row }"><span class="td-muted">{{ fmtTime(row.createdAt) }}</span></template>
        </el-table-column>
        <el-table-column label="完成奖励" width="150">
          <template #default="{ row }">
            <el-tag v-if="row.pointTemplate" size="small" effect="plain" type="success">{{ row.pointTemplate.name }}（{{ row.pointTemplate.point }}分）</el-tag>
            <span v-else class="td-muted">-</span>
          </template>
        </el-table-column>
        <el-table-column label="过期时间" width="200">
          <template #default="{ row }">
            <span v-if="row.expireTime" :class="isExpired(row) ? 'expired-text' : 'td-muted'">
              {{ fmtTime(row.expireTime) }}
              <el-tag v-if="isExpired(row)" size="small" type="danger" effect="light" style="margin-left: 4px">已过期</el-tag>
              <span v-else class="left-hint">{{ expireLeft(row) }}</span>
            </span>
            <span v-else class="td-muted">-</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tooltip v-if="row.status === 'pending' && row.openRejected" content="你的申请已被驳回，可修改后重新提交" placement="top">
              <el-tag type="danger" effect="plain">被驳回</el-tag>
            </el-tooltip>
            <el-tooltip v-else-if="row.status === 'pending' && row.openAwaiting" content="你提交的申请正在等待管理者审核" placement="top">
              <el-tag type="warning" effect="light">待审核</el-tag>
            </el-tooltip>
            <el-tag v-else :type="statusMap[row.status]?.type ?? 'info'" effect="light">{{ statusMap[row.status]?.label ?? row.status }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="170" fixed="right">
          <template #default="{ row }">
            <el-button size="small" type="primary" plain :icon="View" @click="openDetail(row)">详情</el-button>
            <el-tooltip v-if="row.active && row.status === 'pending' && row.openAwaiting && !rowHasFreeSlot(row)" content="已有待审核的申请，请等待审核结果" placement="top">
              <el-button size="small" type="success" :icon="Plus" disabled>申请</el-button>
            </el-tooltip>
            <el-button v-else-if="row.active && row.status === 'pending'" size="small" type="success" :icon="Plus" @click="openSubmit(row)">申请</el-button>
          </template>
        </el-table-column>
      </el-table>

      <div class="pager">
        <el-pagination
          layout="total, prev, pager, next"
          :total="total"
          :page-size="query.pageSize"
          v-model:current-page="query.page"
          @current-change="load"
        />
      </div>
    </template>
    <el-empty v-else description="未绑定该组织的成员账号，暂无日程" />

    <!-- 提交申请 -->
    <el-dialog v-model="submitVisible" :title="`提交申请 - ${submitRow?.title ?? ''}`" width="520px" destroy-on-close>
      <el-form label-width="90px">
        <el-form-item label="主张" required>
          <el-radio-group v-model="submitForm.targetType">
            <el-radio-button value="done">已完成</el-radio-button>
            <el-radio-button value="failed">未完成</el-radio-button>
          </el-radio-group>
        </el-form-item>
        <el-form-item v-if="submitSlotChoices.length" label="时段" required>
          <el-select v-model="submitForm.scheduleSlotId" placeholder="选择本次申请对应的时段" style="width: 100%">
            <el-option
              v-for="s in submitSlotChoices"
              :key="s.id"
              :label="`${s.timeSlot?.name ?? s.timeSlotId}${slotIssuedText(s)}`"
              :value="s.id"
              :disabled="slotLocked(s)"
            />
          </el-select>
          <div class="field-hint">每个时段的奖励/负奖励各限发放一次；已发放或审核中的时段不可重复提交，其他时段可单独打卡</div>
        </el-form-item>
        <el-form-item label="标题">
          <el-input v-model="submitForm.title" maxlength="100" placeholder="一句话说明（选填）" />
        </el-form-item>
        <el-form-item label="说明">
          <el-input v-model="submitForm.content" type="textarea" :rows="3" maxlength="2000" placeholder="详细说明（选填）" />
        </el-form-item>
        <el-form-item v-if="submitForm.targetType === 'done' && submitRow?.pointTemplate" label="期望分值">
          <el-input-number
            v-if="!submitPointLocked"
            v-model="submitForm.point"
            :min="submitPointBounds.min"
            :max="submitPointBounds.max"
            placeholder="留空按模板分值"
          />
          <div class="field-hint">
            <template v-if="submitPointLocked">模板「{{ submitRow.pointTemplate.name }}」为固定分模板（{{ submitRow.pointTemplate.point }} 分），无需填写期望分值</template>
            <template v-else>
              留空按「{{ submitRow.pointTemplate.name }}」的 {{ submitRow.pointTemplate.point }} 分发放，期望需在 {{ submitPointBounds.min ?? "无下限" }}~{{ submitPointBounds.max ?? "无上限" }} 分内，实际以审核为准
            </template>
          </div>
        </el-form-item>
        <el-form-item label="附件">
          <el-upload v-model:file-list="fileList" :auto-upload="false" :limit="upLimits.maxCount" multiple :on-change="onFileChange" :on-exceed="() => ElMessage.warning(`最多 ${upLimits.maxCount} 个附件`)" :disabled="submitting">
            <el-button>选择附件</el-button>
            <template #tip>
              <div class="field-hint">任意类型，单个 ≤ {{ upLimits.maxSizeMb }}MB，最多 {{ upLimits.maxCount }} 个；选择后提交时自动上传并逐个显示进度</div>
            </template>
          </el-upload>
          <!-- 逐文件上传进度（微信式：字节级，传完定格“已上传”） -->
          <div v-if="uploadItems.length" class="up-list">
            <div v-for="(it, i) in uploadItems" :key="i" class="up-row">
              <span class="up-name" :title="it.name">{{ it.name }}</span>
              <span v-if="it.status === 'uploading'" class="up-pct">{{ fmtKb(it.loaded) }} / {{ fmtKb(it.total) }}</span>
              <span v-else-if="it.status === 'done'" class="up-done">✓ 已上传</span>
              <span v-else class="up-fail">✗ 上传失败</span>
            </div>
          </div>
          <div v-if="uploadingCount > 0" class="field-hint">上传中，已完成 {{ uploadingCount }}/{{ uploadItems.length }}…</div>
          <div v-else-if="submitting && uploadItems.length && uploadItems.every((i) => i.status === 'done')" class="field-hint up-submitting"><el-icon class="is-loading"><Loading /></el-icon> 附件已全部上传，正在提交申请…</div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="submitVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="submitRequest">提交申请</el-button>
      </template>
    </el-dialog>

    <!-- 详情抽屉 -->
    <el-drawer v-model="detailVisible" :title="detail?.title ?? '日程详情'" size="520px">
      <div v-loading="detailLoading">
        <template v-if="detail">
          <el-descriptions :column="1" border size="small">
            <el-descriptions-item label="状态">
              <el-tag :type="statusMap[detail.status]?.type ?? 'info'" effect="light">{{ statusMap[detail.status]?.label ?? detail.status }}</el-tag>
              <el-tag v-if="isExpired(detail)" size="small" type="danger" effect="light" style="margin-left: 6px">已过期</el-tag>
            </el-descriptions-item>
            <el-descriptions-item label="内容"><span :class="detail.content ? '' : 'td-muted'">{{ detail.content || "（无）" }}</span></el-descriptions-item>
            <el-descriptions-item label="时段">
              <template v-if="(detail.slots ?? []).length > 1">
                <el-tag
                  v-for="s in detail.slots"
                  :key="s.id"
                  size="small"
                  :type="s.rewardIssuedAt ? 'success' : s.punishIssuedAt ? 'danger' : 'info'"
                  effect="plain"
                  style="margin-right: 4px"
                >{{ s.timeSlot?.name ?? s.timeSlotId }}{{ s.rewardIssuedAt ? " ✓奖" : "" }}{{ s.punishIssuedAt ? " ✗负" : "" }}</el-tag>
              </template>
              <template v-else>{{ detail.timeSlot ? slotLabel(detail.timeSlot as TimeSlot) : "-" }}</template>
            </el-descriptions-item>
            <el-descriptions-item label="完成奖励">{{ detail.pointTemplate ? `${detail.pointTemplate.name}（${detail.pointTemplate.point}分）` : "-" }}</el-descriptions-item>
            <el-descriptions-item label="过期时间">{{ fmtTime(detail.expireTime) }}</el-descriptions-item>
            <el-descriptions-item label="创建时间">{{ fmtTime(detail.createdAt) }}</el-descriptions-item>
          </el-descriptions>

          <div class="detail-actions" v-if="canSubmit">
            <el-button type="success" :icon="Plus" @click="openSubmit(detail)">提交完成/失败申请</el-button>
          </div>
          <el-alert
            v-else-if="detail.status === 'pending' && hasPendingSubmit(detail.changeRequests)"
            type="warning" :closable="false" show-icon style="margin-top: 12px"
            title="已有待审核的申请，请等待审核结果"
          />

          <div class="section-title" v-if="detail.changeRequests?.length">我的申请</div>
          <div v-for="cr in detail.changeRequests" :key="cr.id" class="my-cr">
            <div class="my-cr-head">
              <el-tag size="small" :type="cr.status === 'open' ? 'warning' : 'info'" effect="light">{{ cr.status === 'open' ? '审核中' : '已结束' }}</el-tag>
              <span class="my-cr-time">{{ fmtTime(cr.createdAt) }}</span>
            </div>
            <div v-for="ev in cr.events" :key="ev.id" class="my-cr-ev">
              <div class="my-cr-line">
                <el-tag size="small" :type="ev.getActive === 'done' ? 'success' : ev.getActive === 'failed' ? 'danger' : 'warning'" effect="plain">
                  {{ ev.getActive === 'done' ? '已通过' : ev.getActive === 'failed' ? '已驳回' : '待审核' }}
                </el-tag>
                <span>{{ ev.putActive === 'done' ? '完成申请' : '失败申请' }}</span>
                <span v-if="ev.scheduleSlot?.timeSlot?.name" class="my-cr-slot">（{{ ev.scheduleSlot.timeSlot.name }}）</span>
              </div>
              <div v-if="ev.title" class="my-cr-title">{{ ev.title }}</div>
              <div v-if="ev.content" class="my-cr-content">{{ ev.content }}</div>
              <div v-if="ev.attachments?.length" class="my-cr-atts">
                <a v-for="a in ev.attachments" :key="a.id" :href="attachmentUrl(a.id)" target="_blank" class="att-link">📎 {{ a.fileName }}</a>
              </div>
            </div>
          </div>

          <div class="section-title">变更记录</div>
          <el-timeline style="padding-left: 4px">
            <el-timeline-item
              v-for="(ev, idx) in detailEventsDesc"
              :key="ev.id"
              :timestamp="`${fmtTime(ev.createdAt)} · ${ev.operatorName ?? '系统'}${ev.operatorUserId ? ' #' + ev.operatorUserId.slice(-6) : ''}`"
              :type="ev.type === 'create' ? 'primary' : ev.type === 'status' ? (ev.status === 'done' ? 'success' : ev.status === 'failed' ? 'danger' : 'warning') : 'info'"
            >
              <div class="ev-head">
                <el-tag size="small" effect="plain">{{ eventTypeMap[ev.type] ?? ev.type }}</el-tag>
                <el-tag v-if="ev.type === 'status'" size="small" :type="ev.status === 'done' ? 'success' : ev.status === 'failed' ? 'danger' : 'info'" effect="light">
                  {{ evStatusLabels[ev.status] ?? ev.status }}
                </el-tag>
              </div>
              <!-- 创建/定时生成：初始配置 -->
              <div v-if="ev.type === 'create' || ev.type === 'task'" class="ev-diff">
                <div v-for="c in scheduleEventInitial(ev)" :key="c.label" class="ev-diff-row">
                  <span class="ev-diff-label">{{ c.label }}</span><span>{{ c.to }}</span>
                </div>
              </div>
              <!-- 修改：与前一条事件的字段级差异 -->
              <template v-else-if="ev.type === 'edit'">
                <div v-if="scheduleEventChanges(ev, prevEventOf(idx)).length" class="ev-diff">
                  <div v-for="c in scheduleEventChanges(ev, prevEventOf(idx))" :key="c.label" class="ev-diff-row">
                    <span class="ev-diff-label">{{ c.label }}</span>
                    <span class="ev-diff-from">{{ c.from }}</span>
                    <span class="ev-diff-arrow">→</span>
                    <span>{{ c.to }}</span>
                  </div>
                </div>
                <div v-else class="td-muted">无实质字段变动</div>
              </template>
              <!-- 状态变更：审核备注 -->
              <div v-else-if="ev.statusNote" class="ev-body">{{ ev.statusNote }}</div>
            </el-timeline-item>
          </el-timeline>

          <div class="section-title">我的申请（{{ detail.changeRequests.length }}）</div>
          <el-empty v-if="!detail.changeRequests.length" description="暂无申请" :image-size="60" />
          <div v-for="req in detail.changeRequests" :key="req.id" class="req-card">
            <div class="req-head">
              <el-tag :type="req.status === 'open' ? 'warning' : 'info'" size="small" effect="light">
                {{ req.status === "open" ? "受理中" : "已关闭" }}
              </el-tag>
              <span class="td-muted">{{ fmtTime(req.createdAt) }}</span>
            </div>
            <div v-for="ev in req.events" :key="ev.id" class="req-event">
              <div class="req-event-main">
                <el-tag size="small" :type="ev.getActive === 'done' ? 'success' : ev.getActive === 'failed' ? 'danger' : ev.getActive === 'close' ? 'info' : 'warning'" effect="light">
                  {{ ev.getActive === null ? "待审核" : ev.getActive === "done" ? "已通过" : ev.getActive === "failed" ? "已驳回" : "已关闭" }}
                </el-tag>
                <span>主张「{{ ev.putActive === "done" ? "完成" : "失败" }}」</span>
                <span v-if="ev.point != null && ev.submitterUserId !== ev.reviewerUserId" class="td-muted">期望 {{ ev.point }} 分</span>
                <span v-if="ev.issuedPoint != null" class="td-muted">
                  {{ ev.submitterUserId === ev.reviewerUserId ? "发放" : "实发" }} {{ ev.issuedPoint }} 分
                </span>
              </div>
              <div v-if="ev.title || ev.content" class="req-event-body">{{ ev.title }}<template v-if="ev.content">：{{ ev.content }}</template></div>
              <div v-if="ev.reviewContent" class="req-event-review">审核备注：{{ ev.reviewContent }}</div>
              <div class="req-event-meta td-muted">{{ fmtTime(ev.createdAt) }} · {{ ev.submitterName ?? "-" }}</div>
              <div v-if="ev.attachments?.length" class="req-att">
                <a v-for="a in ev.attachments" :key="a.id" :href="attachmentUrl(a.id)" target="_blank" class="att-link">📎 {{ a.fileName }}</a>
              </div>
            </div>
          </div>
        </template>
      </div>
    </el-drawer>
  </div>
</template>

<style scoped>
.my-schedule { display: flex; flex-direction: column; gap: 12px; }
.toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.toolbar-space { flex: 1; }
.pager { display: flex; justify-content: flex-end; }
.td-muted { color: var(--el-text-color-secondary); font-size: 12px; }
.row-title { cursor: pointer; color: var(--el-color-primary); font-weight: 500; }
.row-sub { color: var(--el-text-color-secondary); font-size: 12px; margin-top: 2px; max-width: 360px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.expired-text { color: var(--el-color-danger); font-size: 12px; }
.left-hint { margin-left: 6px; color: var(--el-text-color-secondary); }
.field-hint { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.4; margin-top: 2px; }
.detail-actions { margin-top: 12px; }
.my-cr { margin: 0 0 12px; padding: 10px 12px; border: 1px solid var(--el-border-color-lighter); border-radius: 6px; }
.my-cr-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.my-cr-time { font-size: 12px; color: var(--el-text-color-secondary); }
.my-cr-ev { padding: 6px 0; border-top: 1px dashed var(--el-border-color-lighter); }
.my-cr-head + .my-cr-ev { border-top: none; }
.my-cr-line { display: flex; align-items: center; gap: 6px; font-size: 13px; }
.my-cr-slot { color: var(--el-text-color-secondary); font-size: 12px; }
.my-cr-title { font-size: 13px; font-weight: 600; margin-top: 4px; }
.my-cr-content { font-size: 12px; color: var(--el-text-color-regular); margin-top: 2px; white-space: pre-wrap; word-break: break-word; }
.my-cr-atts { margin-top: 6px; display: flex; flex-wrap: wrap; gap: 8px; }
.att-link { font-size: 12px; color: var(--el-color-primary); text-decoration: none; }
.att-link:hover { text-decoration: underline; }
.up-list { width: 100%; margin-top: 6px; display: flex; flex-direction: column; gap: 4px; }
.up-row { display: flex; align-items: center; gap: 8px; font-size: 12px; line-height: 1.6; }
.up-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--el-text-color-regular); }
.up-pct { color: var(--el-text-color-secondary); flex-shrink: 0; font-variant-numeric: tabular-nums; }
.up-done { color: var(--el-color-success); flex-shrink: 0; }
.up-fail { color: var(--el-color-danger); flex-shrink: 0; }
.up-submitting { color: var(--el-color-primary); display: flex; align-items: center; gap: 4px; }
.section-title { font-weight: 600; margin: 18px 0 10px; font-size: 14px; }
.ev-head { display: flex; align-items: center; gap: 6px; }
.ev-status { font-size: 12px; color: var(--el-text-color-secondary); }
.ev-body { font-size: 13px; margin-top: 2px; }
.ev-diff { margin-top: 4px; font-size: 12px; }
.ev-diff-row { display: flex; align-items: baseline; gap: 6px; line-height: 1.9; }
.ev-diff-label { color: var(--el-text-color-secondary); flex: 0 0 56px; }
.ev-diff-from { color: var(--el-text-color-secondary); text-decoration: line-through; word-break: break-all; }
.ev-diff-arrow { color: var(--el-text-color-placeholder); }
.ev-diff-row span:last-child { word-break: break-all; }
.req-card { border: 1px solid var(--el-border-color-lighter); border-radius: 6px; padding: 10px; margin-bottom: 10px; }
.req-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.req-event { border-top: 1px dashed var(--el-border-color-lighter); padding: 8px 0; }
.req-event-main { display: flex; align-items: center; gap: 8px; font-size: 13px; }
.req-event-body { font-size: 13px; margin-top: 4px; }
.req-event-review { font-size: 12px; color: var(--el-color-success); margin-top: 2px; }
.req-event-meta { font-size: 12px; margin-top: 2px; }
.req-att { margin-top: 4px; display: flex; flex-direction: column; gap: 2px; }
.att-link { font-size: 12px; color: var(--el-color-primary); text-decoration: none; }
.att-link:hover { text-decoration: underline; }
</style>
