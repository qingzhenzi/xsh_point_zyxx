import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { applyPointLogChange, PointLogChangeError } from "@/lib/point-log-change";

/** 单条积分流水详情（含成员/模板/时段/附件） */
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { id } = await params;
    const log = await prisma.pointLog.findUnique({
      where: { id },
      include: {
        orgMember: { select: { id: true, name: true } },
        pointTemplate: { select: { id: true, name: true, point: true } },
        timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
        attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true, createdAt: true } },
        events: {
          orderBy: { createdAt: "desc" as const },
          select: { id: true, type: true, content: true, operatorName: true, createdAt: true },
        },
      },
    });
    if (!log) return fail("流水不存在", 404);
    if (!(await canReadOrg(auth.user, log.orgId, ["org.point.log", "org.point.exec"]))) return fail("无权访问该组织流水", 403);

    return ok(log);
  } catch (e) {
    return handleError(e, "org/manage/point/log/[id]");
  }
}

const patchSchema = z.object({
  /** false 归档（不进入余额计算，需填写原因）/ true 恢复（需填写原因，作为该得分的最新备注） */
  active: z.boolean(),
  /** 归档原因（归档时必填，1~100 字） */
  archiveReason: z.string().trim().min(1).max(100).optional(),
  /** 恢复原因（恢复时必填，1~100 字；包装后追加到流水备注，不覆盖原备注） */
  restoreReason: z.string().trim().min(1).max(100).optional(),
  /** 恢复/修正时可选的新分值（不传 = 保留原分值） */
  point: z.number().optional(),
  /** 恢复/修正时可选的新积分模板 id（不传 = 保留原模板） */
  pointTemplateId: z.string().optional(),
  /** 恢复/修正时可选的新时段 id（不传 = 保留原时段） */
  timeSlotId: z.string().optional(),
  /** 恢复/修正时可选的新备注（不传 = 保留原备注，仅追加恢复/修正原因） */
  note: z.string().max(500).optional(),
  /** 恢复/修正时可选的新发生日期（ISO 字符串，如 2026-11-04；不传 = 保留原日期） */
  logDate: z.string().optional(),
});

/**
 * 归档/恢复/原地修正单条流水。
 * 校验、事务、余额重算、事件留痕与审计统一在 lib/point-log-change，
 * 与批量接口共用同一套语义。
 */
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const parsed = patchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { id } = await params;
    const result = await applyPointLogChange({ user: auth.user, logId: id, ...parsed.data });
    return ok({ log: result.log, balance: result.balance });
  } catch (e) {
    if (e instanceof PointLogChangeError) return fail(e.message, e.status);
    return handleError(e, "org/manage/point/log/[id]");
  }
}
