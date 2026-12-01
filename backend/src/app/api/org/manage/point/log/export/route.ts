import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { buildPointLogWhere } from "@/lib/point";
import { toCsv } from "@/lib/csv";
import { fail, handleError } from "@/lib/response";
import { NextResponse } from "next/server";

const EXPORT_LIMIT = 10000;

/** 导出积分流水为 CSV（支持与列表相同的筛选条件） */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);
    if (!(await canReadOrg(auth.user, orgId, ["org.point.log.export"]))) return fail("无权操作该组织", 403);

    const where = buildPointLogWhere(searchParams);
    // 与列表相同的排序方向；筛选（含 dateField/direction/templateId）完全由 where 决定
    const order = searchParams.get("order") === "asc" ? "asc" : "desc";
    const logs = await prisma.pointLog.findMany({
      where,
      include: {
        orgMember: { select: { name: true } },
        pointTemplate: { select: { name: true, point: true } },
        timeSlot: { select: { name: true, startTime: true, endTime: true } },
      },
      orderBy: [{ createdAt: order }, { id: order }],
      take: EXPORT_LIMIT,
    });

    const slotLabel = (slot: { name: string; startTime: string | null; endTime: string | null } | null) =>
      slot ? (slot.startTime && slot.endTime ? `${slot.name}(${slot.startTime}-${slot.endTime})` : slot.name) : "";

    const rows = logs.map((l) => [
      new Date(l.createdAt).toLocaleString("zh-CN", { hour12: false }),
      l.orgMember?.name ?? "",
      l.point,
      l.note ?? "",
      l.active ? "流水" : "归档",
      l.active ? "" : (l.archiveReason ?? ""),
      slotLabel(l.timeSlot),
    ]);

    const csv = toCsv(["时间", "成员", "变动", "备注", "类型", "归档原因", "时段"], rows);
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="point-logs-${Date.now()}.csv"`,
      },
    });
  } catch (e) {
    return handleError(e, "org/manage/point/log/export");
  }
}
