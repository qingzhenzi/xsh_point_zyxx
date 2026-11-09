import { z } from "zod";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { lockBalance } from "@/lib/pglock";
import { roundPoint } from "@/lib/point";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { notifyPointLogTx, notifyPointRequestResult } from "@/lib/notify";

/**
 * 积分申请审核（需权限点 org.point.review）
 * - 通过：事务内原子认领（仅 open 可审）→ 锁余额 → 写流水（关联申请模板/来源申请）→ 回写余额 → 通知申请人积分变动
 * - 驳回：更新状态与审核意见 → 通知申请人
 * 审核人可调整实际发放分值（有模板时仍受模板 min/max 约束，固定分模板不可改）。
 */

type Client = Prisma.TransactionClient | PrismaClient;

const reviewSchema = z.object({
  result: z.enum(["approved", "rejected"]),
  /** 实际发放分值（仅通过时可传；空 = 按申请分值） */
  point: z.number().min(-100000, "分值不能低于 -100000").max(100000, "分值不能超过 100000").optional(),
  /** 审核意见（驳回建议必填，方便申请人理解原因） */
  reviewContent: z.string().trim().max(500, "审核意见最多 500 字").optional(),
});

/** 按积分申请发放积分（不走模板发放函数：支持自定义申请；事务内调用，失败抛错回滚） */
async function issueRequestPoints(
  client: Client,
  args: {
    orgId: string;
    orgMemberId: string;
    point: number;
    templateId: string | null;
    templateName: string | null;
    requestId: string;
    /** 附注（申请说明/审核意见），拼在「积分申请（模板）」后 */
    note?: string | null;
    /** 业务发生日期 = 申请提交日 */
    logDate?: Date | null;
    operator: { id: string; name: string };
  }
): Promise<{ logId: string; balanceAfter: number }> {
  const orgMember = await client.orgMember.findFirst({ where: { id: args.orgMemberId, orgId: args.orgId } });
  if (!orgMember) throw new Error("组织成员不存在");
  if (!orgMember.active) throw new Error("成员已归档，无法发放积分");

  // 余额以流水为准：先按成员加锁（与发分/归档路径互斥），再聚合 SUM(active 流水)（不含本次），写流水、覆盖式回写余额
  await lockBalance(client, args.orgMemberId);
  const sumAgg = await client.pointLog.aggregate({
    _sum: { point: true },
    where: { orgMemberId: args.orgMemberId, active: true },
  });
  const balance = roundPoint(sumAgg._sum.point ?? 0);
  const snapshot = {
    memberName: orgMember.name,
    source: "积分申请",
    requestId: args.requestId,
    ...(args.templateName ? { templateName: args.templateName } : {}),
    balanceBefore: balance,
    balanceAfter: roundPoint(balance + args.point),
    operator: { id: args.operator.id, name: args.operator.name },
  };
  const log = await client.pointLog.create({
    data: {
      orgId: args.orgId,
      orgMemberId: args.orgMemberId,
      point: args.point,
      note: [
        args.templateName ? `积分申请（${args.templateName}）` : "积分申请",
        args.note ?? null,
      ].filter(Boolean).join("｜"),
      ...(args.logDate && { logDate: args.logDate }),
      active: true,
      snapshot: snapshot as unknown as Prisma.InputJsonValue,
      ...(args.templateId ? { pointTemplateId: args.templateId } : {}),
    },
  });
  const newBalance = roundPoint(balance + args.point);
  await client.point.upsert({
    where: { orgMemberId: args.orgMemberId },
    create: { orgId: args.orgId, orgMemberId: args.orgMemberId, point: newBalance },
    update: { point: newBalance },
  });
  // 积分变动通知（与流水同事务入队；失败不阻断）
  await notifyPointLogTx(client, {
    orgId: args.orgId,
    orgMemberId: args.orgMemberId,
    point: args.point,
    note: [args.templateName ? `积分申请（${args.templateName}）` : "积分申请", args.note].filter(Boolean).join("；"),
    templateName: args.templateName,
    logDate: args.logDate ?? null,
    balanceBefore: balance,
    balanceAfter: newBalance,
    operatorName: args.operator.name,
  });
  return { logId: log.id, balanceAfter: newBalance };
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  let notified = false;
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;
    const parsed = reviewSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { result, point, reviewContent } = parsed.data;
    if (result === "rejected" && !reviewContent) return fail("驳回时请填写审核意见，方便申请人补充材料或理解原因", 400);
    if (point != null && result !== "approved") return fail("仅审核通过时可调整发放分值", 400);

    const row = await prisma.pointRequest.findUnique({
      where: { id },
      include: {
        pointTemplate: { select: { name: true, minPoint: true, maxPoint: true, point: true } },
        orgMember: { select: { id: true, name: true, user: { select: { id: true } } } },
        submitter: { select: { id: true } },
      },
    });
    if (!row) return fail("申请不存在", 404);
    if (row.status !== "open") return fail("该申请已被处理（或已撤销），请刷新列表", 409);

    // 归属组织与「积分审核」权限校验（申请查出后按其 orgId）
    const wr2 = await canWriteOrg(auth.user, row.orgId, "org.point.review");
    if (!wr2.ok) return fail(wr2.error, wr2.status);

    // 审核人成员身份（可空：owner 未绑定成员时仅记审核结果）
    const reviewer = await prisma.orgMember.findFirst({ where: { orgId: row.orgId, userId: auth.user.id } });

    // 分值调整校验（与模板约束一致）
    const finalPoint = point ?? row.point;
    if (row.pointTemplate) {
      const t = row.pointTemplate;
      if (t.minPoint == null && t.maxPoint == null) {
        if (finalPoint !== t.point) return fail(`模板「${t.name}」为固定分模板（${t.point} 分），不可调整分值`, 400);
      } else {
        if (t.minPoint != null && finalPoint < t.minPoint) return fail(`分值低于模板「${t.name}」下限 ${t.minPoint}`, 400);
        if (t.maxPoint != null && finalPoint > t.maxPoint) return fail(`分值超过模板「${t.name}」上限 ${t.maxPoint}`, 400);
      }
    }

    const operator = { id: auth.user.id, name: auth.user.name };
    let balanceAfter: number | null = null;

    const updated = await prisma.$transaction(async (tx) => {
      // 原子认领：仅 open → 目标状态（防多审核人并发双处理）
      const claimed = await tx.pointRequest.updateMany({
        where: { id, status: "open" },
        data: {
          status: result,
          reviewContent: reviewContent ?? null,
          reviewerOrgMemberId: reviewer?.id ?? null,
          reviewedAt: new Date(),
          ...(result === "approved" ? { issuedPoint: finalPoint } : {}),
        },
      });
      if (claimed.count === 0) throw new Error("该申请已被处理，请刷新列表");

      if (result !== "approved") return null;
      // 通过：发分（流水 + 余额 + 通知同事务）
      const issued = await issueRequestPoints(tx, {
        orgId: row.orgId,
        orgMemberId: row.orgMemberId,
        point: finalPoint,
        templateId: row.pointTemplateId,
        templateName: row.pointTemplate?.name ?? null,
        requestId: row.id,
        note: [
          row.content?.trim() ? `申请说明：${row.content.trim()}` : "",
          reviewContent?.trim() ? `审核意见：${reviewContent.trim()}` : "",
        ].filter(Boolean).join("｜") || null,
        logDate: row.logDate ?? row.createdAt,
        operator,
      });
      // 回写落地流水与实际发放分值（溯源）
      await tx.pointRequest.update({ where: { id }, data: { pointLogId: issued.logId } });
      balanceAfter = issued.balanceAfter;
      return issued;
    });

    await recordAudit({
      ...userOperator(auth.user),
      orgId: row.orgId,
      scope: "pointRequest",
      action: "review",
      targetType: "积分申请",
      targetId: row.id,
      targetLabel: row.orgMember.name,
      detail: briefDetail({ result, requestPoint: row.point, issuedPoint: result === "approved" ? finalPoint : null, balanceAfter, template: row.pointTemplate?.name ?? null, reviewContent: reviewContent ?? null }),
    });

    // 通知积分对象 + 提交人（事务外；失败不阻断）
    notifyPointRequestResult(
      [row.orgMember.user?.id, row.submitter?.id],
      result === "approved",
      result === "approved" ? finalPoint : row.point,
      row.pointTemplate?.name ?? null,
      row.content,
      reviewContent ?? null,
      operator.name
    )
      .then(() => (notified = true))
      .catch(() => {});

    return ok({ id, result, issuedPoint: result === "approved" ? finalPoint : null, balanceAfter });
  } catch (e) {
    return handleError(e, "point-request/review");
  } finally {
    void notified;
  }
}
