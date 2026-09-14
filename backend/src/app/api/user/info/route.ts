import { requireUser } from "@/lib/auth";
import { ok, fail } from "@/lib/response";
import { parsePerms } from "@/lib/permissions";

/** 当前登录用户信息 */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return fail(auth.error, auth.status);

  const u = auth.user;
  return ok({
    id: u.id,
    name: u.name,
    description: u.description,
    email: u.email,
    phone: u.phone,
    prems: u.prems,
    /** 系统级 RBAC 权限（superadmin 恒为全量键） */
    permissions: parsePerms(u.permissions),
    active: u.active,
    createdAt: u.createdAt,
  });
}
