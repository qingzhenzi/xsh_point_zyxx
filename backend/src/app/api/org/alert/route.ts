import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canManageOrg } from "@/lib/org";
import { getPagination } from "@/lib/pagination";
import { ok, fail, handleError, zodMessage } from "@/lib/response";

/** 组织公告列表（分页） */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId");
    if (!orgId) return fail("缺少组织 id", 400);
    const { page, pageSize, skip, take } = getPagination(searchParams);

    const where = { orgId, active: true };
    const [total, list] = await Promise.all([
      prisma.alert.count({ where }),
      prisma.alert.findMany({ where, orderBy: { createdAt: "desc" }, skip, take }),
    ]);
    return ok({ total, page, pageSize, list });
  } catch (e) {
    return handleError(e, "org/alert");
  }
}

const createSchema = z.object({
  orgId: z.string().min(1),
  content: z.string().min(1, "请输入公告内容"),
  active: z.boolean().default(true),
});

/** 创建组织公告（owner / superadmin） */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = createSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { orgId, content, active } = parsed.data;
    if (!(await canManageOrg(auth.user, orgId))) return fail("无权操作该组织", 403);

    const alert = await prisma.alert.create({ data: { orgId, content, active } });
    return ok(alert, 201);
  } catch (e) {
    return handleError(e, "org/alert");
  }
}
