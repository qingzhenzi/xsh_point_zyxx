import { prisma } from "./prisma";
import { verifySessionToken, SESSION_COOKIE } from "./session";
import { cookies } from "next/headers";
import { userHasPerm } from "./permissions";
import type { User } from "@prisma/client";

/** 角色定义（与 user.prems 字段对应） */
export const ROLES = {
  superadmin: "superadmin",
  admin: "admin",
  user: "user",
} as const;

export type Role = (typeof ROLES)[keyof typeof ROLES];

const RANK: Record<Role, number> = {
  user: 1,
  admin: 2,
  superadmin: 3,
};

export function roleRank(prems: string): number {
  return RANK[prems as Role] ?? 0;
}

export function hasRole(prems: string, required: Role): boolean {
  return roleRank(prems) >= RANK[required];
}

export type AuthResult =
  | { ok: true; user: User }
  | { ok: false; error: string; status: number };

/** 从请求 cookie 中解析出当前登录用户（含 DB 查询，会校验 active 状态） */
export async function getSessionUser(): Promise<User | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const payload = await verifySessionToken(token);
  if (!payload) return null;

  const user = await prisma.user.findUnique({ where: { id: payload.userId } });
  if (!user || !user.active) return null;
  // 会话吊销：改密/重置密码后 tokenVersion 递增，旧 token 全部失效
  if ((payload.tokenVersion ?? 0) !== user.tokenVersion) return null;
  return user;
}

/** 必须登录 */
export async function requireUser(): Promise<AuthResult> {
  const user = await getSessionUser();
  if (!user) return { ok: false, error: "未登录或登录已过期", status: 401 };
  return { ok: true, user };
}

/** 必须达到指定角色 */
export async function requireRole(required: Role): Promise<AuthResult> {
  const result = await requireUser();
  if (!result.ok) return result;
  if (!hasRole(result.user.prems, required)) {
    return { ok: false, error: "权限不足", status: 403 };
  }
  return result;
}

/**
 * 系统级 RBAC 守卫：角色达标（默认 admin）或拥有指定系统权限即可。
 * superadmin 天然全有（hasRole + userHasPerm 均覆盖）。
 */
export async function requireAccess(perm: string, required: Role = "admin", errmsg = "权限不足"): Promise<AuthResult> {
  const result = await requireUser();
  if (!result.ok) return result;
  if (!hasRole(result.user.prems, required) && !userHasPerm(result.user, perm)) {
    return { ok: false, error: errmsg, status: 403 };
  }
  return result;
}
