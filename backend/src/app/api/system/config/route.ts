import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAccess } from "@/lib/auth";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator } from "@/lib/audit";

/** 系统配置（邮件、altcha 等，仅 superadmin） */
export async function GET(req: Request) {
  try {
    const auth = await requireAccess("system.config", "superadmin", "无权访问敏感系统配置");
    if (!auth.ok) return fail(auth.error, auth.status);

    const { searchParams } = new URL(req.url);
    const key = searchParams.get("key");

    if (key) {
      const record = await prisma.config.findUnique({ where: { key } });
      return ok(record ? { [key]: record.value } : {});
    }

    const all = await prisma.config.findMany({ orderBy: { key: "asc" } });
    const map = Object.fromEntries(all.map((r) => [r.key, r.value]));
    return ok(map);
  } catch (e) {
    return handleError(e, "system/config");
  }
}

const schema = z.object({
  key: z.string().min(1, "缺少配置 key"),
  value: z.string(),
});

/** 设置系统配置（upsert） */
export async function PUT(req: Request) {
  try {
    const auth = await requireAccess("system.config", "superadmin", "无权访问敏感系统配置");
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = schema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { key, value } = parsed.data;
    const record = await prisma.config.upsert({
      where: { key },
      create: { key, value },
      update: { value },
    });
    await recordAudit({
      ...userOperator(auth.user),
      scope: "systemCfg",
      action: "update",
      targetType: "系统配置",
      targetId: key,
      detail: { value },
    });
    return ok(record);
  } catch (e) {
    return handleError(e, "system/config");
  }
}
