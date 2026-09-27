<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from "element-plus";
import { Plus, Search } from "@element-plus/icons-vue";
import { userApi, type User } from "@/api";
import { useAuthStore, ROLE_TEXT, type Role } from "@/stores/auth";

const auth = useAuthStore();

const list = ref<User[]>([]);
const total = ref(0);
const loading = ref(false);
const query = reactive({ page: 1, pageSize: 20, q: "", prems: "", active: "" });
const PREMS_OPTS = [
  { value: "", label: "全部角色" },
  { value: "superadmin", label: "超级管理员" },
  { value: "admin", label: "管理员" },
  { value: "user", label: "普通用户" },
];
const ACTIVE_OPTS = [
  { value: "", label: "全部状态" },
  { value: "1", label: "启用" },
  { value: "0", label: "停用" },
];

/* 新建 / 编辑 */
const dialogVisible = ref(false);
const dialogMode = ref<"create" | "edit">("create");
const editingId = ref("");
const formRef = ref<FormInstance>();
const form = reactive({
  name: "",
  email: "",
  password: "",
  phone: "",
  description: "",
  prems: "user" as "superadmin" | "admin" | "user",
  active: true,
});

const formRules = computed<FormRules>(() => ({
  name: [{ required: true, message: "请输入姓名", trigger: "blur" }],
  email: [
    { required: true, message: "请输入邮箱", trigger: "blur" },
    { type: "email", message: "邮箱格式不正确", trigger: "blur" },
  ],
  password:
    dialogMode.value === "create"
      ? [
          { required: true, message: "请输入密码", trigger: "blur" },
          { min: 6, message: "密码至少 6 位", trigger: "blur" },
        ]
      : [{ min: 6, message: "密码至少 6 位", trigger: "blur" }],
}));

/** 当前用户可分配的角色（后端：admin 只能创建/设置 user） */
const assignableRoles = computed(() => {
  const all: Array<{ label: string; value: Role }> = [
    { label: "普通用户", value: "user" },
    { label: "管理员", value: "admin" },
    { label: "超级管理员", value: "superadmin" },
  ];
  return auth.isSuperadmin ? all : all.filter((r) => r.value === "user");
});

async function load() {
  loading.value = true;
  try {
    const data = await userApi.list({ ...query, q: query.q.trim() || undefined, prems: query.prems || undefined, active: query.active || undefined });
    list.value = data.list;
    total.value = data.total;
  } finally {
    loading.value = false;
  }
}

function search() {
  query.page = 1;
  load();
}

function openCreate() {
  dialogMode.value = "create";
  editingId.value = "";
  Object.assign(form, {
    name: "",
    email: "",
    password: "",
    phone: "",
    description: "",
    prems: assignableRoles.value[0].value,
    active: true,
  });
  dialogVisible.value = true;
}

function openEdit(u: User) {
  dialogMode.value = "edit";
  editingId.value = u.id;
  Object.assign(form, {
    name: u.name,
    email: u.email,
    password: "",
    phone: u.phone ?? "",
    description: u.description ?? "",
    prems: u.prems,
    active: u.active,
  });
  dialogVisible.value = true;
}

async function save() {
  const valid = await formRef.value?.validate().catch(() => false);
  if (!valid) return;
  try {
    if (dialogMode.value === "create") {
      await userApi.create({
        name: form.name.trim(),
        email: form.email.trim(),
        password: form.password,
        phone: form.phone.trim() || undefined,
        description: form.description.trim() || undefined,
        prems: form.prems,
        active: form.active,
      });
      ElMessage.success("创建成功");
    } else {
      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        email: form.email.trim(),
        phone: form.phone.trim() || null,
        description: form.description.trim() || null,
        prems: form.prems,
        active: form.active,
      };
      if (form.password) payload.password = form.password;
      await userApi.update(editingId.value, payload);
      ElMessage.success("更新成功");
    }
    dialogVisible.value = false;
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  }
}

async function toggleActive(u: User) {
  try {
    await userApi.update(u.id, { active: !u.active });
    ElMessage.success(u.active ? "已停用" : "已启用");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "操作失败");
  }
}

