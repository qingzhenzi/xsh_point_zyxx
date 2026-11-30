import { z } from "zod";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { requireUser, requireAccess, hasRole, ROLES } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

/** 组织详情（带统计） */
async function orgDetail(id: string) {
  return prisma.org.findUnique({
    where: { id },
    include: {
      owner: { select: { id: true, name: true, email: true } },
      _count: { select: { orgMembers: true, workTemplates: true, groupPresets: true, alerts: true } },
    },
  });
}

/** 查询组织：无 id 返回“我相关的组织”，有 id 返回详情 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");

    if (id) {
      const org = await orgDetail(id);
      if (!org) return fail("组织不存在", 404);

      // 仅 superadmin / owner / 成员 / 组织用户（受邀管理者）可见详情
      const isOwner = org.ownerUserId === auth.user.id;
      const isMember = await prisma.orgMember.findFirst({
        where: { orgId: id, userId: auth.user.id },
      });
      const isOrgUser = await prisma.orgUser.findFirst({
        where: { orgId: id, userId: auth.user.id, active: true },
      });
      if (!hasRole(auth.user.prems, ROLES.superadmin) && !isOwner && !isMember && !isOrgUser) {
        return fail("无权查看该组织", 403);
      }
      return ok(stripCode(org));
    }

    // 我相关的组织（我是 owner / 成员 / 组织用户），分页
    // superadmin：返回全部组织 —— 超管通常没有组织身份记录（orgUser），
    // 否则拿到空列表，移动端永远没有组织上下文，所有组织页静默空态
    const isSuper = hasRole(auth.user.prems, ROLES.superadmin);
    const where = isSuper
      ? {}
      : {
          OR: [
            { ownerUserId: auth.user.id },
            { orgMembers: { some: { userId: auth.user.id } } },
            { orgUsers: { some: { userId: auth.user.id, active: true } } },
          ],
        };
    const { page, pageSize, skip, take } = getPagination(searchParams);
    const [total, list] = await Promise.all([
      prisma.org.count({ where }),
      prisma.org.findMany({
        where,
        include: {
          owner: { select: { id: true, name: true, email: true } },
          _count: { select: { orgMembers: true } },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
    ]);
    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "org/info");
  }
}

const createSchema = z.object({
  name: z.string().min(1, "请输入组织名称"),
  description: z.string().max(500).nullish(),
});

/** 创建组织（当前用户成为 owner）：admin/superadmin 角色天然可建；普通用户需授予 org.create 系统权限 */
export async function POST(req: Request) {
  try {
    const auth = await requireAccess("org.create", "admin", "无创建组织权限");
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const org = await prisma.org.create({
      data: {
        name: parsed.data.name,
        description: parsed.data.description,
        ownerUserId: auth.user.id,
      },
    });

    await recordAudit({
      ...userOperator(auth.user),
      orgId: org.id,
      scope: "org",
      action: "create",
      targetType: "组织",
      targetId: org.id,
      targetLabel: org.name,
      detail: briefDetail({ description: org.description, publicStats: org.publicStats }),
    });

    return ok(org, 201);
  } catch (e) {
    return handleError(e, "org/info");
  }
}

const updateSchema = z.object({
  name: z.string().min(1).optional(),
  description: z.string().max(500).nullable().optional(),
  active: z.boolean().optional(),
  /** 归档原因（active=false 时必填，≤100 字；还原时服务端自动清除） */
  archiveReason: z.string().trim().min(1, "归档原因不能为空").max(100, "归档原因不能超过 100 字").optional(),
  publicStats: z.boolean().optional(), // 是否公开完整分析页（公示）
  /** 公示页人机验证难度（1-5；null = 跟随系统设置 altcha_difficulty） */
  altchaStrength: z.number().int().min(1).max(5).nullable().optional(),
  publicVerifyTtlMin: z.number().int().min(5).max(1440).nullable().optional(),
  /** 公开页访问密码（明文入参，服务端哈希存储；null = 清除密码；不传 = 不变；4-64 位） */
  publicAccessCode: z.string().trim().min(4, "访问密码至少 4 位").max(64, "访问密码最多 64 位").nullable().optional(),
  /** 访问提示文案（访客端验证门展示；null = 恢复默认文案） */
  publicAccessHint: z.string().trim().max(200, "访问提示最多 200 字").nullable().optional(),
});

/** 公开页密码哈希：组织 id 作盐，防彩虹表（与 access 接口一致） */
function accessCodeHash(orgId: string, code: string): string {
  return createHash("sha256").update(`pub:${orgId}:${code}`).digest("hex");
}

/** 返回前剥离密码哈希，仅回显是否已设置 */
function stripCode<T extends { publicAccessCode?: string | null }>(org: T) {
  const { publicAccessCode, ...rest } = org;
  void publicAccessCode;
  return { ...rest, publicAccessCodeSet: !!org.publicAccessCode };
}

/** 更新组织（owner / superadmin） */
export async function PATCH(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) return fail("缺少组织 id", 400);

    if (!(await canManageOrg(auth.user, id))) return fail("无权操作该组织", 403);

    const body = await req.json().catch(() => null);
    const parsed = updateSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { name, description, active, archiveReason, publicStats, altchaStrength, publicVerifyTtlMin, publicAccessCode, publicAccessHint } = parsed.data;

    // 归档/还原语义：active=false 必填归档原因；还原自动清除
    const archiving = active === false;
    if (archiving && !archiveReason) return fail("归档必须填写归档原因", 400);

    const org = await prisma.org.update({
      where: { id },
      data: {
        ...(name !== undefined && { name }),
        ...(description !== undefined && { description }),
        ...(active !== undefined && { active }),
        ...(active !== undefined && { archiveReason: active ? null : archiveReason! }),
        ...(publicStats !== undefined && { publicStats }),
        ...(altchaStrength !== undefined && { altchaStrength }),
        ...(publicVerifyTtlMin !== undefined && { publicVerifyTtlMin }),
        ...(publicAccessCode !== undefined && { publicAccessCode: publicAccessCode === null ? null : accessCodeHash(id, publicAccessCode) }),
        ...(publicAccessHint !== undefined && { publicAccessHint }),
      },
    });

    await recordAudit({
      ...userOperator(auth.user),
      orgId: org.id,
      scope: "org",
      action: archiving ? "archive" : active === true ? "restore" : "update",
      targetType: "组织",
      targetId: org.id,
      targetLabel: org.name,
      detail: briefDetail({
        ...(name !== undefined && { name }),
        ...(description !== undefined && { description }),
        ...(active !== undefined && { active }),
        archiveReason: active === true ? null : archiveReason ?? null,
        ...(publicStats !== undefined && { publicStats }),
        ...(altchaStrength !== undefined && { altchaStrength }),
        ...(publicVerifyTtlMin !== undefined && { publicVerifyTtlMin }),
        // 访问密码仅记录设置/清除动作，不记明文（哈希也不入库审计，防止离线爆破）
        ...(publicAccessCode !== undefined && { publicAccessCodeSet: publicAccessCode !== null }),
        ...(publicAccessHint !== undefined && { publicAccessHint }),
      }),
    });

    return ok(stripCode(org));
  } catch (e) {
    return handleError(e, "org/info");
  }
}
