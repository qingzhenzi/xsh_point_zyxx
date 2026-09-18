import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAccess } from "@/lib/auth";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

/** 系统公告列表（orgId 为空，公开可见，分页） */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const { page, pageSize, skip, take } = getPagination(searchParams);
    const where = { orgId: null, active: true };

    const [total, list] = await Promise.all([
      prisma.alert.count({ where }),
      prisma.alert.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take,
        include: { attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true, isPublic: true } } },
      }),
    ]);

    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "alert");
  }
}

const createSchema = z.object({
  content: z.string().min(1, "请输入公告内容"),
  active: z.boolean().default(true),
});

/** 创建系统公告（admin 及以上） */
export async function POST(req: Request) {
  try {
    const auth = await requireAccess("alert.manage", "admin", "无权管理系统公告");
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const alert = await prisma.alert.create({
      data: { content: parsed.data.content, active: parsed.data.active, orgId: null },
    });

    await recordAudit({
      ...userOperator(auth.user),
      scope: "alert",
      action: "create",
      targetType: "系统公告",
      targetId: alert.id,
      detail: briefDetail({ active: alert.active }),
    });

    return ok(alert, 201);
  } catch (e) {
    return handleError(e, "alert");
  }
}
