import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError } from "@/lib/response";
import { splitKeywords } from "@/lib/keywords";

/**
 * 成员绑定系统账号的候选用户（member.manage 门，非 owner 也可用）。
 * 与 /org/manage/orguser/candidates（owner 门，用于邀请组织用户）不同：
 * 绑定成员只需 org.member.manage，且要排除已绑定到本组织的系统账号。
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);
    const wr = await canWriteOrg(auth.user, orgId, "org.member.manage");
    if (!wr.ok) return fail(wr.error, wr.status);

    const q = (searchParams.get("q") || "").trim();
    // 已绑定到本组织的系统账号不能再绑给其他成员（orgId_userId 唯一）
    const bound = await prisma.orgMember.findMany({
      where: { orgId, userId: { not: null } },
      select: { userId: true },
    });
    const boundIds = bound.map((b) => b.userId).filter((v): v is string => !!v);

    const users = await prisma.user.findMany({
      where: {
        active: true,
        ...(boundIds.length ? { id: { notIn: boundIds } } : {}),
        ...(q
          ? { OR: splitKeywords(q).flatMap((kw) => [{ email: { contains: kw } }, { name: { contains: kw } }]) }
          : {}),
      },
      select: { id: true, name: true, email: true },
      orderBy: { email: "asc" },
      take: 20,
    });

    return ok({ list: users });
  } catch (e) {
    return handleError(e, "org/manage/user/bind-candidates");
  }
}
