import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { authApi, type User } from "@/api";
import { ApiError } from "@/api/http";

/** 本地身份缓存：弱网/离线启动时先用上次登录的用户身份渲染，避免被误判为“已退出登录” */
const USER_CACHE_KEY = "auth:user";

function readCachedUser(): User | null {
  try {
    const raw = localStorage.getItem(USER_CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as User;
  } catch {
    return null;
  }
}

function writeCachedUser(u: User | null) {
  try {
    if (u) localStorage.setItem(USER_CACHE_KEY, JSON.stringify(u));
    else localStorage.removeItem(USER_CACHE_KEY);
  } catch {
    /* localStorage 不可用（隐私模式等）时忽略缓存 */
  }
}

const RANK = { user: 1, admin: 2, superadmin: 3 } as const;
export type Role = keyof typeof RANK;

export const ROLE_TEXT: Record<Role, string> = {
  superadmin: "超级管理员",
  admin: "管理员",
  user: "普通用户",
};

export const useAuthStore = defineStore("auth", () => {
  /** 启动先用本地缓存身份（若上次登录过），随后由 user/info 校验覆盖 */
  const user = ref<User | null>(readCachedUser());
  const loaded = ref(false);
  /** true = 本次 user/info 未成功校验（离线/弱网/服务端异常），当前身份来自本地缓存 */
  const stale = ref(false);

  const isAdmin = computed(() => hasRole("admin"));
  const isSuperadmin = computed(() => hasRole("superadmin"));

  async function fetchInfo(): Promise<User | null> {
    try {
      const u = await authApi.info();
      user.value = u;
      stale.value = false;
      writeCachedUser(u);
      return u;
    } catch (e) {
      const status = e instanceof ApiError ? e.status : (e as { status?: number } | null)?.status;
      if (status === 401) {
        // 明确的未登录/会话失效：清掉本地身份缓存，交给路由守卫跳登录
        user.value = null;
        stale.value = false;
        writeCachedUser(null);
        return null;
      }
      // 离线 / 弱网 / 超时 / 5xx：不能当作“已退出登录”
      user.value = user.value ?? readCachedUser();
      stale.value = !!user.value;
      return user.value;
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
    stale.value = false;
    writeCachedUser(null);
    // PWA：Service Worker 的 API 缓存键只有 URL，换账号/登出时必须清掉，防止读到上一个用户的数据
    try {
      navigator.serviceWorker?.controller?.postMessage({ type: "CLEAR_API_CACHE" });
    } catch {
      /* 非浏览器 / 无 SW */
    }
  }

  return { user, loaded, stale, isAdmin, isSuperadmin, fetchInfo, hasRole, hasPerm, canManageUsers, canCreateOrg, canManageUser, clear };
});
