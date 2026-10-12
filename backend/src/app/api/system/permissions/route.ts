import { requireUser, hasRole, ROLES } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import {
  SYSTEM_PERMISSIONS,
  ORG_PERMISSIONS,
  MEMBER_PERMISSIONS,
  SYSTEM_PERM_TEMPLATES,
  ORG_PERM_TEMPLATES,
} from "@/lib/permissions";

/**
 * RBAC 权限目录：
 * - superadmin：全量（system/org/member + 模板）
 * - admin：组织/成员目录 + 组织授权模板（无系统级；消费方：组织用户/成员权限编辑）
 * - 普通用户：403
 */
export async function GET() {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const isSuper = hasRole(auth.user.prems, ROLES.superadmin);
    if (!isSuper && !hasRole(auth.user.prems, ROLES.admin)) return fail("无权查看权限目录", 403);

    return ok({
      system: isSuper ? SYSTEM_PERMISSIONS : [],
      org: ORG_PERMISSIONS,
      /** 成员级权限白名单（授予对象：绑定账号的组织成员） */
      member: MEMBER_PERMISSIONS,
      templates: isSuper
        ? { system: SYSTEM_PERM_TEMPLATES, org: ORG_PERM_TEMPLATES }
        : { system: [], org: ORG_PERM_TEMPLATES },
    });
  } catch (e) {
    return handleError(e, "system/permissions");
  }
}
