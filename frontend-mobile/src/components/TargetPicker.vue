<script setup lang="ts">
/**
 * 移动端目标多选池（对齐桌面 MemberPoolSelect 能力）：
 * - 成员：远程搜索多选
 * - 组：schedule 模式 = 选组立即展开为固定成员；task 模式 = 组作为动态节点（执行时展开）
 * - 覆盖模板：点已选 tag 弹底部面板，可为该成员/组节点配置 工作/奖励/失败 模板（留空跟随全局）
 */
import { ref, watch } from "vue";
import { showConfirmDialog, showToast } from "vant";
import { orgApi, type PointTemplate, type WorkTemplate } from "@/api";
import HighlightText from "@app/components/HighlightText.vue";

export interface PoolItem {
  key: string;
  kind: "member" | "group";
  orgMemberId?: string | null;
  groupId?: string | null;
  name: string;
  sourceGroup?: string | null;
  overrides?: { workTemplateId?: string | null; pointTemplateId?: string | null; failPointTemplateId?: string | null } | null;
}

const props = withDefaults(
  defineProps<{
    orgId: string;
    /** schedule = 组展开为成员；task = 组作为动态节点 */
    mode?: "schedule" | "task";
    works?: WorkTemplate[];
    templates?: PointTemplate[];
  }>(),
  { mode: "schedule", works: () => [], templates: () => [] }
);

const pool = defineModel<PoolItem[]>({ default: () => [] });

type PickMember = { id: string; name: string; description?: string | null };
interface PickerGroup { id: string; name: string; members: { id: string; name: string }[] }

const show = ref(false);
const q = ref("");
const searching = ref(false);
const members = ref<PickMember[]>([]);
const groups = ref<PickerGroup[]>([]);
const pickMode = ref<"member" | "group">("member");

async function loadGroups() {
  try {
    if (props.mode === "schedule") {
      // 日程模式走日程专用目标接口：仅需日程权限（listGroups 要求 group.manage，日程管理员会 403）
      const data = await orgApi.scheduleTargets(props.orgId, { kind: "group", page: 1, pageSize: 200 });
      groups.value = data.list.map((g) => ({ id: g.id, name: g.name, members: g.members ?? [] }));
    } else {
      const data = await orgApi.listGroups(props.orgId, { page: 1, pageSize: 200, active: true });
      groups.value = data.list.map((g) => ({
        id: g.id,
        name: g.name,
        members: (g.groupMembers ?? []).map((m) => ({ id: m.orgMemberId, name: m.orgMember?.name ?? "" })).filter((m) => m.name),
      }));
    }
  } catch {
    groups.value = [];
  }
}

let timer: ReturnType<typeof setTimeout> | undefined;
let memberSeq = 0;
function searchMembers(kw: string) {
  clearTimeout(timer);
  const seq = ++memberSeq;
  timer = setTimeout(async () => {
    searching.value = true;
    try {
      if (props.mode === "schedule") {
        // 同上：日程模式下用专用接口搜成员，避免 manage/user 403
        const data = await orgApi.scheduleTargets(props.orgId, { kind: "member", page: 1, pageSize: 30, ...(kw ? { q: kw } : {}) });
        if (seq !== memberSeq) return;
        members.value = data.list;
      } else {
        const data = await orgApi.listUsers(props.orgId, { page: 1, pageSize: 30, active: true, q: kw || undefined });
        if (seq !== memberSeq) return;
        members.value = data.list.map((m) => ({ id: m.id, name: m.name, description: m.description }));
      }
    } catch {
      if (seq === memberSeq) members.value = [];
    } finally {
      if (seq === memberSeq) searching.value = false;
    }
  }, 300);
}

watch(show, (v) => {
  if (v) {
    loadGroups();
    searchMembers("");
  }
});
watch(q, (v) => searchMembers(v));

/* ---------- 选择逻辑 ---------- */
const hasMember = (id: string) => pool.value.some((p) => p.kind === "member" && p.orgMemberId === id);
const hasGroup = (id: string) => pool.value.some((p) => p.kind === "group" && p.groupId === id);

