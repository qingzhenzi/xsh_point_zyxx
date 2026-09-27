import { requireAccess } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import { getSchedulerHealth } from "@/lib/watchdog";

/**
 * 调度器健康状态（看门狗心跳）：管理端展示「运行中 / 停摆」。
 * 心跳由调度巡检每 30s 更新；超过 staleMs 无心跳判定为停摆（进程僵死 / 全部实例下线）。
 */
export async function GET(req: Request) {
  try {
    const auth = await requireAccess("system.config", "superadmin", "无权查看调度器状态");
    if (!auth.ok) return fail(auth.error, auth.status);

    const health = await getSchedulerHealth();
    return ok({
      beatAt: health.beatAt,
      stale: health.stale,
      staleMs: health.staleMs,
    });
  } catch (e) {
    return handleError(e, "system/scheduler");
  }
}
