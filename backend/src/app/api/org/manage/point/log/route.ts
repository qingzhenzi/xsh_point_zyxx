import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { getPagination } from "@/lib/pagination";
import { buildPointLogWhere } from "@/lib/point";
import { ok, fail, handleError } from "@/lib/response";

/**
 * 积分流水查询（分页）
 * 支持筛选：orgMemberId（成员）、startDate/endDate（时间范围）、type（active|archive）
 */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);
    if (!(await canReadOrg(auth.user, orgId, ["org.point.log", "org.point.exec"]))) return fail("无权操作该组织", 403);

    const { page, pageSize, skip, take } = getPagination(searchParams);
    const where = buildPointLogWhere(searchParams);
    // 入账时间排序（默认最新在前）；与业务发生日期分组解耦，便于查最新入账
    const order = searchParams.get("order") === "asc" ? "asc" : "desc";

    const [total, list] = await Promise.all([
      prisma.pointLog.count({ where }),
      prisma.pointLog.findMany({
        where,
        // 列表不需要快照（详情页才展示），省去每条 ~250B 的传输
        omit: { snapshot: true },
        include: {
          orgMember: { select: { id: true, name: true } },
          pointTemplate: { select: { id: true, name: true, point: true } },
          timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
          attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true } },
        },
        // createdAt 同毫秒并列时用 id 兜底，避免 offset 分页跨页重复/漏行
        orderBy: [{ createdAt: order }, { id: order }],
        skip,
        take,
      }),
    ]);

    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "org/manage/point/log");
  }
}
