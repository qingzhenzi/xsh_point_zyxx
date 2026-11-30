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

const schema = z.object({
  orgId: z.string().min(1),
  orgMemberId: z.string().min(1),
  action: z.literal("add"), // 仅发放/扣除；流水归档走 PATCH /point/log/[id]
  point: z.number(), // 可正可负，支持小数；0 合法（仅记录操作，不改变余额）
  note: z.string().max(500).optional(),
  pointTemplateId: z.string().optional(), // 关联积分模板（可选）
  timeSlotId: z.string().optional(), // 关联时段（可选）
  /** 业务发生日期（ISO 字符串，如 2026-11-04；空 = 入账时间） */
  logDate: z.string().optional(),
});

/**
 * 积分操作（事务保证余额与流水一致）
 * - add: 添加积分（point 正负），流水 active=true
 *
 * 归档语义：流水归档（active=false）表示该笔不进入余额计算，
 * 见 PATCH /org/manage/point/log/[id]，余额 = 全部 active 流水之和。
 *
 * 支持两种请求体：
 * - application/json：纯 JSON（无附件，向后兼容）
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

    const { orgId, orgMemberId, action, point, note, pointTemplateId, timeSlotId, logDate } = parsed.data;
    const wr = await canWriteOrg(auth.user, orgId, "org.point.exec");
    if (!wr.ok) return fail(wr.error, wr.status); // 无权操作该组织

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

    // 业务发生日期：解析 ISO 日期字符串（如 2026-11-04），按当日 00:00 入库；空 = 入账时间
    let logDateValue: Date | null = null;
    if (logDate) {
      const d = new Date(`${logDate}T00:00:00`);
      if (isNaN(d.getTime())) return fail("发生日期格式非法", 400);
      logDateValue = d;
    }

    const orgMember = await prisma.orgMember.findFirst({ where: { id: orgMemberId, orgId } });
    if (!orgMember) return fail("组织用户不存在", 404);
    if (!orgMember.active) return fail("成员已归档，无法操作积分", 400);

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

    // 快照：成员当时的组及组内工作（含已归档组，记录历史事实）
    const groupMembers = await prisma.groupMember.findMany({
      where: { orgMemberId },
      include: {
        groupPreset: { select: { name: true } },
        workTemplate: { select: { name: true } },
      },
    });

    const delta = point;

    const result = await prisma.$transaction(async (tx) => {
      // 按成员串行化余额读改写（PG 并发安全，替代 SQLite 时代的串行写）
      // 高并发同成员时会在锁上排队，放宽默认 5s 事务超时
      await lockBalance(tx, orgMemberId);
      // 余额以流水为准：覆盖式写入 = 全部 active 流水之和 + 本次变动
      // （事务内聚合 + 成员级咨询锁，保证 Point.point ≡ SUM(active)；归档路径同规则）
      const sum = await tx.pointLog.aggregate({
        _sum: { point: true },
        where: { orgMemberId, active: true },
      });
      const balance = roundPoint((sum._sum.point ?? 0) + delta);
      await tx.point.upsert({
        where: { orgMemberId },
        create: { orgId, orgMemberId, point: balance },
        update: { point: balance },
      });
      // 当时状态快照（详情页优先展示快照，旧流水回退实时关联）
      const snapshot = {
        memberName: orgMember.name,
        groups: groupMembers.map((gm) => ({ name: gm.groupPreset.name, work: gm.workTemplate?.name ?? null })),
        ...(tpl && { templateName: tpl.name, templatePoint: tpl.point }),
        ...(slot && {
          timeSlotName: slot.name,
          ...(slot.startTime && slot.endTime && { timeSlotRange: `${slot.startTime}~${slot.endTime}` }),
        }),
        balanceBefore: roundPoint(balance - delta),
        balanceAfter: balance,
        operator: { id: auth.user.id, name: auth.user.name },
      };
      // 写流水（记录来源模板与时段）
      const log = await tx.pointLog.create({
        data: {
          orgId,
          orgMemberId,
          point: delta,
          note,
          active: true,
          ...(logDateValue && { logDate: logDateValue }),
          snapshot: snapshot as unknown as Prisma.InputJsonValue,
          ...(pointTemplateId && { pointTemplateId }),
          ...(timeSlotId && { timeSlotId }),
        },
      });
      return { balance, log };
    }, { timeout: 30_000, maxWait: 10_000 });

    // 附件落盘（预检已在事务前通过）：失败则清理已落盘文件，避免孤儿文件
    let attachments: { fileName: string; fileSize: number; mimeType: string; storageKey: string }[] = [];
    if (pendingFiles.length) {
      try {
        for (const f of pendingFiles) attachments.push(await saveUpload(orgId, f));
        await prisma.pointLogAttachment.createMany({
          data: attachments.map((a) => ({ ...a, orgId, pointLogId: result.log.id })),
        });
      } catch (err) {
        await Promise.allSettled(attachments.map((a) => deleteStoredFile(a.storageKey)));
        throw err;
      }
    }

    const logWithAttachments = await prisma.pointLog.findUnique({
      where: { id: result.log.id },
      include: { attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true } } },
    });

    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "point",
      action: "exec",
      targetType: "积分发放",
      targetId: orgMemberId,
      targetLabel: orgMember.name,
      detail: briefDetail({ point, note, balanceAfter: result.balance, template: tpl?.name, timeSlotId }),
    });

    // 邮件通知：积分变动（成员绑定了账号且订阅开启时入队）
    notifyPointLog({
      orgMemberId,
      orgId,
      point: point!,
      note: note ?? null,
      templateName: tpl?.name ?? null,
      slotName: slot?.name ?? null,
      logDate: logDateValue,
      balanceBefore: roundPoint(result.balance - point),
      balanceAfter: result.balance,
      operatorName: auth.user.name,
    }).catch((err) => console.error("[notify] 积分变动邮件入队失败:", err));

    return ok({ ...result, log: logWithAttachments });
  } catch (e) {
    return handleError(e, "org/manage/point/exec");
  }
}
