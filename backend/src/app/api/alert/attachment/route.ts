import { prisma } from "@/lib/prisma";
import { requireUser, requireAccess, hasRole, ROLES } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import { saveUpload, getMaxAttachmentSize, getMaxAttachmentsPerLog, assertOrgQuota } from "@/lib/storage";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

/**
 * 上传公告附件（multipart/form-data）
 * - 字段 alertId：公告 id
 * - 字段 files：附件，可多个（单个大小 ≤ upload_max_size_mb，公告附件总数 ≤ upload_max_count）
 * 权限：系统公告（orgId 空）需 admin+；组织公告需 superadmin 或组织 owner。
 */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const form = await req.formData().catch(() => null);
    if (!form) return fail("请求必须是 multipart/form-data", 400);
    const alertId = form.get("alertId");
    if (typeof alertId !== "string" || !alertId) return fail("缺少 alertId 字段", 400);

    const alert = await prisma.alert.findUnique({ where: { id: alertId } });
    if (!alert) return fail("公告不存在", 404);

    // 系统公告：admin+；组织公告：superadmin 或 owner（与 PATCH /alert/[id] 一致）
    if (!alert.orgId) {
      const access = await requireAccess("alert.manage", "admin", "无权管理系统公告");
      if (!access.ok) return fail(access.error, access.status);
    } else if (!hasRole(auth.user.prems, ROLES.superadmin)) {
      const org = await prisma.org.findUnique({ where: { id: alert.orgId } });
      if (!org || org.ownerUserId !== auth.user.id) return fail("无权操作该公告", 403);
    }

    const files = form.getAll("files").filter((f): f is File => f instanceof File);
    if (!files.length) return fail("未选择任何文件", 400);

    // 附件可见性：可选公开。默认系统公告公开、组织公告仅组织内；上传时可显式指定 public=1/0 覆盖
    const publicRaw = form.get("public");
    let isPublic = !alert.orgId;
    if (typeof publicRaw === "string" && publicRaw !== "") isPublic = publicRaw === "1" || publicRaw === "true";

    const maxSize = await getMaxAttachmentSize();
    const maxCount = await getMaxAttachmentsPerLog();
    const existing = await prisma.alertAttachment.count({ where: { alertId } });
    if (existing + files.length > maxCount) {
      return fail(`附件数量超出限制（公告最多 ${maxCount} 个）`, 400);
    }
    let totalBytes = 0;
    for (const f of files) {
      if (f.size > maxSize) return fail(`附件「${f.name}」超过 ${Math.round(maxSize / 1024 / 1024)}MB 限制`, 400);
      totalBytes += f.size;
    }

    // 组织公告计入组织附件配额；系统公告不入配额
    if (alert.orgId) await assertOrgQuota(alert.orgId, totalBytes);

    const created = [];
    for (const f of files) {
      const saved = await saveUpload(alert.orgId ?? "system", f);
      created.push(await prisma.alertAttachment.create({ data: { alertId, isPublic, ...saved } }));
    }

    await recordAudit({
      ...userOperator(auth.user),
      orgId: alert.orgId,
      scope: "alert",
      action: "update",
      targetType: alert.orgId ? "组织公告" : "系统公告",
      targetId: alert.id,
      detail: briefDetail({ attachments: `+${created.length}` }),
    });

    return ok(created, 201);
  } catch (e) {
    return handleError(e, "alert/attachment");
  }
}
