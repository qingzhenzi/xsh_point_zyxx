import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canManageOrg, canReadOrg } from "@/lib/org";
import { sanitizePerms, ORG_PERM_KEYS } from "@/lib/permissions";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError, zodMessage, BizError } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

/** 组织用户列表（邀请加入、持 RBAC 权限的系统用户；与被记分的组织成员是两类实体） */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);
    if (!(await canReadOrg(auth.user, orgId, ["org.member.manage"]))) return fail("无权查看该组织用户", 403);

    const { page, pageSize, skip, take } = getPagination(searchParams);
    const [total, list] = await prisma.$transaction([
      prisma.orgUser.count({ where: { orgId } }),
      prisma.orgUser.findMany({
        where: { orgId },
        include: { user: { select: { id: true, email: true, name: true, prems: true } } },
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
    ]);

    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "org/manage/orguser");
  }
}

const createSchema = z.object({
  orgId: z.string().min(1),
  /** 邀请加入的系统用户 */
  userId: z.string().min(1),
  permissions: z.array(z.string()).optional(),
});

/** 邀请系统用户加入组织（仅 owner / superadmin） */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = createSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgId, userId, permissions } = parsed.data;
    // 防提权：组织用户的增删 = 仅所有者/超管（不可委托给任何权限持有者）
    if (!(await canManageOrg(auth.user, orgId))) return fail("仅组织所有者可管理组织用户", 403);

    const sysUser = await prisma.user.findUnique({ where: { id: userId } });
    if (!sysUser) return fail("系统用户不存在", 404);
    if (sysUser.id === auth.user.id && !(await canManageOrg(auth.user, orgId))) {
      return fail("无权操作", 403);
    }

    const dup = await prisma.orgUser.findUnique({ where: { orgId_userId: { orgId, userId } } });
    if (dup) return fail("该系统用户已是组织用户", 409);

    const created = await prisma.orgUser.create({
      data: {
        orgId,
        userId,
        permissions: permissions !== undefined ? JSON.stringify(sanitizePerms(permissions, ORG_PERM_KEYS)) : null,
      },
      include: { user: { select: { id: true, email: true, name: true, prems: true } } },
    });

    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "orgUser",
      action: "create",
      targetType: "组织用户",
      targetId: created.id,
      targetLabel: sysUser.name,
      detail: briefDetail({ email: sysUser.email, permissions: permissions ?? [] }),
    });

    return ok(created, 201);
  } catch (e) {
    return handleError(e, "org/manage/orguser");
  }
}
