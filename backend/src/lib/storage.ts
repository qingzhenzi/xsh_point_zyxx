import { mkdir, writeFile, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";

/** 附件大小上限：5MB */
export const MAX_ATTACHMENT_SIZE = 5 * 1024 * 1024;
/** 单条流水附件数量上限 */
export const MAX_ATTACHMENTS_PER_LOG = 5;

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
