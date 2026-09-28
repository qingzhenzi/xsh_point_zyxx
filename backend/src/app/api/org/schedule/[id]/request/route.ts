import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { saveUpload, deleteStoredFile, getMaxAttachmentSize, getMaxAttachmentsPerLog, assertOrgQuota } from "@/lib/storage";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { notifyReviewRequest } from "@/lib/notify";
import { getMyOrgMember } from "../../route";
import { assertOrgActive, canWriteOrg } from "@/lib/org";

const submitSchema = z.object({
  /** 申请人主张：done 完成 / failed 失败 */
  targetType: z.enum(["done", "failed"]),
  /** 申请针对的日程时段（多时段日程必选；每时段奖励/负奖励各限一次） */
  scheduleSlotId: z.string().optional(),
  /** 状态说明（展示标题） */
  title: z.string().trim().max(100).optional(),
  content: z.string().trim().max(2000).optional(),
  /** 期望发放分值（仅作参考；需在模板 min/max 范围内；实际发放 = 模板默认或审核人覆盖） */
  point: z.number().int().refine((v) => v !== 0, "积分不能为 0").optional(),
  /** 已独立上传的暂存附件 id 列表（先传后提；与 multipart files 二选一或混用） */
  attachmentIds: z.array(z.string()).max(10).optional(),
});

