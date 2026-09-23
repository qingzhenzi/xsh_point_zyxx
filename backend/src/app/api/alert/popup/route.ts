import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";

/** 当前用户未读的弹窗公告（系统 + 指定组织；最多 10 条，新→旧） */
export async function GET(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const orgId = searchParams.get("orgId") || undefined;

    const list = await prisma.alert.findMany({
      where: {
        active: true,
        isPopup: true,
        OR: [{ orgId: null }, ...(orgId ? [{ orgId }] : [])],
        reads: { none: { userId: auth.user.id } },
      },
      orderBy: [{ orgId: "desc" }, { createdAt: "desc" }], // 组织公告优先于系统公告
      take: 10,
      include: { attachments: { select: { id: true, fileName: true, fileSize: true, mimeType: true, isPublic: true } } },
    });

    return ok({ total: list.length, list });
  } catch (e) {
    return handleError(e, "alert/popup");
  }
}
