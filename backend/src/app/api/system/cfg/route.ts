import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAccess } from "@/lib/auth";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator } from "@/lib/audit";

/** 公共配置（站点默认展示组织、多展示组织等，读取公开） */
export async function GET(req: Request) {
  try {
    const { searchParams } = new URL(req.url);
    const key = searchParams.get("key");

    if (key) {
      const record = await prisma.cfg.findUnique({ where: { key } });
      return ok(record ? { [key]: record.value } : {});
    }

    const all = await prisma.cfg.findMany({ orderBy: { key: "asc" } });
    const map = Object.fromEntries(all.map((r) => [r.key, r.value]));
    return ok(map);
  } catch (e) {
    return handleError(e, "system/cfg");
  }
}

const schema = z.object({
  key: z.string().min(1, "缺少配置 key"),
  value: z.string(),
});

/** 设置公共配置（admin 及以上） */
export async function PUT(req: Request) {
  try {
    const auth = await requireAccess("system.cfg", "admin", "无权编辑系统配置");
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = schema.safeParse(body);
    if (!parsed.success) return fail(zodMessage(parsed.error));

    const { key, value } = parsed.data;
    const record = await prisma.cfg.upsert({
      where: { key },
      create: { key, value },
      update: { value },
    });
    await recordAudit({
      ...userOperator(auth.user),
      scope: "systemCfg",
      action: "update",
      targetType: "公共配置",
      targetId: key,
      detail: { value },
    });
    return ok(record);
  } catch (e) {
    return handleError(e, "system/cfg");
  }
}
