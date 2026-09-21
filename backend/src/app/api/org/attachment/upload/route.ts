import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { saveUpload, getMaxAttachmentSize, getMaxAttachmentsPerLog, assertOrgQuota } from "@/lib/storage";
import { ok, fail, handleError } from "@/lib/response";

/**
 * 附件独立上传（暂存）：先传后提。
 * 客户端逐个上传并展示进度，提交日程申请时以 attachmentIds 引用转正；
 * 暂存附件 24h 未引用由调度器自动清理。
 * 权限：该组织的已绑定成员（提交日程申请的人）。
 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const form = await req.formData().catch(() => null);
    if (!form) return fail("缺少表单数据", 400);
    const orgId = typeof form.get("orgId") === "string" ? (form.get("orgId") as string) : "";
    if (!orgId) return fail("缺少组织 id", 400);

    const mine = await prisma.orgMember.findFirst({ where: { orgId, userId: auth.user.id } });
    if (!mine) return fail("未绑定该组织的成员", 403);
    if (!mine.active) return fail("成员已归档，无法上传附件", 400);

    const file = form.get("file");
    if (!(file instanceof File)) return fail("缺少文件", 400);

    const maxSize = await getMaxAttachmentSize();
    if (file.size > maxSize) return fail(`附件「${file.name}」超过 ${Math.round(maxSize / 1024 / 1024)}MB 限制`, 400);
    if (file.size === 0) return fail("附件「" + file.name + "」为空文件", 400);

    // 秒传：同组织同用户 24h 内已有相同 hash 的暂存件 → 直接复用，不落盘、不受数量/配额限制
    const hashRaw = form.get("hash");
    const hash = typeof hashRaw === "string" && hashRaw.length === 64 && /^[0-9a-fA-F]{64}$/.test(hashRaw) ? hashRaw.toLowerCase() : null;
    if (hash) {
      const dup = await prisma.attachmentStaging.findFirst({
        where: { orgId, userId: auth.user.id, hash, createdAt: { gt: new Date(Date.now() - 24 * 60 * 60_000) } },
        orderBy: { createdAt: "desc" },
      });
      if (dup) return ok({ id: dup.id, fileName: dup.fileName, fileSize: dup.fileSize, mimeType: dup.mimeType, instant: true });
    }

    // 数量限制：该用户该组织未引用的暂存附件 + 配额
    const stagingCount = await prisma.attachmentStaging.count({ where: { orgId, userId: auth.user.id } });
    const maxCount = await getMaxAttachmentsPerLog();
    if (stagingCount >= maxCount) return fail(`未使用的上传附件最多保留 ${maxCount} 个，请先提交或删除`, 400);
    await assertOrgQuota(orgId, file.size);

    const saved = await saveUpload(orgId, file);
    const row = await prisma.attachmentStaging.create({
      data: {
        orgId,
        userId: auth.user.id,
        fileName: saved.fileName,
        fileSize: saved.fileSize,
        mimeType: saved.mimeType,
        storageKey: saved.storageKey,
        ...(hash && { hash }),
      },
    });
    return ok({ id: row.id, fileName: row.fileName, fileSize: row.fileSize, mimeType: row.mimeType, instant: false }, 201);
  } catch (e) {
    return handleError(e, "org/attachment/upload");
  }
}

/** 删除暂存附件（用户取消选择 / 替换文件时调用；仅本人可删） */
export async function DELETE(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    if (!id) return fail("缺少附件 id", 400);
    const row = await prisma.attachmentStaging.findUnique({ where: { id } });
    if (!row) return ok({ removed: true }); // 幂等
    if (row.userId !== auth.user.id) return fail("无权删除该附件", 403);
    await prisma.attachmentStaging.delete({ where: { id } });
    return ok({ removed: true });
  } catch (e) {
    return handleError(e, "org/attachment/upload");
  }
}
