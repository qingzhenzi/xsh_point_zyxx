import { z } from "zod";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { requireAccess, hasRole, ROLES } from "@/lib/auth";
import { safeUser } from "@/lib/serialize";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

/** 用户列表（admin 及以上） */
export async function GET(req: Request) {
  try {
    const auth = await requireAccess("user.manage", "admin", "无权管理用户");
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const page = Math.max(1, Number(searchParams.get("page") ?? 1));
    const pageSize = Math.min(100, Math.max(1, Number(searchParams.get("pageSize") ?? 20)));
    const q = searchParams.get("q")?.trim();
    // 筛选：角色 / 状态（与关键词搜索组合使用）
    const prems = searchParams.get("prems") ?? "";
    const active = searchParams.get("active") ?? "";

    const where: Prisma.UserWhereInput = {};
    if (q) {
      where.OR = [
        { name: { contains: q } },
        { email: { contains: q } },
        { phone: { contains: q } },
      ];
    }
    if (prems === ROLES.superadmin || prems === ROLES.admin || prems === ROLES.user) where.prems = prems;
    if (active === "1") where.active = true;
    else if (active === "0") where.active = false;

    const [total, list] = await Promise.all([
      prisma.user.count({ where }),
      prisma.user.findMany({
        where,
        skip: (page - 1) * pageSize,
        take: pageSize,
        orderBy: { createdAt: "desc" },
      }),
    ]);

    return ok({ total, page, pageSize, list: list.map(safeUser) });
  } catch (e) {
    return handleError(e, "user/manage");
  }
}

const createSchema = z.object({
  name: z.string().min(1, "请输入姓名"),
  email: z.string().email("邮箱格式不正确"),
  password: z.string().min(8, "密码至少 8 位"),
  phone: z.string().optional(),
  description: z.string().max(500).nullish(),
  prems: z.enum([ROLES.superadmin, ROLES.admin, ROLES.user]).default(ROLES.user),
  active: z.boolean().default(true),
});

/** 创建用户 */
export async function POST(req: Request) {
  try {
    const auth = await requireAccess("user.manage", "admin", "无权管理用户");
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { name, email, password, phone, description, prems, active } = parsed.data;

    // 越权防护：admin 只能创建 user；superadmin 才能创建 admin/superadmin
    if (!hasRole(auth.user.prems, ROLES.superadmin) && prems !== ROLES.user) {
      return fail("无权创建该角色", 403);
    }
    // 超管不经用户管理产生：系统超管账号只能在数据库/种子层建立，避免超管扩散与 API 提权
    if (prems === ROLES.superadmin) {
      return fail("不能创建超级管理员账号", 403);
    }

    const exists = await prisma.user.findUnique({ where: { email } });
    if (exists) return fail("该邮箱已被注册", 409);

    const user = await prisma.user.create({
      data: {
        name,
        email,
        phone,
        description,
        prems,
        active,
        passwordHash: await hashPassword(password),
      },
    });

    await recordAudit({
      ...userOperator(auth.user),
      scope: "user",
      action: "create",
      targetType: "用户",
      targetId: user.id,
      targetLabel: user.name,
      detail: briefDetail({ email, prems, active }),
    });

    return ok(safeUser(user), 201);
  } catch (e) {
    return handleError(e, "user/manage");
  }
}
