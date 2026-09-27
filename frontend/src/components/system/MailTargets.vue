<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { Delete, Message, Plus, Refresh } from "@element-plus/icons-vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { orgApi, systemApi, type MailTarget } from "@/api";

/**
 * 邮件投递目标管理（可复用）：
 * - 不传 orgId = 系统级（全站默认收件箱，超管）；
 * - 传 orgId = 组织级（组织收件箱，需组织设置管理权）。
 * 订阅类别：backup 定时备份 / report 变动报告 / alert 异常告警；报告模式仅对 report 生效。
 */
const props = defineProps<{ orgId?: string }>();
const isOrg = !!props.orgId;

const list = ref<MailTarget[]>([]);
const loading = ref(false);

async function load() {
  loading.value = true;
  try {
    const data = isOrg ? await orgApi.mailTargetList(props.orgId!) : await systemApi.mailTargetList();
    list.value = data.list;
  } finally {
    loading.value = false;
  }
}

const CATEGORY_LABEL: Record<string, string> = { backup: "定时备份", report: "变动报告", alert: "异常告警" };
const MODE_LABEL: Record<string, string> = { realtime: "实时逐条", digest: "定期摘要", off: "关闭" };

function categoryText(v: string) {
  const parts = v.split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.includes("*")) return "全部";
  return parts.map((p) => CATEGORY_LABEL[p] ?? p).join("、") || "-";
}

/* ---------- 新增/编辑 ---------- */
const dialogVisible = ref(false);
const saving = ref(false);
const editingId = ref<string | null>(null);
const form = reactive({
  email: "",
  label: "",
  catBackup: true,
  catReport: true,
  catAlert: true,
  reportMode: "digest" as "realtime" | "digest" | "off",
  active: true,
});

function openCreate() {
  editingId.value = null;
  Object.assign(form, { email: "", label: "", catBackup: true, catReport: true, catAlert: true, reportMode: "digest", active: true });
  dialogVisible.value = true;
}

function openEdit(row: MailTarget) {
  editingId.value = row.id;
  const parts = row.categories.split(",").map((s) => s.trim());
  Object.assign(form, {
    email: row.email,
    label: row.label ?? "",
    catBackup: parts.includes("*") || parts.includes("backup"),
    catReport: parts.includes("*") || parts.includes("report"),
    catAlert: parts.includes("*") || parts.includes("alert"),
    reportMode: row.reportMode,
    active: row.active,
  });
  dialogVisible.value = true;
}

function buildCategories() {
  const parts: string[] = [];
  if (form.catBackup) parts.push("backup");
  if (form.catReport) parts.push("report");
  if (form.catAlert) parts.push("alert");
  if (parts.length === 3) return "*"; // 全部类别
  return parts.join(",");
}

async function submitForm() {
  const email = form.email.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return ElMessage.warning("请输入有效的邮箱地址");
  const categories = buildCategories();
  if (!categories) return ElMessage.warning("请至少订阅一个类别（定时备份 / 变动报告 / 异常告警）");
  saving.value = true;
  try {
    const payload = { email, label: form.label.trim() || undefined, categories, reportMode: form.reportMode, active: form.active };
    if (editingId.value) {
      if (isOrg) await orgApi.mailTargetUpdate(editingId.value, payload);
      else await systemApi.mailTargetUpdate(editingId.value, payload);
      ElMessage.success("已保存");
    } else {
      if (isOrg) await orgApi.mailTargetCreate({ orgId: props.orgId!, ...payload });
      else await systemApi.mailTargetCreate(payload);
      ElMessage.success("已添加");
    }
    dialogVisible.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "保存失败");
  } finally {
    saving.value = false;
  }
}

async function toggleActive(row: MailTarget) {
  try {
    if (isOrg) await orgApi.mailTargetUpdate(row.id, { active: !row.active });
    else await systemApi.mailTargetUpdate(row.id, { active: !row.active });
    ElMessage.success(row.active ? "已停用" : "已启用");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  }
}

async function removeRow(row: MailTarget) {
  try {
    await ElMessageBox.confirm(`确定删除投递目标「${row.email}」？`, "删除", { type: "warning" });
  } catch {
    return;
  }
  try {
    if (isOrg) await orgApi.mailTargetRemove(row.id);
    else await systemApi.mailTargetRemove(row.id);
    ElMessage.success("已删除");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "删除失败");
  }
}

