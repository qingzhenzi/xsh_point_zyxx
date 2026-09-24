/**
 * 公示页公告的客户端已读记录（访客未登录，不落库）：
 * - 按组织存 localStorage：`pub-alert-reads:{orgId}` → 公告 id 数组
 * - 只保留最近 300 条，避免无限增长
 */
export function pubReadsKey(orgId: string) {
  return `pub-alert-reads:${orgId}`;
}

export function getPubReads(orgId: string): Set<string> {
  try {
    const raw = localStorage.getItem(pubReadsKey(orgId));
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

export function addPubRead(orgId: string, alertId: string) {
  try {
    const set = getPubReads(orgId);
    set.add(alertId);
    // 超出上限时丢弃最旧的
    const arr = [...set].slice(-300);
    localStorage.setItem(pubReadsKey(orgId), JSON.stringify(arr));
  } catch {
    /* localStorage 不可用（隐私模式等）时静默：仅本次会话内已读 */
  }
}
