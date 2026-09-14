import { prisma } from "./prisma";
import { hasRole, ROLES } from "./auth";
import { BizError } from "./response";
import { permsAllow } from "./permissions";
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

/**
 * 管理端写操作守卫：权限 + 归档拦截。
 * 全有：superadmin、组织 owner；活跃组织用户（邀请加入、持 RBAC 权限）需拥有 perm 权限。
 * GET/读操作请用 canReadOrg（归档组织仍可查看，但不可操作）。
 */
export async function canWriteOrg(
  user: User,
  orgId: string,
  perm: string | string[]
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const org = await prisma.org.findUnique({ where: { id: orgId } });
  if (!org) return { ok: false, status: 404, error: "组织不存在" };
  if (hasRole(user.prems, ROLES.superadmin) || org.ownerUserId === user.id) {
    if (!org.active) return { ok: false, status: 400, error: "组织已归档，不可操作" };
    return { ok: true };
  }
  const perms = Array.isArray(perm) ? perm : [perm];
  const mine = await prisma.orgUser.findFirst({
    where: { orgId, userId: user.id, active: true },
    select: { permissions: true },
  });
  if (!mine || !perms.some((p) => permsAllow(mine.permissions, p))) {
    return { ok: false, status: 403, error: "无权操作该组织" };
  }
  if (!org.active) return { ok: false, status: 400, error: "组织已归档，不可操作" };
  return { ok: true };
}

/**
 * 读守卫：superadmin / owner 全有；活跃组织用户拥有 perms 中任一权限即可。
 * 用于管理端 GET 接口（归档组织也可读）。
 */
export async function canReadOrg(user: User, orgId: string, perms: string[]): Promise<boolean> {
  if (!perms.length) return false;
  const org = await prisma.org.findUnique({ where: { id: orgId }, select: { ownerUserId: true, active: true } });
  if (!org) return false;
  if (hasRole(user.prems, ROLES.superadmin) || org.ownerUserId === user.id) return true;
  const mine = await prisma.orgUser.findFirst({
    where: { orgId, userId: user.id, active: true },
    select: { permissions: true },
  });
  if (!mine) return false;
  return perms.some((p) => permsAllow(mine.permissions, p));
}

/** 成员侧写操作守卫：归档组织不可申请日程/上传附件等（抛 BizError 由 handleError 转换） */
export async function assertOrgActive(orgId: string) {
  const org = await prisma.org.findUnique({ where: { id: orgId }, select: { active: true } });
  if (!org) throw new BizError("组织不存在", 404);
  if (!org.active) throw new BizError("组织已归档，不可操作", 400);
}
