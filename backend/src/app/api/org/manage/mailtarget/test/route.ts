import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { canWriteOrg } from "@/lib/org";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";

/** 组织级投递目标测试邮件（组织设置管理权） */
const testSchema = z.object({ orgId: z.string().min(1) });

export async function POST(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = testSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error));
    const { orgId } = parsed.data;
    const wr = await canWriteOrg(auth.user, orgId, "org.settings.manage");
    if (!wr.ok) return fail(wr.error, wr.status);

    const targets = await prisma.mailTarget.findMany({
      where: { scope: "org", orgId, active: true },
      select: { id: true, email: true, label: true, categories: true, reportMode: true },
    });
    if (!targets.length) return fail("该组织没有启用的投递目标，请先添加", 400);

    const { enqueueToTargets } = await import("@/lib/mailtarget");
    const now = new Date().toLocaleString("zh-CN", { hour12: false });
    const queued = await enqueueToTargets(targets, {
      subject: `【测试邮件】组织投递目标连通性验证（${now}）`,
      text: `这是一封测试邮件，用于验证组织邮件投递目标配置。\n\n投递范围：组织级目标 ${targets.length} 个\n发送时间：${now}\n\n收到此邮件说明该目标配置有效，队列投递正常。`,
      kind: "test",
      orgId,
    });
    await recordAudit({
      ...userOperator(auth.user),
      orgId,
      scope: "org",
      action: "exec",
      targetType: "邮件投递测试",
      targetId: orgId,
      targetLabel: "组织测试邮件",
      detail: briefDetail({ queued }),
    });
    return ok({ queued });
  } catch (e) {
    return handleError(e, "org/manage/mailtarget/test");
  }
}
