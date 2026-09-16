import { prisma } from "@/lib/prisma";
import { ok, handleError } from "@/lib/response";
import { getSetting } from "@/lib/settings";

/**
 * 首页公开组织列表（免登录）：
 * 超管在系统设置 public_org_ids 中配置的组织（按配置顺序），
 * 仅返回启用中的组织与公开展示字段 + 启用成员数，供登录页/首页展示与跳转公示页。
 */
export async function GET() {
  try {
    const ids = getSettingSyncIds(await getSetting("public_org_ids"));
    if (!ids.length) return ok({ list: [] });

    const orgs = await prisma.org.findMany({
      where: { id: { in: ids }, active: true },
      select: { id: true, name: true, description: true, publicStats: true },
    });
    const counts = await prisma.orgMember.groupBy({
      by: ["orgId"],
      where: { orgId: { in: ids }, active: true },
      _count: true,
    });
    const countMap = new Map(counts.map((c) => [c.orgId, c._count]));

    const list = ids
      .map((id) => orgs.find((o) => o.id === id))
      .filter((o): o is (typeof orgs)[number] => !!o)
      .map((o) => ({ ...o, memberCount: countMap.get(o.id) ?? 0 }));
    return ok({ list });
  } catch (e) {
    return handleError(e, "public/orgs");
  }
}

function getSettingSyncIds(v: string): string[] {
  return [...new Set(v.split(",").map((x) => x.trim()).filter(Boolean))];
}
