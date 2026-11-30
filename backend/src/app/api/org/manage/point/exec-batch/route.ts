import { z } from "zod";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { saveUpload, deleteStoredFile, getMaxAttachmentSize, getMaxAttachmentsPerLog, assertOrgQuota } from "@/lib/storage";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { notifyPointLog } from "@/lib/notify";
import { lockBalance } from "@/lib/pglock";
import { roundPoint } from "@/lib/point";

/** 单次批量上限（与批量创建成员一致） */
const MAX_MEMBERS = 200;

const schema = z.object({
  orgId: z.string().min(1),
  /** 目标成员 id 集合（内部自动去重） */
  orgMemberIds: z.array(z.string().min(1)).min(1, "请至少选择一名成员").max(MAX_MEMBERS, `单次最多操作 ${MAX_MEMBERS} 名成员`),
  action: z.literal("add"), // 仅发放/扣除；流水归档走 PATCH /point/log/[id]
  point: z.number(), // 可正可负，支持小数；0 合法（仅记录操作，不改变余额）；全员同一分值
  note: z.string().max(500).optional(),
  pointTemplateId: z.string().optional(), // 关联积分模板（可选，全员同一模板）
  timeSlotId: z.string().optional(), // 关联时段（可选，全员同一时段）
  /** 业务发生日期（ISO 字符串，如 2026-11-04；空 = 入账时间） */
  logDate: z.string().optional(),
});

