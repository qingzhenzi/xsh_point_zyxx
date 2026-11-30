import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { requireAccess, hasRole, ROLES, roleRank } from "@/lib/auth";
import { safeUser } from "@/lib/serialize";
import { sanitizePerms, SYSTEM_PERM_KEYS } from "@/lib/permissions";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

const updateSchema = z.object({
  name: z.string().min(1).optional(),
  email: z.string().trim().toLowerCase().email("邮箱格式不正确").optional(),
  phone: z.string().nullable().optional(),
  description: z.string().max(500).nullable().optional(),
  password: z.string().min(8, "密码至少 8 位").optional(),
  prems: z.enum([ROLES.superadmin, ROLES.admin, ROLES.user]).optional(),
  /// 系统级 RBAC 权限（仅 superadmin 可编辑，防提权）
  permissions: z.array(z.string()).optional(),
  active: z.boolean().optional(),
});

/** 更新用户 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAccess("user.manage", "admin", "无权管理用户");
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const target = await prisma.user.findUnique({ where: { id } });
    if (!target) return fail("用户不存在", 404);

    // 超管账号为系统级不可变主体：不可被任何管理操作修改（含降级/改密/启停/权限编辑），防止超管互相操作与 API 降级
    if (target.prems === ROLES.superadmin) {
      return fail("超级管理员账号不可通过管理操作修改", 403);
    }
    // 越权防护：不能修改比自己角色等级高的用户；平级也不能改（除非 superadmin 改 superadmin 除外）
    if (!hasRole(auth.user.prems, ROLES.superadmin) && roleRank(target.prems) >= roleRank(auth.user.prems)) {
      return fail("无权修改该用户", 403);
    }

    const body = await req.json().catch(() => null);
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const data = parsed.data;

    // 角色变更越权防护
    if (data.prems && !hasRole(auth.user.prems, ROLES.superadmin) && data.prems !== ROLES.user) {
      return fail("无权设置该角色", 403);
    }
    // 超管不经 API 授予：任何人都不能把用户提为超级管理员
    if (data.prems === ROLES.superadmin) {
      return fail("不能授予超级管理员角色", 403);
    }
    // 系统权限编辑：仅 superadmin（admin 不可提权）
    if (data.permissions !== undefined && !hasRole(auth.user.prems, ROLES.superadmin)) {
      return fail("仅超级管理员可编辑系统权限", 403);
    }
    // 邮箱唯一性（忽略大小写，排除本人）
    if (data.email !== undefined && data.email !== target.email.toLowerCase()) {
      const dup = await prisma.user.findFirst({ where: { email: { equals: data.email, mode: "insensitive" }, id: { not: id } }, select: { id: true } });
      if (dup) return fail("该邮箱已被其他账号使用", 409);
    }
    const permissionsJson = data.permissions !== undefined ? JSON.stringify(sanitizePerms(data.permissions, SYSTEM_PERM_KEYS)) : undefined;

    const user = await prisma.user.update({
      where: { id },
      data: {
        ...(data.name !== undefined && { name: data.name }),
        ...(data.email !== undefined && { email: data.email }),
        ...(data.phone !== undefined && { phone: data.phone }),
        ...(data.description !== undefined && { description: data.description }),
        ...(data.prems !== undefined && { prems: data.prems }),
        ...(permissionsJson !== undefined && { permissions: permissionsJson }),
        ...(data.active !== undefined && { active: data.active }),
        ...(data.password !== undefined && {
          passwordHash: await hashPassword(data.password),
          // 改密即吊销该用户所有旧会话
          tokenVersion: { increment: 1 },
        }),
      },
    });

    await recordAudit({
      ...userOperator(auth.user),
      scope: "user",
      action: "update",
      targetType: "用户",
      targetId: user.id,
      targetLabel: user.name,
      detail: briefDetail({ ...(Object.keys(data).includes("password") ? { password: "**已修改**" } : {}), ...Object.fromEntries(Object.entries(data).filter(([k]) => k !== "password")) }),
    });

    return ok(safeUser(user));
  } catch (e) {
    return handleError(e, "user/manage/[id]");
  }
}

/** 删除用户 */
export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireAccess("user.manage", "admin", "无权管理用户");
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;

    if (id === auth.user.id) return fail("不能删除自己", 400);

    const target = await prisma.user.findUnique({ where: { id } });
    if (!target) return fail("用户不存在", 404);

    // 超管账号不可删除（系统级主体；含超管删超管）
    if (target.prems === ROLES.superadmin) {
      return fail("超级管理员账号不可删除", 403);
    }

    if (!hasRole(auth.user.prems, ROLES.superadmin) && roleRank(target.prems) >= roleRank(auth.user.prems)) {
      return fail("无权删除该用户", 403);
    }

    // 若该用户是某些组织的 owner，禁止删除（需先转移组织）
    const owned = await prisma.org.count({ where: { ownerUserId: id } });
    if (owned > 0) return fail("该用户是组织的负责人，请先转移组织后再删除", 400);

    await prisma.user.delete({ where: { id } });
    await recordAudit({
      ...userOperator(auth.user),
      scope: "user",
      action: "delete",
      targetType: "用户",
      targetId: target.id,
      targetLabel: target.name,
      detail: { email: target.email, prems: target.prems },
    });
    return ok(null);
  } catch (e) {
    return handleError(e, "user/manage/[id]");
  }
}
