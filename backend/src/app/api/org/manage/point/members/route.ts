import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError } from "@/lib/response";
import { splitKeywords } from "@/lib/keywords";

/**
 * 积分发放成员选择器（轻量只读）。
 *
 * 为什么单独开这个接口：快速发分只需要「id + 姓名 + 当前积分」，
 * 不应为了选人放开 /org/manage/user 的成员管理读权限（那里会返回手机号/邮箱/绑定账号等）。
 * 只要拥有 org.point.exec 即可读取本组织启用中的成员，供发分页面与本机 AI 助手解析姓名使用。
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);

    if (!(await canReadOrg(auth.user, orgId, ["org.point.exec"]))) return fail("无权操作该组织", 403);

    const q = searchParams.get("q")?.trim() || undefined;
    const kws = splitKeywords(q);
    const where = {
      orgId,
      active: true,
      ...(kws.length ? { OR: kws.map((kw) => ({ name: { contains: kw } })) } : {}),
    };

    const { page, pageSize, skip, take } = getPagination(searchParams);
    const [total, list] = await Promise.all([
      prisma.orgMember.count({ where }),
      prisma.orgMember.findMany({
        where,
        select: {
          id: true,
          name: true,
          description: true,
          point: { select: { point: true } },
        },
        orderBy: [{ name: "asc" }, { createdAt: "asc" }],
        skip,
        take,
      }),
    ]);

    return ok({
      total,
      page,
      pageSize,
      list: list.map((m) => ({
        id: m.id,
        name: m.name,
        description: m.description,
        balance: m.point?.point ?? 0,
      })),
    });
  } catch (e) {
    return handleError(e, "org/manage/point/members");
  }
}
