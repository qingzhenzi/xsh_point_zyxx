import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireAccess } from "@/lib/auth";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { recordAudit, userOperator } from "@/lib/audit";
import { SETTING_DEFS, getSetting, setSettings } from "@/lib/settings";
import { computeNextRun } from "@/lib/scheduler";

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
    // 已定义设置项走完整语义（数值范围截断、空值清除回退、类型校验）；未知 key 保持直存兼容
    if (SETTING_DEFS.some((d) => d.key === key)) {
      const before = key === "task_timezone" ? await getSetting("task_timezone") : null;
      await setSettings({ [key]: value });
      // 任务时区变更：主动重算所有启用中的周期任务 nextRunAt，避免已存的旧时区时间先错位执行一次
      if (key === "task_timezone" && before !== value.trim()) {
        const tasks = await prisma.scheduledTask.findMany({
          where: { active: true, triggerType: { notIn: ["once", "member_created"] } },
          include: { slots: { select: { timeSlotId: true } } },
        });
        const tz = value.trim() || null; // 空值已过校验 = 跟随服务器时区
        const now = new Date();
        for (const task of tasks) {
          const next = computeNextRun(
            {
              triggerType: task.triggerType,
              runTime: task.runTime,
              weekday: task.weekday,
              dayOfMonth: task.dayOfMonth,
              month: task.month,
              onceAt: task.onceAt,
            },
            now,
            tz
          );
          if (next) await prisma.scheduledTask.update({ where: { id: task.id }, data: { nextRunAt: next } });
        }
      }
    } else {
      await prisma.config.upsert({ where: { key }, create: { key, value }, update: { value } });
    }
    await recordAudit({
      ...userOperator(auth.user),
      scope: "systemCfg",
      action: "update",
      targetType: "系统配置",
      targetId: key,
      detail: { value },
    });
    const record = await prisma.config.findUnique({ where: { key } });
    return ok(record ?? { key, value: "" });
  } catch (e) {
    return handleError(e, "system/config");
  }
}