function toggleMember(m: PickMember) {
  if (hasMember(m.id)) {
    pool.value = pool.value.filter((p) => !(p.kind === "member" && p.orgMemberId === m.id));
    return;
  }
  pool.value = [...pool.value, { key: `member:${m.id}`, kind: "member", orgMemberId: m.id, name: m.name, overrides: null }];
  navigator.vibrate?.(8);
}

function toggleGroup(g: PickerGroup) {
  const gm = g.members;
  if (props.mode === "task") {
    pool.value = hasGroup(g.id)
      ? pool.value.filter((p) => !(p.kind === "group" && p.groupId === g.id))
      : [...pool.value, { key: `group:${g.id}`, kind: "group", groupId: g.id, name: g.name, overrides: null }];
    navigator.vibrate?.(8);
    return;
  }
  // schedule：组内成员展开加入池
  const inside = gm.filter((x) => x.name);
  if (!inside.length) {
    showToast(`「${g.name}」暂无成员`);
    return;
  }
  const items: PoolItem[] = inside.map((x) => ({
    key: `member:${x.id}`,
    kind: "member" as const,
    orgMemberId: x.id,
    name: x.name,
    sourceGroup: g.name,
    overrides: null,
  }));
  const merged = [...pool.value];
  let added = 0;
  for (const it of items) {
    if (!merged.some((p) => p.kind === "member" && p.orgMemberId === it.orgMemberId)) {
      merged.push(it);
      added++;
    }
  }
  pool.value = merged;
  showToast(added ? `已从「${g.name}」加入 ${added} 名成员` : "成员已在池中");
  navigator.vibrate?.(10);
}

function removeItem(item: PoolItem) {
  pool.value = pool.value.filter((p) => p.key !== item.key);
}

function clearAll() {
  if (!pool.value.length) return;
  showConfirmDialog({ title: "清空目标", message: "确定清空已选的全部目标？" })
    .then(() => (pool.value = []))
    .catch(() => {});
}

/* ---------- 覆盖模板编辑 ---------- */
const editing = ref<PoolItem | null>(null);
const overrideForm = ref<{ workTemplateId: string; pointTemplateId: string; failPointTemplateId: string }>({ workTemplateId: "", pointTemplateId: "", failPointTemplateId: "" });
const ovOpen = ref<"" | "workTemplateId" | "pointTemplateId" | "failPointTemplateId">("");

function openOverride(item: PoolItem) {
  editing.value = item;
  ovOpen.value = "";
  overrideForm.value = {
    workTemplateId: item.overrides?.workTemplateId ?? "",
    pointTemplateId: item.overrides?.pointTemplateId ?? "",
    failPointTemplateId: item.overrides?.failPointTemplateId ?? "",
  };
}

const overrideDirty = () => Object.values(overrideForm.value).some((v) => v !== "");

function setOv(field: typeof ovOpen.value, value: string) {
  overrideForm.value = { ...overrideForm.value, [field]: value };
  ovOpen.value = "";
}

const tplName = (id?: string | null) => props.templates.find((t) => t.id === id)?.name ?? "";
const workName = (id?: string | null) => props.works.find((w) => w.id === id)?.name ?? "";

function saveOverride() {
  const item = editing.value;
  if (!item) return;
  pool.value = pool.value.map((p) =>
    p.key === item.key ? { ...p, overrides: overrideDirty() ? { ...overrideForm.value } : null } : p
  );
  editing.value = null;
  navigator.vibrate?.(10);
}

function openPicker() {
  show.value = true;
}

defineExpose({ openPicker });
</script>