/**
 * 提交日程完成/失败申请（成员端；支持 multipart 附件：data=JSON 字符串，files=附件）。
 * 规则：
 * - 仅本人进行中（pending）且未归档的日程可提交；
 * - 已有受理中（open）申请时追加事件（若上一条提交尚未审核，则拒绝重复提交）；
 * - 驳回（getActive=failed）后申请保持 open，可直接再次提交。
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { id } = await params;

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
    const parsed = submitSchema.safeParse(parsedBody);
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { targetType, title, content, point } = parsed.data;

    const schedule = await prisma.schedule.findUnique({
      where: { id },
      include: {
        orgMember: { select: { id: true, name: true, active: true } },
        pointTemplate: { select: { id: true, name: true, point: true, minPoint: true, maxPoint: true } },
        failPointTemplate: { select: { id: true, name: true, point: true, minPoint: true, maxPoint: true } },
        slots: { orderBy: { createdAt: "asc" } },
      },
    });
    if (!schedule) return fail("日程不存在", 404);
    await assertOrgActive(schedule.orgId); // 组织已归档 → 不可操作
    const mine = await getMyOrgMember(schedule.orgId, auth.user.id);
    const isSelf = !!mine && schedule.orgMemberId === mine.id;
    // 代提交（代打卡）授权：日程管理员/审核员，或该日程单独配置的“代打卡人”（成员身份即可，无需管理权限）
    let viaManager = false;
    if (!isSelf) {
      const [wr, proxyRow] = await Promise.all([
        canWriteOrg(auth.user, schedule.orgId, ["org.schedule.manage", "org.schedule.review"]),
        mine ? prisma.scheduleProxySubmitter.findFirst({ where: { scheduleId: id, orgMemberId: mine.id } }) : Promise.resolve(null),
      ]);
      // 代打卡授权仅对启用中的成员身份生效：代打卡人被归档后授权自动失效（恢复后重新生效）
      if (!wr.ok && !(proxyRow && mine?.active)) {
        if (proxyRow && !mine?.active) return fail("你的代打卡授权已因成员归档失效", 403);
        return fail("无权操作该日程，且你未被授权代打卡", 403);
      }
      viaManager = wr.ok;
    }
    if (!schedule.active) return fail("该日程已归档", 400);
    if (schedule.status !== "pending") return fail("该日程已处理，无需提交申请", 400);
    // 归属成员归档：本人与代打卡人均不可再提交（避免给已归档成员发分；isSelf 时 orgMember 即本人）
    if (!schedule.orgMember?.active) return fail("日程归属成员已归档或不存在，无法提交申请", 400);

    // 附件预检（在申请事务之前）：multipart 附件数量/大小/空文件/组织配额全部通过才执行事务，
    // 避免“申请已落库但响应 400”留下半成品待审核申请
    let pendingFiles: File[] = [];
    const stagingIds = parsed.data.attachmentIds ?? [];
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
        await assertOrgQuota(schedule.orgId, pendingFiles.reduce((s, f) => s + f.size, 0));
      }
    }
    // 暂存附件预检：全部存在且归属当前用户（避免引用失败留下无附件申请）
    if (stagingIds.length) {
      const staged = await prisma.attachmentStaging.findMany({
        where: { id: { in: stagingIds }, orgId: schedule.orgId, userId: auth.user.id },
      });
      if (staged.length !== stagingIds.length) {
        return fail("部分上传附件已失效或不存在，请重新上传", 400);
      }
    }

    // 期望分值校验：配置了模板时受模板约束 —— 范围分模板校 min/max，固定分模板只允许等于模板分值
    const boundTpl = targetType === "done" ? schedule.pointTemplate : schedule.failPointTemplate;
    if (point != null && boundTpl) {
      if (boundTpl.minPoint == null && boundTpl.maxPoint == null) {
        if (point !== boundTpl.point) {
          return fail(`模板「${boundTpl.name}」为固定分模板（${boundTpl.point} 分），期望分值需为 ${boundTpl.point} 分或留空`, 400);
        }
      } else {
        const tooLow = boundTpl.minPoint != null && point < boundTpl.minPoint;
        const tooHigh = boundTpl.maxPoint != null && point > boundTpl.maxPoint;
        if (tooLow || tooHigh) {
          return fail(
            `期望分值需在模板「${boundTpl.name}」的 ${boundTpl.minPoint ?? "无下限"}~${boundTpl.maxPoint ?? "无上限"} 分范围内`,
            400
          );
        }
      }
    }

    // 多时段：必须指定时段，且每时段奖励/负奖励各限一次
    const slot = parsed.data.scheduleSlotId
      ? schedule.slots.find((s) => s.id === parsed.data.scheduleSlotId)
      : null;
    if (parsed.data.scheduleSlotId && !slot) return fail("所选时段不属于该日程", 400);
    if (!parsed.data.scheduleSlotId && schedule.slots.length > 1) {
      return fail("该日程包含多个时段，请选择要申请的时段", 400);
    }
    const targetSlot = slot ?? schedule.slots[0] ?? null;
    if (targetSlot) {
      if (targetType === "done" && targetSlot.rewardIssuedAt) {
        return fail("该时段已发放过奖励分，不可重复申请", 400);
      }
      if (targetType === "failed" && targetSlot.punishIssuedAt) {
        return fail("该时段已发放过负奖励分，不可重复申请", 400);
      }
    }

    // 受理中的申请：存在则追加事件；同一时段/日程有未审核提交时拒绝（避免重复提交刷屏）。
    // 申请按时段隔离：每时段一条独立申请记录（含无时段日程 scheduleSlotId=null 一条）；
    // 时段 A 审核中不阻塞时段 B 单独打卡，且各时段记录互不合并。
    const openRequest = await prisma.scheduleChangeRequest.findFirst({
      where: { scheduleId: id, status: "open", active: true, scheduleSlotId: targetSlot?.id ?? null },
      orderBy: { createdAt: "desc" },
    });
    if (openRequest) {
      const pendingCount = await prisma.scheduleChangeEvent.count({
        where: {
          requestId: openRequest.id,
          getActive: null,
          active: true,
          // 有时段：只锁该时段；无时段日程：锁整个日程
          ...(targetSlot ? { scheduleSlotId: targetSlot.id } : { scheduleSlotId: null }),
        },
      });
      if (pendingCount > 0) {
        return fail(targetSlot ? "该时段已有待审核的申请，请等待审核结果" : "已有待审核的申请，请等待审核结果", 400);
      }
    }

    const request = await prisma.$transaction(async (tx) => {
      const req0 =
        openRequest ??
        (await tx.scheduleChangeRequest.create({
          data: { orgId: schedule.orgId, scheduleId: id, scheduleSlotId: targetSlot?.id ?? null, status: "open" },
        }));
      await tx.scheduleChangeEvent.create({
        data: {
          orgId: schedule.orgId,
          requestId: req0.id,
          putActive: targetType,
          ...(targetSlot && { scheduleSlotId: targetSlot.id }),
          title: title ?? null,
          content: content ?? null,
          point: point ?? null,
          submitterUserId: auth.user.id,
          submitterName: auth.user.name,
        },
      });
      return req0;
    });

    // 附件落盘（预检已在事务前通过）：失败则清理已落盘文件，避免孤儿文件
    let attachments: { fileName: string; fileSize: number; mimeType: string; storageKey: string }[] = [];
    if (pendingFiles.length) {
      const lastEvent = await prisma.scheduleChangeEvent.findFirst({
        where: { requestId: request.id },
        orderBy: { createdAt: "desc" },
      });
      try {
        for (const f of pendingFiles) attachments.push(await saveUpload(schedule.orgId, f));
        await prisma.scheduleChangeEventAttachment.createMany({
          data: attachments.map((a) => ({ ...a, orgId: schedule.orgId, eventId: lastEvent!.id })),
        });
      } catch (err) {
        await Promise.allSettled(attachments.map((a) => deleteStoredFile(a.storageKey)));
        throw err;
      }
    }
    // 暂存附件转正：引用到本次提交的最新事件（文件已在独立上传时落盘，无需复制）
    if (stagingIds.length) {
      const lastEvent = await prisma.scheduleChangeEvent.findFirst({
        where: { requestId: request.id },
        orderBy: { createdAt: "desc" },
      });
      const staged = await prisma.attachmentStaging.findMany({
        where: { id: { in: stagingIds }, orgId: schedule.orgId, userId: auth.user.id },
      });
      await prisma.$transaction([
        prisma.scheduleChangeEventAttachment.createMany({
          data: staged.map((s) => ({
            orgId: s.orgId,
            eventId: lastEvent!.id,
            fileName: s.fileName,
            fileSize: s.fileSize,
            mimeType: s.mimeType,
            storageKey: s.storageKey,
          })),
        }),
        prisma.attachmentStaging.deleteMany({ where: { id: { in: staged.map((s) => s.id) } } }),
      ]);
    }

    await recordAudit({
      ...userOperator(auth.user),
      orgId: schedule.orgId,
      scope: "scheduleRequest",
      // 代提交（代打卡）走独立审计 action，可单独筛出审计；onBehalfOf 记被代成员
      action: isSelf ? "submit" : "submitProxy",
      targetType: "日程申请",
      targetId: request.id,
      detail: briefDetail({ scheduleId: schedule.id, scheduleTitle: schedule.title, targetType: parsed.data.targetType, scheduleSlotId: parsed.data.scheduleSlotId ?? null, point: parsed.data.point ?? null, attachments: attachments.length + stagingIds.length, ...(isSelf ? {} : { via: viaManager ? "manager" : "authorized", onBehalfOf: schedule.orgMember?.name ?? schedule.orgMemberId }) }),
    });

    // 邮件通知：待审核申请 → 组织内有日程审核权限的管理者
    notifyReviewRequest(schedule.orgId, auth.user.name, schedule.title, parsed.data.targetType, auth.user.name).catch(
      (err) => console.error("[notify] 审核请求邮件入队失败:", err)
    );
    const full = await prisma.scheduleChangeRequest.findUnique({
      where: { id: request.id },
      include: {
        events: {
          orderBy: { createdAt: "asc" },
          include: { attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true, createdAt: true } } },
        },
      },
    });
    return ok(full, 201);
  } catch (e) {
    return handleError(e, "org/schedule/[id]/request");
  }
}
