import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAccess } from "@/lib/auth";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

/** 发送测试邮件到投递目标（验证配置与队列连通性） */
const testSchema = z.object({
  scope: z.enum(["system", "org"]).default("system"),
  orgId: z.string().trim().optional(),
});

export async function POST(req: Request) {
  try {
    const auth = await requireAccess("system.config", "superadmin", "无权发送测试邮件");
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = testSchema.safeParse(await req.json().catch(() => ({})));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { scope, orgId } = parsed.data;

    const targets = await prisma.mailTarget.findMany({
      where: scope === "org" && orgId ? { scope: "org", orgId, active: true } : { scope, active: true },
      select: { id: true, email: true, label: true, categories: true, reportMode: true },
    });
    if (!targets.length) return fail("没有启用的投递目标，请先添加", 400);

    const { enqueueToTargets } = await import("@/lib/mailtarget");
    const now = new Date().toLocaleString("zh-CN", { hour12: false });
    const queued = await enqueueToTargets(targets, {
      subject: `【测试邮件】投递目标连通性验证（${now}）`,
      text: `这是一封测试邮件，用于验证邮件投递目标配置。\n\n投递范围：${scope === "org" ? "组织级" : "系统级"}目标 ${targets.length} 个\n发送时间：${now}\n\n收到此邮件说明该目标配置有效，队列投递正常。`,
      kind: "test",
      orgId: scope === "org" ? orgId ?? null : null,
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId: scope === "org" ? orgId ?? null : null,
      scope: "systemCfg",
      action: "exec",
      targetType: "邮件投递测试",
      targetId: scope === "org" ? orgId ?? scope : scope,
      targetLabel: `${scope === "org" ? "组织级" : "系统级"}测试邮件`,
      detail: briefDetail({ queued }),
    });
    return ok({ queued });
  } catch (e) {
    return handleError(e, "system/mailtarget/test");
  }
}