/**
 * 批量积分操作（单请求完成整批，集合提交）
 * - 一个事务内为全部有效成员写入流水并更新余额，余额语义与单发一致：Point.point ≡ SUM(active 流水)
 * - 不存在/已归档的成员跳过（skipped 返回原因），其余成员正常发放
 * - 附件：同一组附件挂到每名成员的流水（文件只落盘一次，多条附件记录共享 storageKey）
 *
 * 支持两种请求体（与单发 exec 相同）：
 * - application/json：纯 JSON（无附件）
 * - multipart/form-data：字段 data = JSON 字符串，files = 附件（单个 ≤ 5MB，≤ 5 个）
 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    let parsedBody: unknown;
    let form: FormData | null = null;
    const contentType = req.headers.get("content-type") ?? "";
    if (contentType.includes("multipart/form-data")) {
      form = await req.formData();
      const raw = form.get("data");
      if (typeof raw !== "string") return fail("缺少 data 字段", 400);
      try {
        parsedBody = JSON.parse(raw);
      } catch {
        return fail("data 字段必须是合法 JSON", 400);
      }
    } else {
      parsedBody = await req.json().catch(() => null);
    }
    const parsed = schema.safeParse(parsedBody);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgId, action, point, note, pointTemplateId, timeSlotId, logDate } = parsed.data;
    const wr = await canWriteOrg(auth.user, orgId, "org.point.exec");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

    // 去重（保留首次出现顺序），重复项记入 skipped
    const seen = new Set<string>();
    const uniqueIds: string[] = [];
    const skipped: { orgMemberId: string; name: string | null; reason: string }[] = [];
    for (const id of parsed.data.orgMemberIds) {
      if (seen.has(id)) {
        if (!skipped.some((s) => s.orgMemberId === id)) skipped.push({ orgMemberId: id, name: null, reason: "请求中重复" });
        continue;
      }
      seen.add(id);
      uniqueIds.push(id);
    }

    // 业务发生日期（可选）：与单发一致，格式非法直接拒绝
    let logDateValue: Date | null = null;
    if (logDate) {
      const d = new Date(`${logDate}T00:00:00`);
      if (isNaN(d.getTime())) return fail("发生日期格式非法", 400);
      logDateValue = d;
    }

    // 关联字段归属校验（不属于该组织则拒绝，避免脏关联）
    let tpl: { name: string; point: number } | null = null;
    if (pointTemplateId) {
      const found = await prisma.pointTemplate.findFirst({ where: { id: pointTemplateId, orgId } });
      if (!found) return fail("积分模板不存在", 404);
      if (!found.active) return fail("积分模板已归档", 400);
      // 服务端范围强校验：分值不得超出模板约束（0 分 = 仅记录操作，豁免）
      if (point !== 0) {
        if (found.minPoint == null && found.maxPoint == null) {
          if (point !== found.point) return fail(`模板「${found.name}」为固定分模板（${found.point} 分），分值需与模板一致`, 400);
        } else {
          if (found.minPoint != null && point < found.minPoint) return fail(`分值低于模板「${found.name}」下限 ${found.minPoint}`, 400);
          if (found.maxPoint != null && point > found.maxPoint) return fail(`分值超过模板「${found.name}」上限 ${found.maxPoint}`, 400);
        }
      }
      tpl = { name: found.name, point: found.point };
    }
    let slot: { name: string; startTime: string | null; endTime: string | null } | null = null;
    if (timeSlotId) {
      const found = await prisma.timeSlot.findFirst({ where: { id: timeSlotId, orgId } });
      if (!found) return fail("时段不存在", 404);
      slot = { name: found.name, startTime: found.startTime, endTime: found.endTime };
    }

    // 附件预检（在发分事务之前）：数量/大小/空文件/组织配额全部通过才执行事务，
    // 避免"积分已发但响应 400"的不一致（客户端重试会导致重复发分）
    let pendingFiles: File[] = [];
    if (form) {
      pendingFiles = form.getAll("files").filter((f): f is File => f instanceof File);
      if (pendingFiles.length) {
        const maxSize = await getMaxAttachmentSize();
        const maxCount = await getMaxAttachmentsPerLog();
        if (pendingFiles.length > maxCount) return fail(`附件数量不能超过 ${maxCount} 个`, 400);
        for (const f of pendingFiles) {
          if (f.size > maxSize) return fail(`附件「${f.name}」超过 ${Math.round(maxSize / 1024 / 1024)}MB 限制`, 400);
          if (f.size === 0) return fail(`附件「${f.name}」为空文件`, 400);
        }
        await assertOrgQuota(orgId, pendingFiles.reduce((s, f) => s + f.size, 0));
      }
    }

    // 目标成员校验：不存在的记 skipped，已归档的记 skipped，其余参与发放
    const members = await prisma.orgMember.findMany({
      where: { id: { in: uniqueIds }, orgId },
      select: { id: true, name: true, active: true },
    });
    const memberMap = new Map(members.map((m) => [m.id, m]));
    for (const id of uniqueIds) {
      const m = memberMap.get(id);
      if (!m) skipped.push({ orgMemberId: id, name: null, reason: "成员不存在" });
      else if (!m.active) skipped.push({ orgMemberId: id, name: m.name, reason: "成员已归档" });
    }
    const targets = uniqueIds.filter((id) => memberMap.get(id)?.active);
    if (!targets.length) {
      return ok({ results: [], skipped }, 200); // 无有效成员，直接返回跳过明细
    }

    // 快照：成员当时的组及组内工作（含已归档组，记录历史事实），一次查出全部目标成员
    const groupMembers = await prisma.groupMember.findMany({
      where: { orgMemberId: { in: targets } },
      include: {
        groupPreset: { select: { name: true } },
        workTemplate: { select: { name: true } },
      },
    });
    const gmByMember = new Map<string, { name: string; work: string | null }[]>();
    for (const gm of groupMembers) {
      const list = gmByMember.get(gm.orgMemberId) ?? [];
      list.push({ name: gm.groupPreset.name, work: gm.workTemplate?.name ?? null });
      gmByMember.set(gm.orgMemberId, list);
    }

    const delta = point;

    // 单事务完成整批：先按成员序加锁（串行化每个成员的余额读改写），再一次聚合全部目标成员的 active 流水总和，逐人更新余额 + 写流水
    const txResult = await prisma.$transaction(async (tx) => {
      await lockBalance(tx, targets);
      const sums = await tx.pointLog.groupBy({
        by: ["orgMemberId"],
        _sum: { point: true },
        where: { orgMemberId: { in: targets }, active: true },
      });
      const sumMap = new Map(sums.map((s) => [s.orgMemberId, s._sum.point ?? 0]));

      const results: { orgMemberId: string; name: string; balance: number; logId: string }[] = [];
      for (const id of targets) {
        const member = memberMap.get(id)!;
        const balance = roundPoint((sumMap.get(id) ?? 0) + delta);
        await tx.point.upsert({
          where: { orgMemberId: id },
          create: { orgId, orgMemberId: id, point: balance },
          update: { point: balance },
        });
        // 当时状态快照（详情页优先展示快照，旧流水回退实时关联）
        const snapshot = {
          memberName: member.name,
          groups: gmByMember.get(id) ?? [],
          ...(tpl && { templateName: tpl.name, templatePoint: tpl.point }),
          ...(slot && {
            timeSlotName: slot.name,
            ...(slot.startTime && slot.endTime && { timeSlotRange: `${slot.startTime}~${slot.endTime}` }),
          }),
          balanceBefore: roundPoint(balance - delta),
          balanceAfter: balance,
          batch: true,
          operator: { id: auth.user.id, name: auth.user.name },
        };
        const log = await tx.pointLog.create({
          data: {
            orgId,
            orgMemberId: id,
            point: delta,
            note,
            active: true,
            snapshot: snapshot as unknown as Prisma.InputJsonValue,
            ...(logDateValue && { logDate: logDateValue }),
            ...(pointTemplateId && { pointTemplateId }),
            ...(timeSlotId && { timeSlotId }),
          },
        });
        results.push({ orgMemberId: id, name: member.name, balance, logId: log.id });
      }
      return results;
    }, { timeout: 30_000, maxWait: 10_000 });

    // 附件落盘（预检已在事务前通过）：每个文件只存一份，为每条新流水各建一条附件记录；
    // 失败则清理已落盘文件，避免孤儿文件
    if (pendingFiles.length) {
      let attachments: { fileName: string; fileSize: number; mimeType: string; storageKey: string }[] = [];
      try {
        for (const f of pendingFiles) attachments.push(await saveUpload(orgId, f));
        await prisma.pointLogAttachment.createMany({
          data: txResult.flatMap((r) =>
            attachments.map((a) => ({ ...a, orgId, pointLogId: r.logId }))
          ),
        });
      } catch (err) {
        await Promise.allSettled(attachments.map((a) => deleteStoredFile(a.storageKey)));
        throw err;
      }
    }

    // 审计：逐人记录（与单发一致，detail 标记 batch）
    for (const r of txResult) {
      await recordAudit({
        ...userOperator(auth.user),
        orgId,
        scope: "point",
        action: "exec",
        targetType: "积分发放",
        targetId: r.orgMemberId,
        targetLabel: r.name,
        detail: briefDetail({ point, note, balanceAfter: r.balance, template: tpl?.name, timeSlotId, batch: true }),
      });
    }

    // 邮件通知：逐人入队（非阻断）
    for (const r of txResult) {
      notifyPointLog({
        orgMemberId: r.orgMemberId,
        orgId,
        point,
        note: note ?? null,
        templateName: tpl?.name ?? null,
        slotName: slot?.name ?? null,
        logDate: logDateValue,
        balanceBefore: roundPoint(r.balance - point),
        balanceAfter: r.balance,
        operatorName: auth.user.name,
      }).catch((err) => console.error("[notify] 积分变动邮件入队失败:", err));
    }

    return ok({ results: txResult, skipped }, 201);
  } catch (e) {
    return handleError(e, "org/manage/point/exec-batch");
  }
}
