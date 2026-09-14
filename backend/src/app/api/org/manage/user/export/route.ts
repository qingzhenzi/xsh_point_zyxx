import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { buildOrgMemberWhere } from "@/lib/org-user";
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

    const { where } = buildOrgMemberWhere(searchParams);
    const users = await prisma.orgMember.findMany({
      where,
      include: { point: true, user: { select: { email: true } } },
      orderBy: { createdAt: "desc" },
    });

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
