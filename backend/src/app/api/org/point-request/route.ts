import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg, canReadOrg } from "@/lib/org";
import { saveUpload, deleteStoredFile, getMaxAttachmentSize, getMaxAttachmentsPerLog, assertOrgQuota } from "@/lib/storage";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { notifyPointRequest } from "@/lib/notify";
import { getPagination } from "@/lib/pagination";

/**
 * 积分申请（成员自助提交；权限点 org.point.request 授权后开放，默认隐藏入口）
 * - POST 提交申请（multipart：data=JSON + files 附件，或纯 JSON + attachmentIds 暂存附件）
 * - GET  scope=mine 我的申请（分页）；scope=pending 待审列表（需 org.point.review）
 */

const submitSchema = z.object({
  orgId: z.string().min(1),
  /** 积分对象成员（给谁申请；部长/管理员可代他人申请，默认可传自己） */
  targetOrgMemberId: z.string().min(1),
  /** 申请模板（可空 = 自定义申请） */
  pointTemplateId: z.string().optional().nullable(),
  /** 申请分值（>0；有模板时受模板约束） */
  /** 申请分值：整数，0 也可（仅记录不加分）；选了模板时须在模板 min/max 范围内 */
  point: z.number().int().min(-100000, "分值不能低于 -100000").max(100000, "分值不能超过 100000"),
  /** 申请事由 */
  content: z.string().trim().max(2000, "事由最多 2000 字").optional(),
  /** 已独立上传的暂存附件 id 列表（先传后提） */
  attachmentIds: z.array(z.string()).max(10).optional(),
  /** 业务发生日期（ISO 字符串，如 2026-11-04；空 = 申请提交日） */
  logDate: z.string().optional(),
});

export async function POST(req: Request) {
  let createdId: string | null = null;
  let orgIdForCleanup: string | null = null;
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    // 解析 body（multipart 或 JSON）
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
    const { orgId, pointTemplateId, point, content, targetOrgMemberId, logDate } = parsed.data;
    const stagingIds = parsed.data.attachmentIds ?? [];

    // 权限：绑定账号且有「积分申请」权限点（owner / superadmin 天然全有）
    const wr = await canWriteOrg(auth.user, orgId, "org.point.request");
    if (!wr.ok) return fail(wr.error, wr.status);

    // 积分对象成员（有权限者可代他人申请；传自己 = 给自己申请）
    const target = await prisma.orgMember.findFirst({ where: { id: targetOrgMemberId, orgId } });
    if (!target) return fail("积分对象成员不存在", 404);
    if (!target.active) return fail("该成员已归档，无法为其申请积分", 400);

    // 模板校验（有模板时：分值受模板约束）
    let tpl: { id: string; name: string; point: number } | null = null;
    if (pointTemplateId) {
      const found = await prisma.pointTemplate.findFirst({ where: { id: pointTemplateId, orgId } });
      if (!found) return fail("积分模板不存在", 404);
      if (!found.active) return fail("积分模板已归档，请重新选择", 400);
      if (found.minPoint == null && found.maxPoint == null) {
        if (point !== found.point) return fail(`模板「${found.name}」为固定分模板（${found.point} 分）`, 400);
      } else {
        if (found.minPoint != null && point < found.minPoint) return fail(`分值低于模板「${found.name}」下限 ${found.minPoint}`, 400);
        if (found.maxPoint != null && point > found.maxPoint) return fail(`分值超过模板「${found.name}」上限 ${found.maxPoint}`, 400);
      }
      tpl = { id: found.id, name: found.name, point: found.point };
    }

    // multipart 附件
    const files = form ? form.getAll("files").filter((f): f is File => f instanceof File && f.size > 0) : [];
    const maxCount = await getMaxAttachmentsPerLog();
    if (files.length + stagingIds.length > maxCount) return fail(`附件最多 ${maxCount} 个`, 400);
    const maxSize = await getMaxAttachmentSize();
    for (const f of files) if (f.size > maxSize) return fail(`附件「${f.name}」超过大小限制`, 400);
    if (files.length) await assertOrgQuota(orgId, files.reduce((s, f) => s + f.size, 0));

    // 暂存附件归属校验
    let staged: { id: string; fileName: string; fileSize: number; mimeType: string; storageKey: string }[] = [];
    if (stagingIds.length) {
      staged = await prisma.attachmentStaging.findMany({ where: { id: { in: stagingIds }, orgId, userId: auth.user.id } });
      if (staged.length !== stagingIds.length) return fail("部分上传附件已失效或不存在，请重新上传", 400);
    }

    // 业务发生日期：解析 ISO 日期字符串（如 2026-11-04），按当日 00:00 入库；空 = 入账时间
    let requestLogDate: Date | null = null;
    if (logDate) {
      const d = new Date(`${logDate}T00:00:00`);
      if (isNaN(d.getTime())) return fail("发生日期格式非法", 400);
      requestLogDate = d;
    }

    // 落库（附件失败不影响主记录：保存失败回滚附件文件）
    const savedFiles: string[] = [];
    try {
      for (const f of files) savedFiles.push((await saveUpload(orgId, f)).storageKey);
      const created = await prisma.pointRequest.create({
        data: {
          orgId,
          orgMemberId: target.id,
          submitterUserId: auth.user.id,
          status: "open",
          ...(tpl ? { pointTemplateId: tpl.id } : {}),
          point,
          content: content || null,
          ...(requestLogDate && { logDate: requestLogDate }),
          ...(savedFiles.length || staged.length
            ? {
                attachments: {
                  create: [
                    ...savedFiles.map((key, i) => ({ orgId, fileName: files[i].name, fileSize: files[i].size, mimeType: files[i].type, storageKey: key })),
                    ...staged.map((s) => ({ orgId, fileName: s.fileName, fileSize: s.fileSize, mimeType: s.mimeType, storageKey: s.storageKey })),
                  ],
                },
              }
            : {}),
        },
      });
      createdId = created.id;
      orgIdForCleanup = orgId;
      await prisma.attachmentStaging.deleteMany({ where: { id: { in: staged.map((s) => s.id) } } });

      await recordAudit({
        ...userOperator(auth.user),
        orgId,
        scope: "pointRequest",
        action: "submit",
        targetType: "积分申请",
        targetId: created.id,
        targetLabel: target.name,
        detail: briefDetail({ point, template: tpl?.name ?? null, content: content ?? null, attachments: savedFiles.length + staged.length, forMember: target.name, ...(target.userId === auth.user.id ? {} : { onBehalfOf: target.name }) }),
      });
    } catch (e) {
      for (const key of savedFiles) await deleteStoredFile(key).catch(() => {});
      throw e;
    }

    // 通知有审核权限的绑定账号（失败不阻断提交）
    notifyPointRequest(orgId, target.name, tpl?.name ?? null, point, content ?? null, auth.user.name).catch(() => {});

    return ok({ id: createdId });
  } catch (e) {
    return handleError(e, "point-request/submit");
  }
}

