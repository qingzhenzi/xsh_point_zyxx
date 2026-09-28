import { ok, handleError } from "@/lib/response";
import { guardPublic } from "@/lib/ratelimit";
import { getMaxAttachmentSize, getMaxAttachmentsPerLog } from "@/lib/storage";

/**
 * 上传限制（免登录）：附件单文件上限（MB）与单次数量上限，来自系统设置。
 * 供登录页/组织端/移动端在上传前的预检与提示文案使用，改动即时生效。
 */
export async function GET(req: Request) {
  try {
    const blocked = await guardPublic(req);
    if (blocked) return blocked;
    const [maxSize, maxCount] = await Promise.all([getMaxAttachmentSize(), getMaxAttachmentsPerLog()]);
    return ok({ maxSizeMb: Math.round(maxSize / 1024 / 1024), maxCount });
  } catch (e) {
    return handleError(e, "public/upload-limits");
  }
}
