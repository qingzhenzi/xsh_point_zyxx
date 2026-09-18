import { mkdir, writeFile, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { BizError } from "@/lib/response";
import { getSetting } from "@/lib/settings";

/** 默认值：设置项未配置时生效（可在系统设置在线调整） */
export const MAX_ATTACHMENT_SIZE = 5 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_LOG = 5;
export const ORG_ATTACHMENT_QUOTA = 200 * 1024 * 1024;

function parseMbSetting(raw: string, fallbackBytes: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n * 1024 * 1024 : fallbackBytes;
}

/** 单文件大小上限（系统设置 upload_max_size_mb，默认 5MB） */
export async function getMaxAttachmentSize(): Promise<number> {
  return parseMbSetting(await getSetting("upload_max_size_mb"), MAX_ATTACHMENT_SIZE);
}

/** 单次附件数量上限（系统设置 upload_max_count，默认 5） */
export async function getMaxAttachmentsPerLog(): Promise<number> {
  const n = Number(await getSetting("upload_max_count"));
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : MAX_ATTACHMENTS_PER_LOG;
}

/** 组织附件总配额字节数（系统设置 upload_org_quota_mb，默认 200MB） */
export async function getOrgQuotaBytes(): Promise<number> {
  return parseMbSetting(await getSetting("upload_org_quota_mb"), ORG_ATTACHMENT_QUOTA);
}

/** 附件存储根目录（可用 UPLOAD_DIR 环境变量覆盖），默认 backend/uploads */
export function uploadRoot(): string {
  return process.env.UPLOAD_DIR || path.join(process.cwd(), "uploads");
}

/** 清理文件名：去路径分隔符与控制字符，保留中文等可读部分 */
function sanitizeFileName(name: string): string {
  const base = name.replace(/[\\/]+/g, "_").replace(/[\x00-\x1f]/g, "").trim();
  return base.slice(0, 200) || "unnamed";
}

/** 扩展名（含点，小写）；无扩展名返回空串 */
function extOf(name: string): string {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(name);
  return m ? "." + m[1].toLowerCase() : "";
}

export interface SavedFile {
  fileName: string; // 原始文件名（展示用）
  fileSize: number;
  mimeType: string;
  storageKey: string; // 相对 uploadRoot 的存储路径（POSIX 风格）
}

/**
 * 组织附件配额检查：本次上传前调用，组织已有附件总大小 + 本次总大小超过配额时拒绝。
 * 三个 aggregate 走 orgId/alert.orgId 索引，开销可忽略。
 */
export async function assertOrgQuota(orgId: string, incomingBytes: number): Promise<void> {
  const [logSum, eventSum, alertSum, quota] = await Promise.all([
    prisma.pointLogAttachment.aggregate({ where: { orgId }, _sum: { fileSize: true } }),
    prisma.scheduleChangeEventAttachment.aggregate({ where: { orgId }, _sum: { fileSize: true } }),
    prisma.alertAttachment.aggregate({ where: { alert: { orgId } }, _sum: { fileSize: true } }),
    getOrgQuotaBytes(),
  ]);
  const used = (logSum._sum.fileSize ?? 0) + (eventSum._sum.fileSize ?? 0) + (alertSum._sum.fileSize ?? 0);
  if (used + incomingBytes > quota) {
    throw new BizError(`组织附件空间已满（已用 ${Math.ceil(used / 1024 / 1024)}MB / 上限 ${Math.round(quota / 1024 / 1024)}MB），请联系管理员清理后重试`, 400);
  }
}

/** 保存上传文件到 {root}/{orgId}/{随机id}{ext}，返回附件元数据 */
export async function saveUpload(orgId: string, file: File): Promise<SavedFile> {
  const safeName = sanitizeFileName(file.name || "unnamed");
  const ext = extOf(safeName);
  const key = `${orgId}/${Date.now().toString(36)}-${randomBytes(8).toString("hex")}${ext}`;
  const abs = path.join(uploadRoot(), key);
  await mkdir(path.dirname(abs), { recursive: true });
  const buf = Buffer.from(await file.arrayBuffer());
  await writeFile(abs, buf);
  return {
    fileName: safeName,
    fileSize: buf.length,
    mimeType: file.type || "application/octet-stream",
    storageKey: key,
  };
}

/** 读取已存附件；文件缺失返回 null */
export async function readStoredFile(storageKey: string): Promise<Buffer | null> {
  // 防目录穿越：storageKey 必须在根目录内
  const abs = path.resolve(uploadRoot(), storageKey);
  if (!abs.startsWith(path.resolve(uploadRoot()) + path.sep)) return null;
  try {
    return await readFile(abs);
  } catch {
    return null;
  }
}

/** 删除已存附件（不存在时静默成功） */
export async function deleteStoredFile(storageKey: string): Promise<void> {
  const abs = path.resolve(uploadRoot(), storageKey);
  if (!abs.startsWith(path.resolve(uploadRoot()) + path.sep)) return;
  await unlink(abs).catch(() => {});
}
