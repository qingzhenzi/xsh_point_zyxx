import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError, zodMessage } from "@/lib/response";

const readSchema = z.object({
  ids: z.array(z.string().min(1)).min(1).max(50),
});

/** 标记公告已读（当前用户；幂等，弹窗关闭/详情打开时调用） */
export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = readSchema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const ids = [...new Set(parsed.data.ids)];
    // 仅对启用的公告生效；已读是用户自己的状态，与公告可见性一致（登录即可读启用公告）
    const count = await prisma.alert.count({ where: { id: { in: ids }, active: true } });
    if (!count) return ok({ marked: 0 });

    await prisma.alertRead.createMany({
      data: ids.map((alertId) => ({ alertId, userId: auth.user.id })),
      skipDuplicates: true,
    });

    return ok({ marked: count });
  } catch (e) {
    return handleError(e, "alert/read");
  }
}
