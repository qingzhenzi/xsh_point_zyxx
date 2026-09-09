import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";
import { saveUpload, deleteStoredFile, MAX_ATTACHMENT_SIZE, MAX_ATTACHMENTS_PER_LOG } from "@/lib/storage";
import { ok, fail, handleError, zodMessage } from "@/lib/response";

const schema = z.object({
  orgId: z.string().min(1),
  orgUserId: z.string().min(1),
  action: z.enum(["add", "archive"]),
  point: z.number().int().optional(), // add 时必填，可正可负
  note: z.string().optional(),
  pointTemplateId: z.string().optional(), // 关联积分模板（可选）
  timeSlotId: z.string().optional(), // 关联时段（可选）
});

/**
 * 积分操作（事务保证余额与流水一致）
 * - add:     添加积分（point 正负），流水 active=true
 * - archive: 归档当前余额：生成一条负流水（active=false）并把余额清零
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

    const { orgId, orgUserId, action, point, note, pointTemplateId, timeSlotId } = parsed.data;
    if (!(await canManageOrg(auth.user, orgId))) return fail("无权操作该组织", 403);

    if (action === "add" && point === undefined) {
      return fail("添加积分时 point 必填", 400);
    }

    // 关联字段归属校验（不属于该组织则拒绝，避免脏关联）
    if (pointTemplateId) {
      const tpl = await prisma.pointTemplate.findFirst({ where: { id: pointTemplateId, orgId } });
      if (!tpl) return fail("积分模板不存在", 404);
    }
    if (timeSlotId) {
      const slot = await prisma.timeSlot.findFirst({ where: { id: timeSlotId, orgId } });
      if (!slot) return fail("时段不存在", 404);
    }

    const orgUser = await prisma.orgUser.findFirst({ where: { id: orgUserId, orgId } });
    if (!orgUser) return fail("组织用户不存在", 404);

    const result = await prisma.$transaction(async (tx) => {
      // 当前余额
      const current = await tx.point.findUnique({ where: { orgUserId } });
      const balance = current?.point ?? 0;

      if (action === "add") {
        const delta = point!;
        // 更新余额
        await tx.point.upsert({
          where: { orgUserId },
          create: { orgId, orgUserId, point: delta },
          update: { point: { increment: delta } },
        });
        // 写流水（记录来源模板与时段）
        const log = await tx.pointLog.create({
          data: {
            orgId,
            orgUserId,
            point: delta,
            note,
            active: true,
            ...(pointTemplateId && { pointTemplateId }),
            ...(timeSlotId && { timeSlotId }),
          },
        });
        return { balance: balance + delta, log };
      }

      // archive：清零并留档
      const log = await tx.pointLog.create({
        data: {
          orgId,
          orgUserId,
          point: -balance,
          note: note ?? "归档",
          active: false,
          ...(timeSlotId && { timeSlotId }),
        },
      });
      if (balance !== 0) {
        await tx.point.upsert({
          where: { orgUserId },
          create: { orgId, orgUserId, point: 0 },
          update: { point: 0 },
        });
      }
      return { balance: 0, log };
    });

    // 附件：先校验全部通过再落盘，随后写库（失败则清理已落盘文件，避免孤儿文件）
    let attachments: { fileName: string; fileSize: number; mimeType: string; storageKey: string }[] = [];
    if (form) {
      const files = form.getAll("files").filter((f): f is File => f instanceof File);
      if (files.length) {
        if (files.length > MAX_ATTACHMENTS_PER_LOG) {
          return fail(`附件数量不能超过 ${MAX_ATTACHMENTS_PER_LOG} 个`, 400);
        }
        for (const f of files) {
          if (f.size > MAX_ATTACHMENT_SIZE) return fail(`附件「${f.name}」超过 5MB 限制`, 400);
          if (f.size === 0) return fail(`附件「${f.name}」为空文件`, 400);
        }
        try {
          for (const f of files) attachments.push(await saveUpload(orgId, f));
          await prisma.pointLogAttachment.createMany({
            data: attachments.map((a) => ({ ...a, orgId, pointLogId: result.log.id })),
          });
        } catch (err) {
          await Promise.allSettled(attachments.map((a) => deleteStoredFile(a.storageKey)));
          throw err;
        }
      }
    }

    const logWithAttachments = await prisma.pointLog.findUnique({
      where: { id: result.log.id },
      include: { attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true } } },
    });
    return ok({ ...result, log: logWithAttachments });
  } catch (e) {
    return handleError(e, "org/manage/point/exec");
  }
}
