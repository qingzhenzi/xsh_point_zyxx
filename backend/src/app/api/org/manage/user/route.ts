import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg, canWriteOrg } from "@/lib/org";
import { getPagination } from "@/lib/pagination";
import { buildOrgMemberWhere } from "@/lib/org-user";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { runMemberCreatedTasks } from "@/lib/scheduler";
import { MEMBER_PERM_KEYS, sanitizePerms } from "@/lib/permissions";

/** 组织用户列表（含积分余额，分页；支持关键词/状态/绑定/组/工作/余额范围筛选与排序） */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);

    if (!(await canReadOrg(auth.user, orgId, ["org.member.manage", "org.member.export"]))) return fail("无权操作该组织", 403);

    const { page, pageSize, skip, take } = getPagination(searchParams);

    // 粘贴整句/名单搜索：把「查询文本中包含的成员姓名」也作为命中条件（反向匹配）。
    // 仅姓名长度 ≥2 才参与，避免单字误命中过多；上限 200 防止超长文本拼出巨大 IN。
    const q = (searchParams.get("q") || "").trim();
    let mentionedIds: string[] = [];
    if (q) {
      const all = await prisma.orgMember.findMany({ where: { orgId }, select: { id: true, name: true } });
      mentionedIds = all
        .filter((m) => m.name.trim().length >= 2 && q.includes(m.name.trim()))
        .map((m) => m.id)
        .slice(0, 200);
    }

    const { where, orderBy } = buildOrgMemberWhere(searchParams, mentionedIds);

    const [total, list] = await Promise.all([
      prisma.orgMember.count({ where }),
      prisma.orgMember.findMany({
        where,
        include: { point: true, user: { select: { id: true, email: true } } },
        orderBy,
        skip,
        take,
      }),
    ]);

    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "org/manage/user");
  }
}

const createSchema = z.object({
  orgId: z.string().min(1),
  name: z.string().min(1, "请输入姓名"),
  description: z.string().nullish(),
  userId: z.string().nullable().optional(), // 绑定系统用户（可为空，仅组织内成员）
  active: z.boolean().default(true),
  /** 成员级权限（白名单见 lib/permissions.ts；仅绑定账号的成员生效） */
  permissions: z.array(z.string()).nullable().optional(),
});

/** 添加组织用户 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgId, name, description, userId, active, permissions } = parsed.data;
    const wr = await canWriteOrg(auth.user, orgId, "org.member.manage");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

    // 若绑定系统用户，校验存在且未在该组织重复绑定
    if (userId) {
      const sysUser = await prisma.user.findUnique({ where: { id: userId } });
      if (!sysUser) return fail("系统用户不存在", 404);
      const dup = await prisma.orgMember.findUnique({
        where: { orgId_userId: { orgId, userId } },
      });
      if (dup) return fail("该系统用户已在此组织", 409);
    }

    const orgMember = await prisma.orgMember.create({
      data: {
        orgId,
        name,
        description,
        userId,
        active,
        ...(permissions !== undefined && {
          permissions: (() => {
            const list = sanitizePerms(permissions, MEMBER_PERM_KEYS);
            return list.length ? JSON.stringify(list) : null;
          })(),
        }),
      },
    });

    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "orgMember",
      action: "create",
      targetType: "组织成员",
      targetId: orgMember.id,
      targetLabel: orgMember.name,
      detail: briefDetail({ ...(userId && { boundUserId: userId }), description, active }),
    });

    // 条件任务：新成员加入触发（member_created）；失败不影响成员创建结果
    if (orgMember.active) {
      try {
        await runMemberCreatedTasks(orgId, { id: orgMember.id, name: orgMember.name });
      } catch (e) {
        console.error("[task] member_created 触发失败:", e);
      }
    }

    return ok(orgMember, 201);
  } catch (e) {
    return handleError(e, "org/manage/user");
  }
}