/** 申请列表（含模板名/成员名/附件数；mine=我的，pending=待审） */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const url = new URL(req.url);
    const orgId = url.searchParams.get("orgId");
    if (!orgId) return fail("缺少 orgId", 400);
    const scope = url.searchParams.get("scope") ?? "mine";

    const include = {
      pointTemplate: { select: { name: true } },
      orgMember: { select: { id: true, name: true, user: { select: { name: true } } } },
      submitter: { select: { id: true, name: true } },
      reviewer: { select: { name: true } },
      attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true } },
      pointLog: { select: { id: true } },
    } as const;

    if (scope === "members") {
      // 可申请的成员列表（申请页选人用；申请/审核权限均可读）
      const rr = await canReadOrg(auth.user, orgId, ["org.point.request", "org.point.review"]);
      if (!rr) return fail("无积分申请/审核权限", 403);
      const q = url.searchParams.get("q") ?? "";
      // 默认全量（上限 500）供前端本地搜索/置顶；pageSize 由前端显式传参控制
      const take = Math.min(Math.max(Number(url.searchParams.get("pageSize")) || 500, 1), 500);
      const [rows, total] = await Promise.all([
        prisma.orgMember.findMany({
          where: { orgId, active: true, ...(q ? { name: { contains: q } } : {}) },
          select: { id: true, name: true, user: { select: { id: true } } },
          orderBy: { name: "asc" },
          take,
        }),
        prisma.orgMember.count({ where: { orgId, active: true, ...(q ? { name: { contains: q } } : {}) } }),
      ]);
      return ok({ list: rows, total });
    }

    if (scope === "pending" || scope === "reviewed") {
      // 待审 / 已审历史：需「积分审核」权限
      const rr = await canReadOrg(auth.user, orgId, ["org.point.review"]);
      if (!rr) return fail("无「积分审核」权限", 403);
      const { page, pageSize, skip, take } = getPagination(url.searchParams);
      const where =
        scope === "pending"
          ? { orgId, status: "open", active: true }
          : { orgId, status: { in: ["approved", "rejected"] }, active: true };
      // 注意：Prisma 6.19 校验不接受多字段对象式 orderBy，必须用数组形式（否则已审列表 500）
      const orderBy = scope === "reviewed" ? [{ reviewedAt: "desc" as const }, { createdAt: "desc" as const }] : [{ createdAt: "desc" as const }];
      const [rows, total] = await Promise.all([
        prisma.pointRequest.findMany({ where, include, orderBy, skip, take }),
        prisma.pointRequest.count({ where }),
      ]);
      return ok({ total, page, pageSize, list: rows });
    }

    // 我提交的申请（部长/管理员代提记录，含给自己申请的）
    const { page, pageSize, skip, take } = getPagination(url.searchParams);
    const mineWhere = { orgId, submitterUserId: auth.user.id, active: true };
    const [rows, total] = await Promise.all([
      prisma.pointRequest.findMany({
        where: mineWhere,
        include,
        orderBy: { createdAt: "desc" },
        skip,
        take,
      }),
      prisma.pointRequest.count({ where: mineWhere }),
    ]);
    return ok({ total, page, pageSize, list: rows });
  } catch (e) {
    return handleError(e, "point-request/list");
  }
}
