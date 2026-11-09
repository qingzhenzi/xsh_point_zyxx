/**
 * 发分表单「上次使用」缓存：时段 / 发生日期等时间字段在多次发分之间保留，避免每次重选。
 * - 按组织隔离，localStorage 持久化（刷新/重进页面仍生效）
 * - 7 天有效，过期自动清理；用户可随时在表单里清空（清空即缓存为空）
 */
export interface AwardLastUsed {
  slotId?: string;
  logDate?: string;
}

const PREFIX = "award:last:";
const TTL = 7 * 24 * 3600_000;

interface Stored extends AwardLastUsed {
  t: number;
  /** 发生日期写入时间：仅同一天内复用，避免隔天沿用旧日期导致新流水归到旧日期分组 */
  logDateAt?: number;
}

export function loadAwardLast(orgId?: string | null): AwardLastUsed {
  if (!orgId) return {};
  try {
    const raw = localStorage.getItem(PREFIX + orgId);
    if (!raw) return {};
    const d = JSON.parse(raw) as Stored;
    if (!d || typeof d.t !== "number" || Date.now() - d.t > TTL) {
      localStorage.removeItem(PREFIX + orgId);
      return {};
    }
    // 发生日期只在「同一天内」复用：隔天后不再沿用，避免用户以为加了分却归到旧日期分组里
    const dayStart = new Date();
    dayStart.setHours(0, 0, 0, 0);
    const sameDay = typeof d.logDateAt === "number" && d.logDateAt >= dayStart.getTime();
    return {
      ...(typeof d.slotId === "string" && { slotId: d.slotId }),
      ...(sameDay && typeof d.logDate === "string" && { logDate: d.logDate }),
    };
  } catch {
    return {};
  }
}

export function saveAwardLast(orgId: string | null | undefined, patch: AwardLastUsed) {
  if (!orgId) return;
  try {
    const cur = loadAwardLast(orgId);
    const next: Stored = {
      ...cur,
      ...patch,
      t: Date.now(),
      // 每次保存发生日期（含清空）都刷新写入时间，用于“同一天内复用”判断
      ...(patch.logDate !== undefined && { logDateAt: Date.now() }),
    };
    localStorage.setItem(PREFIX + orgId, JSON.stringify(next));
  } catch {
    /* localStorage 不可用时忽略 */
  }
}
