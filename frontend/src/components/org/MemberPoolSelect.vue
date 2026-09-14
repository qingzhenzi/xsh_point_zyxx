<script setup lang="ts">
import { onMounted, reactive, ref } from "vue";
import { ElMessage } from "element-plus";
import { Setting } from "@element-plus/icons-vue";
import { orgApi, type GroupPreset, type OrgMember } from "@/api";

/**
 * 组织成员多选池：一个框内多个成员 tag（可叉掉）。
 * - 选组 → 组内成员批量入池（expand 模式，日程用；tag 按来源组着色）
 * - 选组 → 组作为动态节点入池（dynamic 模式，任务用；执行时展开组内启用成员）
 * - 每个成员 tag 可单独覆盖模板（工作/完成奖励/失败触发），留空 = 跟随全局
 */
export interface PoolItem {
  key: string;
  kind: "member" | "group";
  orgMemberId?: string;
  groupId?: string;
  name: string;
  /** expand 模式：成员来源组名（着色 + 角标） */
  sourceGroup?: string;
  /** 逐成员模板覆盖（空 = 跟随全局） */
  overrides?: { workTemplateId?: string; pointTemplateId?: string; failPointTemplateId?: string };
}

const props = withDefaults(
  defineProps<{
    orgId: string;
    /** expand = 组展开成成员（日程创建）；dynamic = 组作为动态节点（任务目标） */
    mode?: "expand" | "dynamic";
    placeholder?: string;
    /** 覆盖弹窗下拉选项（不传则不显示覆盖入口） */
    works?: { id: string; name: string }[];
    templates?: { id: string; name: string; point: number }[];
  }>(),
  { mode: "expand", placeholder: "搜索成员或组加入下方名单" }
);

const pool = defineModel<PoolItem[]>({ default: () => [] });

/* ---------- 选项加载 ---------- */
const options = ref<OrgMember[]>([]);
const loading = ref(false);
const allGroups = ref<GroupPreset[]>([]);

async function search(q: string) {
  loading.value = true;
  try {
    const data = await orgApi.listUsers(props.orgId, { q: q || undefined, page: 1, pageSize: 20 });
    options.value = data.list;
  } catch {
    options.value = [];
  } finally {
    loading.value = false;
  }
}

async function loadGroups() {
  try {
    const data = await orgApi.listGroups(props.orgId, { page: 1, pageSize: 200 });
    allGroups.value = (data.list ?? []).filter((g) => g.active !== false);
  } catch {
    allGroups.value = [];
  }
}

onMounted(() => {
  search("");
  loadGroups();
});

/* ---------- 池操作 ---------- */
function hasMember(id: string) {
  return pool.value.some((p) => p.kind === "member" && p.orgMemberId === id);
}
function hasGroup(id: string) {
  return pool.value.some((p) => p.kind === "group" && p.groupId === id);
}

const picked = ref("");
async function addPicked(v: string) {
  if (!v) return;
  const idx = v.indexOf(":");
  const kind = v.slice(0, idx);
  const id = v.slice(idx + 1);
  if (kind === "member") {
    if (hasMember(id)) {
      picked.value = "";
      return;
    }
    const m = options.value.find((o) => o.id === id);
    pool.value = [...pool.value, { key: `member:${id}`, kind: "member", orgMemberId: id, name: m?.name ?? id }];
  } else {
    const g = allGroups.value.find((o) => o.id === id);
    if (props.mode === "dynamic") {
      if (!hasGroup(id)) {
        pool.value = [...pool.value, { key: `group:${id}`, kind: "group", groupId: id, name: g?.name ?? id }];
      }
    } else {
      // 展开：组内成员批量入池（跳过已在池中的），按来源组着色
      const members = g?.groupMembers ?? [];
      if (!members.length) {
        ElMessage.warning(`组「${g?.name ?? id}」内暂无成员`);
        picked.value = "";
        return;
      }
      const add: PoolItem[] = [];
      for (const gm of members) {
        if (!hasMember(gm.orgMemberId) && !add.some((a) => a.orgMemberId === gm.orgMemberId)) {
          add.push({
            key: `member:${gm.orgMemberId}`,
            kind: "member",
            orgMemberId: gm.orgMemberId,
            name: gm.orgMember?.name ?? gm.orgMemberId,
            sourceGroup: g?.name,
          });
        }
      }
      pool.value = [...pool.value, ...add];
    }
  }
  picked.value = "";
}

function remove(item: PoolItem) {
  pool.value = pool.value.filter((p) => p.key !== item.key);
}

/* ---------- 颜色（同来源组同色） ---------- */
const PALETTE = ["primary", "success", "warning", "danger", "info"] as const;
function colorOf(item: PoolItem) {
  const src = item.kind === "group" ? item.name : item.sourceGroup;
  if (!src) return "primary";
  let h = 0;
  for (const c of src) h = (h * 31 + c.charCodeAt(0)) % 997;
  return PALETTE[h % PALETTE.length];
}

