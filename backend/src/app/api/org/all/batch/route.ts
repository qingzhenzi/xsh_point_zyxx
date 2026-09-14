import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser, hasRole, ROLES } from "@/lib/auth";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

/**
 * 组织批量归档/还原（仅 superadmin）。
 * 逐个执行并收集失败项，单个不存在/失败不影响其余；
 * 归档必填原因（≤100 字），还原自动清除原因。
 * 注意：归档后组织内所有写操作会被 canWriteOrg/assertOrgActive 拦截（读不受影响）。
 */
const batchSchema = z
  .object({
    ids: z.array(z.string().min(1)).min(1, "至少选择一个组织").max(100, "单次最多批量操作 100 个组织"),
    action: z.enum(["archive", "restore"]),
    /** 归档原因（action=archive 时必填） */
    archiveReason: z.string().trim().min(1, "归档原因不能为空").max(100, "归档原因不能超过 100 字").optional(),
  })
  .refine((d) => d.action !== "archive" || d.archiveReason, {
    message: "批量归档必须填写归档原因",
    path: ["archiveReason"],
  });

export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    if (!hasRole(auth.user.prems, ROLES.superadmin)) return fail("仅超级管理员可批量操作组织", 403);

    const parsed = batchSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { ids, action, archiveReason } = parsed.data;
    const archiving = action === "archive";

    const failed: { id: string; error: string }[] = [];
    let succeeded = 0;

    for (const id of ids) {
      try {
        const org = await prisma.org.update({
          where: { id },
          data: { active: !archiving, ...(archiving ? { archiveReason: archiveReason! } : { archiveReason: null }) },
        });
        succeeded++;
        await recordAudit({
          ...userOperator(auth.user),
          orgId: org.id,
          scope: "org",
          action,
          targetType: "组织",
          targetId: org.id,
          targetLabel: org.name,
          detail: briefDetail({ batch: true, archiveReason: archiving ? archiveReason : null }),
        });
      } catch (e) {
        failed.push({ id, error: e instanceof Error ? e.message : "操作失败" });
      }
    }

    return ok({ total: ids.length, succeeded, failed });
  } catch (e) {
    return handleError(e, "org/all/batch");
  }
}