<template>
  <!-- 已选区（触发入口） -->
  <div class="pool-box" @click="openPicker">
    <template v-if="pool.length">
      <div
        v-for="p in pool"
        :key="p.key"
        class="pool-tag"
        :class="{ grouped: !!p.sourceGroup, 'group-node': p.kind === 'group', 'has-ov': !!p.overrides }"
        @click.stop="openOverride(p)"
      >
        {{ p.name }}<template v-if="p.kind === 'group'">（动态）</template>
        <span v-if="p.sourceGroup" class="tag-src">@{{ p.sourceGroup }}</span>
        <van-icon name="close" class="tag-x" @click.stop="removeItem(p)" />
      </div>
      <van-tag plain type="primary" size="large" class="add-tag">+ 添加</van-tag>
    </template>
    <span v-else class="pool-empty">点击选择目标成员 / 分组</span>
  </div>

  <!-- 选择面板 -->
  <van-popup v-model:show="show" position="bottom" round :style="{ height: '80vh' }">
    <div class="picker-head">
      <span class="picker-title">选择目标</span>
      <span class="picker-count">已选 {{ pool.length }}</span>
      <van-button size="small" plain round @click="clearAll">清空</van-button>
    </div>
    <van-tabs v-model:active="pickMode" shrink>
      <van-tab title="成员">
        <van-search v-model="q" placeholder="搜索成员姓名" />
        <div class="picker-list">
          <div v-for="m in members" :key="m.id" class="pick-row" @click="toggleMember(m)">
            <van-icon :name="hasMember(m.id) ? 'checked' : 'circle'" :color="hasMember(m.id) ? '#1989fa' : '#c8c9cc'" size="20" />
            <span class="pick-name"><HighlightText :text="m.name" :query="q" /></span>
            <span v-if="m.description" class="pick-desc"><HighlightText :text="m.description" :query="q" /></span>
          </div>
          <van-empty v-if="!searching && !members.length" :description="q ? `没有找到「${q}」` : '无成员'" :image-size="50" />
        </div>
      </van-tab>
      <van-tab :title="mode === 'task' ? '分组（动态）' : '分组（展开）'">
        <div class="picker-list">
          <div v-for="g in groups" :key="g.id" class="pick-row" @click="toggleGroup(g)">
            <van-icon :name="hasGroup(g.id) ? 'checked' : 'label-o'" :color="hasGroup(g.id) ? '#1989fa' : '#ee9c01'" size="20" />
            <span class="pick-name">{{ g.name }}</span>
            <span class="pick-desc">{{ g.members.length }} 人</span>
          </div>
          <van-empty v-if="!groups.length" description="无分组" :image-size="50" />
        </div>
      </van-tab>
    </van-tabs>
    <div class="picker-foot safe-bottom">
      <van-button block round type="primary" @click="show = false">完成（{{ pool.length }}）</van-button>
    </div>
  </van-popup>

  <!-- 覆盖模板 -->
  <van-popup :show="!!editing" position="bottom" round @update:show="(v: boolean) => !v && (editing = null)">
    <div class="picker-head">
      <span class="picker-title">覆盖模板 · {{ editing?.name }}</span>
    </div>
    <div class="ov-body">
      <div class="ov-hint">留空 = 跟随日程/任务的全局模板；点行展开选项</div>
      <div class="ov-field" @click="ovOpen = ovOpen === 'workTemplateId' ? '' : 'workTemplateId'">
        <span>工作模板</span><b>{{ workName(overrideForm.workTemplateId) || "跟随全局" }}</b>
      </div>
      <div v-if="ovOpen === 'workTemplateId'" class="ov-opts">
        <span class="ov-opt" :class="{ on: !overrideForm.workTemplateId }" @click="setOv('workTemplateId', '')">跟随全局</span>
        <span v-for="w in works" :key="w.id" class="ov-opt" :class="{ on: overrideForm.workTemplateId === w.id }" @click="setOv('workTemplateId', w.id)">{{ w.name }}</span>
      </div>
      <div class="ov-field" @click="ovOpen = ovOpen === 'pointTemplateId' ? '' : 'pointTemplateId'">
        <span>奖励模板</span><b>{{ tplName(overrideForm.pointTemplateId) || "跟随全局" }}</b>
      </div>
      <div v-if="ovOpen === 'pointTemplateId'" class="ov-opts">
        <span class="ov-opt" :class="{ on: !overrideForm.pointTemplateId }" @click="setOv('pointTemplateId', '')">跟随全局</span>
        <span v-for="t in templates" :key="t.id" class="ov-opt" :class="{ on: overrideForm.pointTemplateId === t.id }" @click="setOv('pointTemplateId', t.id)">{{ t.name }}</span>
      </div>
      <div class="ov-field" @click="ovOpen = ovOpen === 'failPointTemplateId' ? '' : 'failPointTemplateId'">
        <span>失败模板</span><b>{{ tplName(overrideForm.failPointTemplateId) || "跟随全局" }}</b>
      </div>
      <div v-if="ovOpen === 'failPointTemplateId'" class="ov-opts">
        <span class="ov-opt" :class="{ on: !overrideForm.failPointTemplateId }" @click="setOv('failPointTemplateId', '')">跟随全局</span>
        <span v-for="t in templates" :key="t.id" class="ov-opt" :class="{ on: overrideForm.failPointTemplateId === t.id }" @click="setOv('failPointTemplateId', t.id)">{{ t.name }}</span>
      </div>
    </div>
    <div class="picker-foot safe-bottom">
      <van-button block round :disabled="!overrideDirty()" @click="overrideForm = { workTemplateId: '', pointTemplateId: '', failPointTemplateId: '' }">全部跟随</van-button>
      <van-button block round type="primary" @click="saveOverride">保存</van-button>
    </div>
  </van-popup>
