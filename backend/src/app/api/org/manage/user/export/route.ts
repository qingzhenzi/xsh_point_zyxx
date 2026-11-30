import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { buildOrgMemberWhere } from "@/lib/org-user";
import { rankByQuery } from "@/lib/fuzzy";
import { toCsv } from "@/lib/csv";
import { fail, handleError } from "@/lib/response";
import { NextResponse } from "next/server";

/** 导出组织成员 + 积分余额为 CSV（与列表相同的筛选条件） */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);
    if (!(await canReadOrg(auth.user, orgId, ["org.member.export"]))) return fail("无权操作该组织", 403);

    const q = (searchParams.get("q") || "").trim();
    const { where } = buildOrgMemberWhere(searchParams, [], { skipQuery: !!q });
    let users = await prisma.orgMember.findMany({
      where,
      include: { point: true, user: { select: { email: true } } },
      orderBy: { createdAt: "desc" },
    });
    // 与列表一致：搜索词走拼音/模糊排序，导出的顺序与屏幕上看到的一致
    if (q) users = rankByQuery(users, q, (u) => [u.name, u.description, u.user?.email]).map((r) => r.item);

    const rows = users.map((u) => [
      u.name,
      u.user?.email ?? "",
      u.description ?? "",
      u.point?.point ?? 0,
      u.active ? "启用" : "停用",
    ]);

    const csv = toCsv(["姓名", "绑定邮箱", "描述", "积分余额", "状态"], rows);
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="org-users-${Date.now()}.csv"`,
      },
    });
  } catch (e) {
    return handleError(e, "org/manage/user/export");
  }
}
