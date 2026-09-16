import { z } from "zod";
import { requireAccess } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import { getSettingsView, setSettings, SETTING_DEFS, SettingError } from "@/lib/settings";
import { sendMail } from "@/lib/mail";
import { recordAudit, userOperator, briefDetail } from "@/lib/audit";
import { metaFromHeaders } from "@/lib/request-context";

/**
 * 系统设置（表单化，仅 superadmin）：
 * GET  /api/system/settings          → 设置项视图（密码遮蔽）
 * PUT  /api/system/settings          → 批量保存 { values: { key: value } }
 * POST /api/system/settings/test-mail → 发送测试邮件 { to?: string }（默认发给自己）
 */
export async function GET(req: Request) {
  try {
    const auth = await requireAccess("system.config", "superadmin", "无权访问系统设置");
    if (!auth.ok) return fail(auth.error, auth.status);
    return ok({ items: await getSettingsView() });
  } catch (e) {
    return handleError(e, "system/settings");
  }
}

const putSchema = z.object({
  values: z.record(z.string(), z.string()),
});

export async function PUT(req: Request) {
  try {
    const auth = await requireAccess("system.config", "superadmin", "无权访问系统设置");
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => null);
    const parsed = putSchema.safeParse(body);
    if (!parsed.success) return fail("参数错误", 400);

    let changed: string[];
    try {
      changed = await setSettings(parsed.data.values);
    } catch (err) {
      if (err instanceof SettingError) return fail(err.message, 400);
      throw err;
    }

    if (changed.length) {
      await recordAudit({
        ...userOperator(auth.user),
        scope: "systemCfg",
        action: "update",
        targetType: "系统设置",
        targetId: changed.join(","),
        targetLabel: changed.map((k) => SETTING_DEFS.find((d) => d.key === k)?.label ?? k).join("、"),
        detail: briefDetail({ keys: changed }),
        ctx: metaFromHeaders(req.headers),
      });
    }
    return ok({ changed });
  } catch (e) {
    return handleError(e, "system/settings");
  }
}

const mailSchema = z.object({
  to: z.string().email("邮箱格式不正确").optional(),
});

export async function POST(req: Request) {
  try {
    const auth = await requireAccess("system.config", "superadmin", "无权访问系统设置");
    if (!auth.ok) return fail(auth.error, auth.status);

    const body = await req.json().catch(() => {});
    const parsed = mailSchema.safeParse(body ?? {});
    if (!parsed.success) return fail("收件邮箱格式不正确", 400);

    const to = parsed.data.to || auth.user.email;
    const r = await sendMail(
      to,
      "系统设置测试邮件",
      `这是一封来自系统设置的测试邮件。\n发送时间：${new Date().toLocaleString("zh-CN")}\n操作人：${auth.user.name}`
    );
    if (r.dev) return ok({ dev: true, message: "SMTP 未配置，测试内容已打印到服务端日志（开发模式）" });
    return ok({ dev: false, message: `测试邮件已发送至 ${to}` });
  } catch (e) {
    return handleError(e, "system/settings/test-mail");
  }
}