/* ---------- 逐成员模板覆盖 ---------- */
const ovVisible = ref(false);
const ovItem = ref<PoolItem | null>(null);
const ovForm = reactive({ workTemplateId: "", pointTemplateId: "", failPointTemplateId: "" });

function openOverride(item: PoolItem) {
  ovItem.value = item;
  ovForm.workTemplateId = item.overrides?.workTemplateId ?? "";
  ovForm.pointTemplateId = item.overrides?.pointTemplateId ?? "";
  ovForm.failPointTemplateId = item.overrides?.failPointTemplateId ?? "";
  ovVisible.value = true;
}

function saveOverride() {
  if (!ovItem.value) return;
  const has = ovForm.workTemplateId || ovForm.pointTemplateId || ovForm.failPointTemplateId;
  pool.value = pool.value.map((p) =>
    p.key === ovItem.value!.key
      ? {
          ...p,
          overrides: has
            ? {
                workTemplateId: ovForm.workTemplateId || undefined,
                pointTemplateId: ovForm.pointTemplateId || undefined,
                failPointTemplateId: ovForm.failPointTemplateId || undefined,
              }
            : undefined,
        }
      : p
  );
  ovVisible.value = false;
}
</script>

<template>
  <div class="pool-box">
    <div v-if="pool.length" class="pool-tags">
      <el-tag
        v-for="item in pool"
        :key="item.key"
        :type="colorOf(item)"
        effect="light"
        closable
        class="pool-tag"
        @close="remove(item)"
      >
        <span v-if="item.kind === 'group'" class="pool-kind">组</span>
        {{ item.name }}
        <el-tooltip v-if="item.kind === 'member' && templates" content="该成员独立模板" placement="top">
          <el-icon class="ov-btn" :class="{ active: !!item.overrides }" @click.stop="openOverride(item)"><Setting /></el-icon>
        </el-tooltip>
      </el-tag>
    </div>
    <el-select
      v-model="picked"
      filterable
      remote
      :remote-method="search"
      :loading="loading"
      :placeholder="props.placeholder"
      style="width: 100%"
      @change="addPicked"
    >
      <el-option-group label="成员">
        <el-option v-for="m in options" :key="m.id" :label="m.name" :value="`member:${m.id}`" :disabled="hasMember(m.id)" />
      </el-option-group>
      <el-option-group :label="props.mode === 'expand' ? '组（展开全部成员）' : '组（执行时动态展开）'">
        <el-option
          v-for="g in allGroups"
          :key="g.id"
          :label="`组：${g.name}`"
          :value="`group:${g.id}`"
          :disabled="props.mode === 'dynamic' && hasGroup(g.id)"
        />
      </el-option-group>
    </el-select>

    <!-- 逐成员模板覆盖 -->
    <el-dialog v-model="ovVisible" :title="`独立模板 - ${ovItem?.name ?? ''}`" width="440px" append-to-body>
      <el-form label-width="90px">
        <el-form-item label="工作模板">
          <el-select v-model="ovForm.workTemplateId" clearable filterable placeholder="留空跟随全局" style="width: 100%">
            <el-option v-for="w in props.works ?? []" :key="w.id" :label="w.name" :value="w.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="完成奖励">
          <el-select v-model="ovForm.pointTemplateId" clearable filterable placeholder="留空跟随全局" style="width: 100%">
            <el-option v-for="t in props.templates ?? []" :key="t.id" :label="`${t.name}（${t.point}分）`" :value="t.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="失败触发">
          <el-select v-model="ovForm.failPointTemplateId" clearable filterable placeholder="留空跟随全局" style="width: 100%">
            <el-option v-for="t in props.templates ?? []" :key="t.id" :label="`${t.name}（${t.point}分）`" :value="t.id" />
          </el-select>
        </el-form-item>
      </el-form>
      <div class="ov-hint">仅对该成员生效；留空的项使用表单里选择的全局模板。</div>
      <template #footer>
        <el-button @click="ovVisible = false">取消</el-button>
        <el-button type="primary" @click="saveOverride">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<style scoped>
.pool-box { display: flex; flex-direction: column; gap: 8px; }
.pool-tags { display: flex; flex-wrap: wrap; gap: 6px; }
.pool-tag { display: inline-flex; align-items: center; gap: 4px; }
.pool-kind { font-size: 11px; opacity: 0.75; margin-right: 2px; }
.ov-btn { margin-left: 2px; cursor: pointer; opacity: 0.5; font-size: 13px; }
.ov-btn:hover { opacity: 1; }
.ov-btn.active { opacity: 1; color: var(--el-color-warning); }
.ov-hint { font-size: 12px; color: var(--el-text-color-secondary); }
</style>
