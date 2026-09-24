<script setup lang="ts">
import { onMounted, reactive, ref, type Ref } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { Plus, Edit, Delete, View } from "@element-plus/icons-vue";
import { alertApi, systemApi, type Alert, type AlertAttachment, type AlertReadStats } from "@/api";

/**
 * 系统公告管理（admin+）
 * 注意：后端 GET /alert 为公开接口，仅返回启用中的公告，
 * 因此提供「编辑 / 删除」，不提供停用开关（停用后无法再取回该记录）。
 */
const list = ref<Alert[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 20;
const loading = ref(false);

const createVisible = ref(false);
const form = reactive({ content: "", isPopup: false });
const createFiles = ref<never[]>([]);
/** 新上传的附件是否公开（免登录可下载） */
const createPublic = ref(true);
const submitting = ref(false);

const editVisible = ref(false);
const editing = ref<Alert | null>(null);
const editForm = reactive({ content: "", isPopup: false });
/** 已存在的附件（编辑时可移除） */
const editAttachments = ref<AlertAttachment[]>([]);
/** 新增附件 */
const editFiles = ref<never[]>([]);
/** 新上传附件是否公开 */
const editPublic = ref(false);
const saving = ref(false);

/* 附件上传限制（与积分/日程附件同一套系统设置） */
const upLimits = reactive({ maxSizeMb: 5, maxCount: 5 });
systemApi.uploadLimits().then((d) => Object.assign(upLimits, d)).catch(() => {});

/** el-upload on-change：单文件超限即时移除 */
function onFileChange(file: { raw?: File }, list: Ref<never[]>) {
  if (file.raw && file.raw.size > upLimits.maxSizeMb * 1024 * 1024) {
    ElMessage.warning(`附件「${file.raw.name}」超过 ${upLimits.maxSizeMb}MB 限制`);
    list.value = list.value.filter((f: never) => (f as { uid?: number }).uid !== (file as { uid?: number }).uid) as never;
  }
}
function rawFiles(list: Ref<never[]>): File[] {
  return (list.value as unknown as { raw?: File }[]).map((f) => f.raw).filter((f): f is File => !!f);
}
function fmtSize(n: number) {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.ceil(n / 1024)}KB`;
}

async function load() {
  loading.value = true;
  try {
    const data = await alertApi.list({ page: page.value, pageSize });
    list.value = data.list;
    total.value = data.total;
  } finally {
    loading.value = false;
  }
}

async function create() {
  if (!form.content.trim()) {
    ElMessage.warning("请输入公告内容");
    return;
  }
  const files = rawFiles(createFiles);
  if (files.length > upLimits.maxCount) {
    ElMessage.warning(`附件最多 ${upLimits.maxCount} 个`);
    return;
  }
  submitting.value = true;
  try {
    const alert = await alertApi.create(form.content.trim(), true, form.isPopup);
    if (files.length) {
      try {
        await alertApi.uploadAttachments(alert.id, files, createPublic.value);
      } catch (err) {
        ElMessage.warning(`公告已发布，但附件上传失败：${err instanceof Error ? err.message : "未知错误"}`);
      }
    }
    ElMessage.success("发布成功");
    createVisible.value = false;
    form.content = "";
    form.isPopup = false;
    createFiles.value = [];
    page.value = 1;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "发布失败");
  } finally {
    submitting.value = false;
  }
}

function openEdit(a: Alert) {
  editing.value = a;
  editForm.content = a.content;
  editForm.isPopup = a.isPopup;
  editAttachments.value = [...(a.attachments ?? [])];
  editFiles.value = [];
  editVisible.value = true;
}

async function removeEditAtt(att: AlertAttachment) {
  try {
    await alertApi.removeAttachment(att.id);
    editAttachments.value = editAttachments.value.filter((x) => x.id !== att.id);
    ElMessage.success("附件已删除");
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "删除失败");
  }
}

async function saveEdit() {
  if (!editForm.content.trim()) {
    ElMessage.warning("内容不能为空");
    return;
  }
  if (!editing.value) return;
  const files = rawFiles(editFiles);
  if (editAttachments.value.length + files.length > upLimits.maxCount) {
    ElMessage.warning(`附件最多 ${upLimits.maxCount} 个`);
    return;
  }
  saving.value = true;
  try {
    await alertApi.update(editing.value.id, { content: editForm.content.trim(), isPopup: editForm.isPopup });
    if (files.length) {
      try {
        await alertApi.uploadAttachments(editing.value.id, files, editPublic.value);
      } catch (err) {
        ElMessage.warning(`内容已保存，但附件上传失败：${err instanceof Error ? err.message : "未知错误"}`);
      }
    }
    ElMessage.success("已保存");
    editVisible.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "保存失败");
  } finally {
    saving.value = false;
  }
}

async function remove(a: Alert) {
  try {
    await ElMessageBox.confirm("确定删除该公告吗？删除后不可恢复。", "删除公告", {
      type: "warning",
      confirmButtonText: "确定删除",
      cancelButtonText: "取消",
    });
  } catch {
    return;
  }
  try {
    await alertApi.remove(a.id);
    ElMessage.success("已删除");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "删除失败");
  }
}

function fmtTime(d: string) {
  return new Date(d).toLocaleString("zh-CN", { hour12: false });
}

/* 批量选择与删除 */
const selectedIds = ref<string[]>([]);
function toggleSelect(id: string, checked: boolean) {
  selectedIds.value = checked ? [...selectedIds.value, id] : selectedIds.value.filter((x) => x !== id);
}
async function batchRemove() {
  const count = selectedIds.value.length;
  if (!count) return;
  try {
    await ElMessageBox.confirm(`确定删除选中的 ${count} 条公告吗？删除后不可恢复。`, "批量删除公告", {
      type: "warning",
      confirmButtonText: "确定删除",
      cancelButtonText: "取消",
    });
  } catch {
    return;
  }
  let success = 0;
  let failed = 0;
  for (const id of [...selectedIds.value]) {
    try {
      await alertApi.remove(id);
      success++;
    } catch {
      failed++;
    }
  }
  selectedIds.value = [];
  load();
  if (failed) ElMessage.warning(`批量完成：成功 ${success} 条，失败 ${failed} 条`);
  else ElMessage.success(`已删除 ${success} 条公告`);
}

onMounted(load);

/* ---------- 已读统计（完整记录：应读/已读/未读名单） ---------- */
const readsVisible = ref(false);
const readsLoading = ref(false);
const readsData = ref<AlertReadStats | null>(null);
async function openReads(a: Alert) {
  readsVisible.value = true;
  readsLoading.value = true;
  readsData.value = null;
  try {
    readsData.value = await alertApi.reads(a.id);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "获取已读统计失败");
    readsVisible.value = false;
  } finally {
    readsLoading.value = false;
  }
}
</script>

<template>
  <div class="page">
    <div class="page-header">
      <div>
        <h2 class="title">系统公告</h2>
        <p class="subtitle">向全体用户展示的公告，登录页与首页均可见，当前 {{ total }} 条</p>
      </div>
      <div class="actions">
        <el-button type="danger" plain :disabled="!selectedIds.length" @click="batchRemove">
          批量删除（{{ selectedIds.length }}）
        </el-button>
        <el-button type="primary" :icon="Plus" @click="createVisible = true">发布公告</el-button>
      </div>
    </div>

    <div class="page-card">
      <el-empty v-if="!list.length && !loading" description="暂无公告" :image-size="100" />

      <div v-else v-loading="loading" class="alert-list">
        <div v-for="a in list" :key="a.id" class="alert-item">
          <el-checkbox
            :model-value="selectedIds.includes(a.id)"
            class="alert-check"
            @change="(v: boolean | string | number) => toggleSelect(a.id, !!v)"
          />
          <div class="alert-body">
            <p class="alert-content"><el-tag v-if="a.isPopup" type="warning" size="small" class="popup-tag">弹窗</el-tag>{{ a.content }}</p>
            <div v-if="a.attachments?.length" class="alert-atts">
              <a v-for="att in a.attachments" :key="att.id" :href="alertApi.attachmentUrl(att.id)" target="_blank" class="att-link">
                {{ att.isPublic ? '📎' : '🔒' }} {{ att.fileName }}<span v-if="!att.isPublic" class="att-lock">（不公开）</span><span v-if="att.fileSize" class="att-size">（{{ fmtSize(att.fileSize) }}）</span>
              </a>
            </div>
            <p class="alert-time">{{ fmtTime(a.createdAt) }} 发布</p>
          </div>
          <div class="alert-actions">
            <el-button size="small" :icon="View" @click="openReads(a)">已读</el-button>
            <el-button size="small" :icon="Edit" @click="openEdit(a)">编辑</el-button>
            <el-button size="small" type="danger" plain :icon="Delete" @click="remove(a)">删除</el-button>
          </div>
        </div>
      </div>

      <div class="pager" v-if="total > pageSize">
        <el-pagination
          layout="total, prev, pager, next"
          :total="total"
          :page-size="pageSize"
          v-model:current-page="page"
          @current-change="load"
        />
      </div>
    </div>

    <!-- 发布 -->
    <el-dialog v-model="createVisible" title="发布公告" width="520px" @closed="((form.content = ''), (createFiles = []))">
      <el-input
        v-model="form.content"
        type="textarea"
        :rows="5"
        placeholder="请输入公告内容"
        maxlength="500"
        show-word-limit
      />
      <el-checkbox v-model="form.isPopup" class="popup-check">弹窗公告（成员进入时弹窗展示，关闭后记录已读）</el-checkbox>
      <div class="form-label">附件（选填）</div>
      <el-upload v-model:file-list="createFiles" :auto-upload="false" :limit="upLimits.maxCount" multiple :on-change="(f) => onFileChange(f, createFiles)" :on-exceed="() => ElMessage.warning(`最多 ${upLimits.maxCount} 个附件`)">
        <el-button>选择附件</el-button>
        <template #tip>
          <div class="field-hint">任意类型，单个 ≤ {{ upLimits.maxSizeMb }}MB，最多 {{ upLimits.maxCount }} 个</div>
          <el-checkbox v-model="createPublic" class="public-check">公开附件（未登录也可下载）</el-checkbox>
        </template>
      </el-upload>
      <template #footer>
        <el-button @click="createVisible = false">取消</el-button>
        <el-button type="primary" :loading="submitting" @click="create">发布</el-button>
      </template>
    </el-dialog>

    <!-- 编辑 -->
    <el-dialog v-model="editVisible" title="编辑公告" width="520px">
      <el-input v-model="editForm.content" type="textarea" :rows="5" maxlength="500" show-word-limit />
      <el-checkbox v-model="editForm.isPopup" class="popup-check">弹窗公告（成员进入时弹窗展示，关闭后记录已读）</el-checkbox>
      <template v-if="editAttachments.length">
        <div class="form-label">已有附件</div>
        <div v-for="att in editAttachments" :key="att.id" class="edit-att-row">
          <a :href="alertApi.attachmentUrl(att.id)" target="_blank" class="att-link">{{ att.isPublic ? '📎' : '🔒' }} {{ att.fileName }}<span v-if="!att.isPublic" class="att-lock">（不公开）</span><span v-if="att.fileSize" class="att-size">（{{ fmtSize(att.fileSize) }}）</span></a>
          <el-button size="small" type="danger" plain @click="removeEditAtt(att)">移除</el-button>
        </div>
      </template>
      <div class="form-label">新增附件（选填）</div>
      <el-upload v-model:file-list="editFiles" :auto-upload="false" :limit="upLimits.maxCount" multiple :on-change="(f) => onFileChange(f, editFiles)" :on-exceed="() => ElMessage.warning(`最多 ${upLimits.maxCount} 个附件`)">
        <el-button>选择附件</el-button>
        <template #tip>
          <div class="field-hint">任意类型，单个 ≤ {{ upLimits.maxSizeMb }}MB，总计最多 {{ upLimits.maxCount }} 个</div>
          <el-checkbox v-model="editPublic" class="public-check">公开新增附件（未登录也可下载）</el-checkbox>
        </template>
      </el-upload>
      <template #footer>
        <el-button @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="saveEdit">保存</el-button>
      </template>
    </el-dialog>

    <!-- 已读统计 -->
    <el-dialog v-model="readsVisible" title="已读统计" width="600px">
      <div v-loading="readsLoading" style="min-height: 120px">
        <template v-if="readsData">
          <div class="reads-summary">
            <span>应读 <b>{{ readsData.total }}</b></span>
            <span class="ok">已读 <b>{{ readsData.readCount }}</b></span>
            <span class="warn">未读 <b>{{ readsData.unreadCount }}</b></span>
          </div>
          <div class="form-label">已读名单（{{ readsData.read.length }}）</div>
          <el-table :data="readsData.read" size="small" max-height="220">
            <el-table-column prop="name" label="姓名" width="130" show-overflow-tooltip />
            <el-table-column prop="email" label="邮箱" show-overflow-tooltip />
            <el-table-column label="已读时间" width="170">
              <template #default="{ row }">{{ fmtTime(row.readAt) }}</template>
            </el-table-column>
          </el-table>
          <div class="form-label">未读名单（{{ readsData.unread.length }}）</div>
          <el-table :data="readsData.unread" size="small" max-height="220">
            <el-table-column prop="name" label="姓名" width="130" show-overflow-tooltip />
            <el-table-column prop="email" label="邮箱" show-overflow-tooltip />
          </el-table>
        </template>
      </div>
      <template #footer>
        <el-button @click="readsVisible = false">关闭</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.alert-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.alert-item {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid #eef0f5;
  border-radius: 10px;
  transition: border-color 0.15s;
}
.alert-check {
  margin-top: 2px;
  flex-shrink: 0;
}
.alert-item:hover {
  border-color: var(--el-color-primary-light-7);
}
.alert-body {
  min-width: 0;
  flex: 1;
}
.alert-content {
  margin: 0;
  font-size: 14px;
  line-height: 1.6;
  color: var(--app-text-primary);
  white-space: pre-wrap;
  word-break: break-word;
}
.alert-time {
  margin: 6px 0 0;
  font-size: 12px;
  color: var(--app-text-muted);
}
.alert-atts {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin-top: 6px;
}
.att-link {
  font-size: 12px;
  color: var(--el-color-primary);
  text-decoration: none;
}
.att-link:hover {
  text-decoration: underline;
}
.att-size {
  color: var(--app-text-muted);
  font-size: 11px;
}
.att-lock {
  color: #d97706;
  font-size: 11px;
}
.public-check {
  margin-top: 6px;
  height: auto;
}
.form-label {
  font-size: 13px;
  color: var(--app-text-regular, #606266);
  margin: 14px 0 8px;
  font-weight: 500;
}
.edit-att-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 0;
  border-bottom: 1px dashed #f0f0f0;
}
.edit-att-row:last-child {
  border-bottom: none;
}
.field-hint {
  font-size: 12px;
  color: var(--app-text-muted);
  line-height: 1.5;
}
.alert-actions {
  flex-shrink: 0;
}
.reads-summary {
  display: flex;
  gap: 18px;
  font-size: 13px;
  color: #606266;
  margin-bottom: 4px;
}
.reads-summary b {
  font-size: 16px;
  color: #303133;
}
.reads-summary .ok b {
  color: #67c23a;
}
.reads-summary .warn b {
  color: #e6a23c;
}
</style>
