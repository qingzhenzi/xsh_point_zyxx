import { prisma } from "./prisma";
import { hasRole, ROLES } from "./auth";
import type { User } from "@prisma/client";

/** 判断当前用户是否有权管理某个组织（superadmin 或 该组织 owner） */
export async function canManageOrg(user: User, orgId: string): Promise<boolean> {
  if (hasRole(user.prems, ROLES.superadmin)) return true;
  const org = await prisma.org.findUnique({ where: { id: orgId } });
  return !!org && org.ownerUserId === user.id;
}

/** 获取组织并校验管理权限，返回组织或 null */
export async function getManageableOrg(user: User, orgId: string) {
  if (!(await canManageOrg(user, orgId))) return null;
  return prisma.org.findUnique({ where: { id: orgId } });
}
