import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { authApi, type User } from "@/api";

const RANK = { user: 1, admin: 2, superadmin: 3 } as const;
export type Role = keyof typeof RANK;

export const ROLE_TEXT: Record<Role, string> = {
  superadmin: "超级管理员",
  admin: "管理员",
  user: "普通用户",
};

export const useAuthStore = defineStore("auth", () => {
  const user = ref<User | null>(null);
  const loaded = ref(false);

  const isAdmin = computed(() => hasRole("admin"));
  const isSuperadmin = computed(() => hasRole("superadmin"));

  async function fetchInfo(): Promise<User | null> {
    try {
      user.value = await authApi.info();
      return user.value;
    } catch {
      user.value = null;
      return null;
    } finally {
      loaded.value = true;
    }
  }

  function hasRole(required: Role): boolean {
    if (!user.value) return false;
    return (RANK[user.value.prems] ?? 0) >= RANK[required];
  }

  /** 系统权限点判定（镜像后端 userHasPerm：superadmin 天然全有；permissions 兼容 JSON 串/数组两形态） */
  function hasPerm(perm: string): boolean {
    if (!user.value) return false;
    if (user.value.prems === "superadmin") return true;
    try {
      const perms =
        typeof user.value.permissions === "string" ? (JSON.parse(user.value.permissions) as string[]) : user.value.permissions;
      return Array.isArray(perms) && perms.includes(perm);
    } catch {
      return false;
    }
  }

  /** 可管理系统用户（镜像后端 requireAccess("user.manage", "admin")：admin 角色 ∥ user.manage 权限点） */
  const canManageUsers = computed(() => hasRole("admin") || hasPerm("user.manage"));

  /** 可创建组织（镜像后端 requireAccess("org.create", "admin")：admin 角色 ∥ org.create 权限点） */
  const canCreateOrg = computed(() => hasRole("admin") || hasPerm("org.create"));

  /** 是否可管理目标用户（后端规则的前端镜像：超管账号不可被任何管理操作；其余不能操作同级或更高级） */
  function canManageUser(target: { prems: string }): boolean {
    if (!user.value) return false;
    if (target.prems === "superadmin") return false;
    if (user.value.prems === "superadmin") return true;
    return RANK[target.prems as Role] !== undefined && RANK[target.prems as Role] < RANK[user.value.prems];
  }

  function clear() {
    user.value = null;
  }

  return { user, loaded, isAdmin, isSuperadmin, fetchInfo, hasRole, hasPerm, canManageUsers, canCreateOrg, canManageUser, clear };
});