</template>

<style scoped>
.pool-box { min-height: 46px; border: 1px dashed #dcdee0; border-radius: 8px; padding: 7px; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; cursor: pointer; background: #fff; }
.pool-empty { font-size: 13px; color: #c8c9cc; padding: 4px; }
.pool-tag { display: inline-flex; align-items: center; gap: 3px; font-size: 13px; padding: 5px 10px; border-radius: 14px; background: #e8f3ff; color: #1989fa; }
.pool-tag.grouped { background: #fff7e6; color: #b26a00; }
.pool-tag.group-node { background: #e6f9ec; color: #07c160; }
.pool-tag.has-ov { box-shadow: 0 0 0 1.5px #ee9c01 inset; }
.tag-src { font-size: 11px; opacity: 0.75; }
.tag-x { font-size: 12px; opacity: 0.7; }
.add-tag { cursor: pointer; }
.picker-head { display: flex; align-items: center; gap: 10px; padding: 14px 16px 8px; }
.picker-title { font-weight: 600; color: #323233; flex: 1; }
.picker-count { font-size: 12px; color: #1989fa; }
.picker-list { height: 46vh; overflow-y: auto; padding: 4px 0; }
.pick-row { display: flex; align-items: center; gap: 10px; padding: 11px 18px; font-size: 15px; }
.pick-row:active { background: #f2f3f5; }
.pick-name { color: #323233; }
.pick-desc { margin-left: auto; font-size: 12px; color: #c8c9cc; max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.picker-foot { display: flex; gap: 10px; padding: 10px 16px calc(12px + max(var(--app-kb), var(--safe-bottom))); }
.ov-body { padding-bottom: 6px; }
.ov-hint { font-size: 12px; color: #969799; padding: 0 16px 8px; }
.ov-field { display: flex; justify-content: space-between; padding: 12px 16px; font-size: 14px; color: #323233; border-top: 1px solid #f2f3f5; }
.ov-field b { font-weight: 500; color: #646566; }
.ov-opts { display: flex; flex-wrap: wrap; gap: 8px; padding: 8px 16px 12px; background: #f7f8fa; }
.ov-opt { padding: 6px 12px; border-radius: 14px; background: #fff; border: 1px solid #ebedf0; font-size: 13px; color: #323233; }
.ov-opt.on { border-color: #1989fa; color: #1989fa; background: #e8f3ff; }
</style>