async function remove(u: User) {
  if (u.id === auth.user?.id) {
    ElMessage.warning("不能删除自己");
    return;
  }
  try {
    await ElMessageBox.confirm(
      `确定删除用户「${u.name}」(${u.email}）吗？删除后不可恢复。`,
      "删除用户",
      { type: "warning", confirmButtonText: "确定删除", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  try {
    await userApi.remove(u.id);
    ElMessage.success("已删除");
    load();
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : "删除失败");
  }
}

function fmtDate(d: string) {
  return new Date(d).toLocaleDateString("zh-CN");
}

onMounted(load);
</script>

<template>
  <div class="page">
    <div class="page-header">
      <div>
        <h2 class="title">用户管理</h2>
        <p class="subtitle">系统账号共 {{ total }} 个</p>
      </div>
      <div class="actions">
        <el-button type="primary" :icon="Plus" @click="openCreate">新建用户</el-button>
      </div>
    </div>

    <div class="page-card">
      <div class="toolbar">
        <el-input
          v-model="query.q"
          placeholder="搜索姓名 / 邮箱 / 手机（回车确认）"
          :prefix-icon="Search"
          clearable
          style="width: 280px"
          @keyup.enter="search"
          @clear="search"
        />
        <el-select v-model="query.prems" style="width: 140px" @change="search">
          <el-option v-for="o in PREMS_OPTS" :key="o.value" :value="o.value" :label="o.label" />
        </el-select>
        <el-select v-model="query.active" style="width: 120px" @change="search">
          <el-option v-for="o in ACTIVE_OPTS" :key="o.value" :value="o.value" :label="o.label" />
        </el-select>
        <el-button @click="search">查询</el-button>
      </div>

      <el-table :data="list" v-loading="loading" stripe>
        <el-table-column prop="name" label="姓名" min-width="110" />
        <el-table-column prop="email" label="邮箱" min-width="190" />
        <el-table-column prop="phone" label="手机" min-width="120">
          <template #default="{ row }">
            <span class="td-muted">{{ row.phone || "-" }}</span>
          </template>
        </el-table-column>
        <el-table-column label="角色" width="110">
          <template #default="{ row }">
            <el-tag
              :type="row.prems === 'superadmin' ? 'danger' : row.prems === 'admin' ? 'warning' : 'info'"
              effect="light"
              size="small"
            >
              {{ ROLE_TEXT[row.prems as Role] ?? row.prems }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="80">
          <template #default="{ row }">
            <el-tag :type="row.active ? 'success' : 'info'" size="small" effect="light">
              {{ row.active ? "启用" : "停用" }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="创建时间" width="110">
          <template #default="{ row }">
            <span class="td-muted">{{ fmtDate(row.createdAt) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="230" fixed="right">
          <template #default="{ row }">
            <el-tooltip
              v-if="!auth.canManageUser(row)"
              content="无法操作同级或更高级用户"
              placement="top"
            >
              <span>
                <el-button size="small" disabled>编辑</el-button>
              </span>
            </el-tooltip>
            <el-button v-else size="small" @click="openEdit(row)">编辑</el-button>

            <el-tooltip v-if="!auth.canManageUser(row)" content="无法操作同级或更高级用户" placement="top">
              <span>
                <el-button size="small" type="danger" plain disabled>删除</el-button>
              </span>
            </el-tooltip>
            <el-button v-else size="small" type="danger" plain @click="remove(row)">删除</el-button>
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
    </div>

    <!-- 新建 / 编辑用户 -->
    <el-dialog
      v-model="dialogVisible"
      :title="dialogMode === 'create' ? '新建用户' : '编辑用户'"
      width="480px"
      @closed="formRef?.resetFields()"
    >
      <el-form ref="formRef" :model="form" :rules="formRules" label-width="80px" @submit.prevent="save">
        <el-form-item label="姓名" prop="name">
          <el-input v-model="form.name" maxlength="30" />
        </el-form-item>
        <el-form-item label="邮箱" prop="email">
          <el-input v-model="form.email" placeholder="登录用邮箱（修改后需用新邮箱登录）" />
        </el-form-item>
        <el-form-item label="密码" prop="password">
          <el-input
            v-model="form.password"
            type="password"
            show-password
            :placeholder="dialogMode === 'edit' ? '留空则不修改' : '至少 6 位'"
          />
        </el-form-item>
        <el-form-item label="手机">
          <el-input v-model="form.phone" maxlength="20" />
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="form.description" type="textarea" :rows="2" maxlength="200" />
        </el-form-item>
        <el-form-item label="角色">
          <el-select v-model="form.prems" :disabled="!auth.isSuperadmin">
            <el-option v-for="r in assignableRoles" :key="r.value" :label="r.label" :value="r.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="启用">
          <el-switch v-model="form.active" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" @click="save">保存</el-button>
      </template>
    </el-dialog>
  </div>
</template>
