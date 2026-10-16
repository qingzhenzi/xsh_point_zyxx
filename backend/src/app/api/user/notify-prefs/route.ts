import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/auth";
import { ok, fail, handleError, zodMessage } from "@/lib/response";
import { ensurePref } from "@/lib/notify";

/**
 * 当前用户的通知订阅：
 * GET /api/user/notify-prefs → 订阅配置
 * PUT /api/user/notify-prefs → 更新 { pointChange?, schedule?, reviewPending?, reviewResult?, notice?, clockProxy?, quietStart?, quietEnd? }
 *   开关 "1"/"0"；免打扰 "HH:MM"（空串/null 清除）
 */
export async function GET() {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    return ok(await ensurePref(auth.user.id));
  } catch (e) {
    return handleError(e, "user/notify-prefs");
  }
}

const hm = z
  .string()
  .regex(/^\d{1,2}:\d{2}$/, "时间格式需为 HH:MM")
  .nullable()
  .optional();
const sw = z.enum(["0", "1"]).optional();

const putSchema = z.object({
  pointChange: sw,
  schedule: sw,
  reviewPending: sw,
  reviewResult: sw,
  notice: sw,
  clockProxy: sw,
  quietStart: hm,
  quietEnd: hm,
});

function validHM(v: string | null | undefined): boolean {
  if (v == null || v === "") return true;
  if (!/^\d{1,2}:\d{2}$/.test(v)) return false;
  const [h, m] = v.split(":").map(Number);
  return h <= 23 && m <= 59;
}

export async function PUT(req: Request) {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);
    const parsed = putSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return fail(zodMessage(parsed.error), 400);
    const d = parsed.data;
    if (!validHM(d.quietStart) || !validHM(d.quietEnd)) return fail("免打扰时间格式需为 HH:MM", 400);

    await ensurePref(auth.user.id);
    const data: Record<string, string | null> = {};
    for (const k of ["pointChange", "schedule", "reviewPending", "reviewResult", "notice", "clockProxy"] as const) {
      if (d[k] !== undefined) data[k] = d[k];
    }
    if (d.quietStart !== undefined) data.quietStart = d.quietStart ? d.quietStart : null;
    if (d.quietEnd !== undefined) data.quietEnd = d.quietEnd ? d.quietEnd : null;
    const updated = await prisma.notifyPref.update({ where: { userId: auth.user.id }, data });
    return ok(updated);
  } catch (e) {
    return handleError(e, "user/notify-prefs");
  }
}
