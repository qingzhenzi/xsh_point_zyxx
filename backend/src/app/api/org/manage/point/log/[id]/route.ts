import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canReadOrg, canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { lockBalance } from "@/lib/pglock";
import { notifyPointLogAdjusted } from "@/lib/notify";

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
});

/**
 * 归档/恢复单条流水（事务，余额同步）
 * 余额语义：Point.point = 全部 active 流水之和。
 * - 归档：该流水退出计算，余额重算 = SUM(active)
 * - 恢复：重新计入，余额重算
 * 幂等：状态相同时直接返回。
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
    const log = await prisma.pointLog.findUnique({ where: { id } });
    if (!log) return fail("流水不存在", 404);
    const wr = await canWriteOrg(auth.user, log.orgId, "org.point.log");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织流水
    // 操作人成员档案（事件留痕展示用；可空：未绑定成员）
    const operatorMemberId = (
      await prisma.orgMember.findFirst({ where: { orgId: log.orgId, userId: auth.user.id }, select: { id: true } })
    )?.id ?? null;

    const { active, archiveReason, restoreReason } = parsed.data;
    if (!active && !archiveReason) return fail("归档必须填写原因", 400);
    if (active && !restoreReason) return fail("恢复必须填写原因", 400);

    if (log.active === active) {
      // 幂等
      const balance = (await prisma.point.findUnique({ where: { orgMemberId: log.orgMemberId } }))?.point ?? 0;
      return ok({ log, balance });
    }

    const result = await prisma.$transaction(async (tx) => {
      // 按成员串行化余额读改写（与发分路径互斥，防止并发丢更新）
      await lockBalance(tx, log.orgMemberId);
      const updated = await tx.pointLog.update({
        where: { id },
        data: {
          active,
          ...(active
            ? { archiveReason: null, note: [log.note, `恢复：${restoreReason}`].filter(Boolean).join("；").slice(0, 200) } // 恢复原因包装后追加，不覆盖原备注
            : { archiveReason: archiveReason! }),
        },
        include: {
          orgMember: { select: { id: true, name: true } },
          pointTemplate: { select: { id: true, name: true, point: true } },
          timeSlot: { select: { id: true, name: true, startTime: true, endTime: true } },
          attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true } },
        },
      });
      // 变动留痕：归档/恢复事件（对齐考勤事件流，恢复原因同时已在备注中）
      await tx.pointLogEvent.create({
        data: {
          orgId: log.orgId,
          logId: id,
          type: active ? "restore" : "archive",
          content: active ? restoreReason! : archiveReason!,
          operatorUserId: auth.user.id,
          operatorMemberId,
          operatorName: auth.user.name,
        },
        select: { id: true },
      });
      // 重算余额 = SUM(active 流水)（自动修复历史不一致）
      const sum = await tx.pointLog.aggregate({
        _sum: { point: true },
        where: { orgMemberId: log.orgMemberId, active: true },
      });
      const balance = sum._sum.point ?? 0;
      await tx.point.upsert({
        where: { orgMemberId: log.orgMemberId },
        create: { orgId: log.orgId, orgMemberId: log.orgMemberId, point: balance },
        update: { point: balance },
      });
      return { log: updated, balance };
    }, { timeout: 30_000, maxWait: 10_000 });

    await recordAudit({
      ...userOperator(auth.user),
      orgId: result.log.orgId,
      scope: "pointLog",
      action: active ? "restore" : "archive",
      targetType: "积分流水",
      targetId: result.log.id,
      detail: briefDetail({ point: result.log.point, memberName: result.log.orgMember?.name, archiveReason, restoreReason, balanceAfter: result.balance }),
    });

    // 通知被操作成员绑定账号（归档/恢复 → 余额变动；受 pointChange 订阅控制，队列异步失败不阻断）
    notifyPointLogAdjusted({
      orgId: result.log.orgId,
      orgMemberId: log.orgMemberId,
      point: log.point,
      archived: !active,
      archiveReason: active ? null : archiveReason ?? null,
      balanceAfter: result.balance,
      operatorName: auth.user.name,
    }).catch(() => {});

    return ok(result);
  } catch (e) {
    return handleError(e, "org/manage/point/log/[id]");
  }
}
