import { requireAccess } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import {
  SYSTEM_PERMISSIONS,
  ORG_PERMISSIONS,
  MEMBER_PERMISSIONS,
  SYSTEM_PERM_TEMPLATES,
  ORG_PERM_TEMPLATES,
} from "@/lib/permissions";

/**
 * RBAC 权限目录（登录即可读，无敏感信息）：
 * - system：系统级权限定义（授予对象：用户，superadmin 忽略）
 * - org：组织级权限定义（授予对象：组织成员，owner/superadmin 忽略）
 * - templates：默认授权模板（系统/组织各一组）
 */
export async function GET() {
  try {
    // 权限目录仅超管可见（消费方：用户权限编辑/目录查看，均 super-only）
    const auth = await requireAccess("system.config", "superadmin", "无权查看权限目录");
    if (!auth.ok) return fail(auth.error, auth.status);

    return ok({
      system: SYSTEM_PERMISSIONS,
      org: ORG_PERMISSIONS,
      /** 成员级权限白名单（授予对象：绑定账号的组织成员） */
      member: MEMBER_PERMISSIONS,
      templates: { system: SYSTEM_PERM_TEMPLATES, org: ORG_PERM_TEMPLATES },
    });
  } catch (e) {
    return handleError(e, "system/permissions");
  }
}
