import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError } from "@/lib/response";

/** 日程状态变化申请队列（管理端；status=open|closed|all 缺省 open；active=false 查归档） */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);
    if (!(await canReadOrg(auth.user, orgId, ["org.schedule.review"]))) return fail("无权操作该组织", 403);

    const status = searchParams.get("status") || "open";
    const archivedOnly = searchParams.get("active") === "false";
    const where = {
      orgId,
      ...(archivedOnly ? { active: false } : { active: true }),
      ...(status !== "all" ? { status } : {}),
    };
    const { page, pageSize, skip, take } = getPagination(searchParams);
    const [total, list] = await Promise.all([
      prisma.scheduleChangeRequest.count({ where }),
      prisma.scheduleChangeRequest.findMany({
        where,
        include: {
          schedule: {
            select: {
              id: true, title: true, status: true, content: true, expireTime: true,
              orgMember: { select: { id: true, name: true } },
              timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
              slots: { orderBy: { createdAt: "asc" as const }, include: { timeSlot: { select: { id: true, name: true } } } },
            },
          },
          events: {
            orderBy: { createdAt: "asc" },
            include: {
              attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true, createdAt: true } },
              scheduleSlot: { include: { timeSlot: { select: { id: true, name: true } } } },
            },
          },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
    ]);
    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "org/manage/schedule/request");
  }
}
