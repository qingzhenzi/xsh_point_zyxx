<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { ElMessage } from "element-plus";
import { Plus, Delete, Lock, Collection } from "@element-plus/icons-vue";
import { systemApi } from "@/api";
import { useAuthStore } from "@/stores/auth";

const auth = useAuthStore();
const activeTab = ref("cfg");

interface CfgRow {
  key: string;
  value: string;
  /** 新增未保存的行 */
  isNew?: boolean;
}

const configList = ref<CfgRow[]>([]);
const cfgList = ref<CfgRow[]>([]);
const loading = ref(false);
/* 记录已保存过的 key，用于本地去重展示 */
const savedConfigKeys = reactive(new Set<string>());
const savedCfgKeys = reactive(new Set<string>());

async function loadConfig() {
  loading.value = true;
  try {
    const map = await systemApi.getConfig();
    configList.value = Object.entries(map)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => ({ key, value }));
    Object.keys(map).forEach((k) => savedConfigKeys.add(k));
  } finally {
    loading.value = false;
  }
}

async function loadCfg() {
  loading.value = true;
  try {
    const map = await systemApi.getCfg();
    cfgList.value = Object.entries(map)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => ({ key, value }));
    Object.keys(map).forEach((k) => savedCfgKeys.add(k));
  } finally {
    loading.value = false;
  }
}

function addRow(target: "config" | "cfg") {
  const arr = target === "config" ? configList : cfgList;
  // 检查是否已有空白行
  if (arr.value.some((r) => !r.key.trim() && r.isNew)) {
    ElMessage.warning("请先填写上一个新增配置项");
    return;
  }
  arr.value.push({ key: "", value: "", isNew: true });
}

/** 仅移除本地未保存的新行（后端无删除接口，已保存项不支持删除） */
function removeRow(target: "config" | "cfg", index: number) {
  const arr = target === "config" ? configList : cfgList;
  const row = arr.value[index];
  if (row.isNew) {
    arr.value.splice(index, 1);
  } else {
    ElMessage.info("已保存的配置项不支持删除，可修改其值覆盖");
  }
}

async function saveRow(target: "config" | "cfg", row: CfgRow, index: number) {
  const key = row.key.trim();
  if (!key) {
    ElMessage.warning("配置 key 不能为空");
    return;
  }
  const saved = target === "config" ? savedConfigKeys : savedCfgKeys;
  // 同列表内 key 去重
  const arr = target === "config" ? configList : cfgList;
  const dupIndex = arr.value.findIndex((r, i) => i !== index && r.key.trim() === key);
  if (dupIndex >= 0) {
    ElMessage.warning(`配置 key「${key}」在列表中重复`);
    return;
  }
  try {
    if (target === "config") await systemApi.setConfig(key, row.value);
    else await systemApi.setCfg(key, row.value);
    row.key = key;
    row.isNew = false;
    saved.add(key);
    ElMessage.success(`已保存「${key}」`);
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "保存失败");
  }
}

onMounted(() => {
  loadCfg();
  if (auth.isSuperadmin) loadConfig();
});
</script>

<template>
  <div class="page">
    <div class="page-header">
      <div>
        <h2 class="title">系统配置</h2>
        <p class="subtitle">公共配置面向站点展示；系统配置为邮件 / altcha / 审计 IP 打码（audit_ip_mask_org=1 时组织端 IP 部分隐藏）等参数</p>
      </div>
    </div>

    <div class="page-card">
      <el-tabs v-model="activeTab">
        <!-- 公共配置 -->
        <el-tab-pane name="cfg">
          <template #label>
            <span class="tab-label"><el-icon><Collection /></el-icon> 公共配置</span>
          </template>
          <el-alert
            type="info"
            :closable="false"
            show-icon
            title="站点名称、默认展示组织等公开读取的键值配置。读取公开；写入需 admin 及以上。"
            style="margin-bottom: 16px"
          />
          <div class="toolbar">
            <el-button size="small" :icon="Plus" @click="addRow('cfg')">新增配置项</el-button>
          </div>
          <el-table :data="cfgList" v-loading="loading" stripe>
            <el-table-column label="Key" width="260">
              <template #default="{ row }">
                <el-input v-model="row.key" :disabled="!row.isNew" placeholder="配置键名" />
              </template>
            </el-table-column>
            <el-table-column label="Value">
              <template #default="{ row }">
                <el-input v-model="row.value" placeholder="配置值（JSON 字符串）" />
              </template>
            </el-table-column>
            <el-table-column label="操作" width="170">
              <template #default="{ $index, row }">
                <el-button size="small" type="primary" :disabled="!auth.hasRole('admin')" @click="saveRow('cfg', row, $index)">
                  保存
                </el-button>
                <el-button
                  v-if="row.isNew"
                  size="small"
                  type="danger"
                  plain
                  :icon="Delete"
                  @click="removeRow('cfg', $index)"
                />
              </template>
            </el-table-column>
          </el-table>
        </el-tab-pane>

        <!-- 系统配置 -->
        <el-tab-pane v-if="auth.isSuperadmin" name="config">
          <template #label>
            <span class="tab-label"><el-icon><Lock /></el-icon> 系统配置</span>
          </template>
          <el-alert
            type="warning"
            :closable="false"
            show-icon
            title="邮件 SMTP、altcha 密钥等敏感配置，仅超级管理员可见。值为 JSON 字符串。"
            style="margin-bottom: 16px"
          />
          <div class="toolbar">
            <el-button size="small" :icon="Plus" @click="addRow('config')">新增配置项</el-button>
          </div>
          <el-table :data="configList" v-loading="loading" stripe>
            <el-table-column label="Key" width="260">
              <template #default="{ row }">
                <el-input v-model="row.key" :disabled="!row.isNew" placeholder="配置键名" />
              </template>
            </el-table-column>
            <el-table-column label="Value">
              <template #default="{ row }">
                <el-input v-model="row.value" type="password" show-password placeholder="配置值" />
              </template>
            </el-table-column>
            <el-table-column label="操作" width="170">
              <template #default="{ $index, row }">
                <el-button size="small" type="primary" @click="saveRow('config', row, $index)">保存</el-button>
                <el-button
                  v-if="row.isNew"
                  size="small"
                  type="danger"
                  plain
                  :icon="Delete"
                  @click="removeRow('config', $index)"
                />
              </template>
            </el-table-column>
          </el-table>
        </el-tab-pane>
      </el-tabs>
    </div>
  </div>
</template>

<style scoped>
.tab-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
</style>
