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
    return {
      ...(typeof d.slotId === "string" && { slotId: d.slotId }),
      ...(typeof d.logDate === "string" && { logDate: d.logDate }),
    };
  } catch {
    return {};
  }
}

export function saveAwardLast(orgId: string | null | undefined, patch: AwardLastUsed) {
  if (!orgId) return;
  try {
    const cur = loadAwardLast(orgId);
    localStorage.setItem(PREFIX + orgId, JSON.stringify({ ...cur, ...patch, t: Date.now() }));
  } catch {
    /* localStorage 不可用时忽略 */
  }
}
