import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { lockBalance } from "@/lib/pglock";
import { roundPoint } from "@/lib/point";

const schema = z.object({
  orgId: z.string().min(1),
});

/**
 * 按流水重算组织全部成员余额（Point.point = SUM(active 流水)）。
 * 用于修复历史遗留的余额与流水不一致；发分/归档路径已是覆盖式写入，正常不再漂移。
 * 返回调整明细（仅列出发生变化的成员，最多 50 条）。
 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = schema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { orgId } = parsed.data;

    const wr = await canWriteOrg(auth.user, orgId, "org.point.log");
    if (!wr.ok) return fail(wr.error, wr.status);

    // 组织全部成员（含归档，归档成员流水仍计入余额）
    const members = await prisma.orgMember.findMany({
      where: { orgId },
      select: { id: true, name: true, point: { select: { point: true } } },
    });

    const sums = await prisma.pointLog.groupBy({
      by: ["orgMemberId"],
      where: { orgId, active: true },
      _sum: { point: true },
    });
    const sumMap = new Map(sums.map((s) => [s.orgMemberId, s._sum.point ?? 0]));

    const changed: { name: string; before: number; after: number }[] = [];
    const org = await prisma.org.findUnique({ where: { id: orgId }, select: { name: true } });

    for (const m of members) {
      const before = m.point?.point ?? 0;
      const after = sumMap.get(m.id) ?? 0;
      if (before === after) continue;
      // 锁内重新聚合再覆盖写，避免与并发发分/归档互相覆盖
      const balance = await prisma.$transaction(async (tx) => {
        await lockBalance(tx, m.id);
        const fresh = await tx.pointLog.aggregate({
          _sum: { point: true },
          where: { orgMemberId: m.id, active: true },
        });
        const value = roundPoint(fresh._sum.point ?? 0);
        await tx.point.upsert({
          where: { orgMemberId: m.id },
          create: { orgId, orgMemberId: m.id, point: value },
          update: { point: value },
        });
        return value;
      }, { timeout: 30_000, maxWait: 10_000 });
      changed.push({ name: m.name, before, after: balance });
      if (changed.length >= 50) break;
    }

    // 有成员余额行但已不在成员表（脏数据孤儿行）：直接清掉
    const idSet = new Set(members.map((m) => m.id));
    const pointRows = await prisma.point.findMany({ where: { orgId }, select: { orgMemberId: true } });
    const orphan = pointRows.filter((r) => !idSet.has(r.orgMemberId));
    if (orphan.length) {
      await prisma.point.deleteMany({ where: { orgMemberId: { in: orphan.map((o) => o.orgMemberId) } } });
    }

    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "pointLog",
      action: "recalc",
      targetType: "成员余额",
      targetId: orgId,
      targetLabel: org?.name ?? orgId,
      detail: briefDetail({ scanned: members.length, fixed: changed.length, orphanRemoved: orphan.length }),
    });

    return ok({ scanned: members.length, fixed: changed.length, orphanRemoved: orphan.length, changed });
  } catch (e) {
    return handleError(e, "org/manage/point/recalc");
  }
}