/* ---------- 测试发送 ---------- */
const testing = ref(false);
async function sendTest() {
  testing.value = true;
  try {
    const r = isOrg ? await orgApi.mailTargetTest(props.orgId) : await systemApi.mailTargetTest("system");
    ElMessage.success(`测试邮件已入队，目标 ${r.queued} 个`);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "发送失败");
  } finally {
    testing.value = false;
  }
}

onMounted(load);
</script>

<template>
  <div class="mail-targets">
    <el-alert
      type="info"
      :closable="false"
      show-icon
      :title="
        isOrg
          ? '组织级收件邮箱：定时备份任务、本组织变动报告将发送到这里配置的邮箱（可多个）。任务收件范围需包含「组织」。'
          : '系统级默认收件邮箱：定时备份任务、全站变动报告将发送到这里配置的邮箱（可多个，无需是系统用户）。'
      "
      style="margin-bottom: 14px"
    />
    <div class="toolbar">
      <el-button type="primary" :icon="Plus" @click="openCreate">添加邮箱</el-button>
      <el-button :icon="Message" :loading="testing" @click="sendTest">发送测试邮件</el-button>
      <div class="toolbar-space" />
      <el-button :icon="Refresh" @click="load" />
    </div>

    <el-table :data="list" v-loading="loading" border stripe>
      <el-table-column prop="email" label="邮箱" min-width="200" show-overflow-tooltip />
      <el-table-column prop="label" label="备注" min-width="120" show-overflow-tooltip>
        <template #default="{ row }">{{ row.label || "—" }}</template>
      </el-table-column>
      <el-table-column label="订阅类别" width="150">
        <template #default="{ row }">
          <el-tag v-if="categoryText(row.categories) === '全部'" type="warning" size="small" effect="plain">全部</el-tag>
          <span v-else class="td-muted">{{ categoryText(row.categories) }}</span>
        </template>
      </el-table-column>
      <el-table-column label="报告模式" width="110">
        <template #default="{ row }">
          <span class="td-muted">{{ row.categories.includes("report") || row.categories.includes("*") ? MODE_LABEL[row.reportMode] : "—" }}</span>
        </template>
      </el-table-column>
      <el-table-column label="状态" width="90">
        <template #default="{ row }">
          <el-tag :type="row.active ? 'success' : 'info'" size="small" effect="light">{{ row.active ? "启用" : "停用" }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="200" fixed="right">
        <template #default="{ row }">
          <el-button size="small" @click="openEdit(row)">编辑</el-button>
          <el-button size="small" :type="row.active ? 'warning' : 'success'" plain @click="toggleActive(row)">
            {{ row.active ? "停用" : "启用" }}
          </el-button>
          <el-button size="small" type="danger" plain :icon="Delete" @click="removeRow(row)" />
        </template>
      </el-table-column>
    </el-table>

    <!-- 新增/编辑 -->
    <el-dialog v-model="dialogVisible" :title="editingId ? '编辑投递目标' : '添加投递目标'" width="520px" destroy-on-close>
      <el-form label-width="96px">
        <el-form-item label="邮箱" required>
          <el-input v-model="form.email" placeholder="接收邮件的邮箱地址" />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="form.label" maxlength="50" placeholder="如：运维组 / 主席团（选填）" />
        </el-form-item>
        <el-form-item label="订阅类别" required>
          <el-checkbox v-model="form.catBackup">定时备份（收到备份任务发出的数据文件）</el-checkbox>
          <el-checkbox v-model="form.catReport">变动报告（接收系统/组织变动记录）</el-checkbox>
          <el-checkbox v-model="form.catAlert">异常告警（定时任务连续失败、每日对账偏差等系统异常）</el-checkbox>
        </el-form-item>
        <el-form-item v-if="form.catReport" label="报告模式">
          <el-radio-group v-model="form.reportMode">
            <el-radio-button value="realtime">实时逐条</el-radio-button>
            <el-radio-button value="digest">定期摘要</el-radio-button>
            <el-radio-button value="off">仅备份</el-radio-button>
          </el-radio-group>
          <div class="field-hint">实时 = 每笔变动单独发一封；摘要 = 按系统设置的时间间隔汇总一封</div>
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="form.active" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="submitForm">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.toolbar { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; flex-wrap: wrap; }
.toolbar-space { flex: 1; }
.td-muted { color: var(--el-text-color-secondary); font-size: 12px; }
.field-hint { color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.4; margin-top: 4px; width: 100%; }
</style>
