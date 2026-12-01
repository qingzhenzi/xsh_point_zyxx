/**
 * 页面级数据缓存（localStorage）：
 * - 冷启动 / 离线时先渲染上次成功的数据（陈旧但可用），后台再拉最新替换
 * - 只在「网络请求成功」后写缓存，失败永不污染缓存
 * - key 一律带组织 ID 前缀，切组织不会串数据
 * - 存储不可用（隐私模式 / 写满）时静默降级为纯网络模式
 * 全局同步状态由 trackSync() 驱动，见 stores/sync.ts。
 */
import type { Ref } from "vue";
import { useSyncStatus } from "@app/stores/sync";

const PREFIX = "m:dc:";
const MAX_ENTRIES = 80;
const MAX_AGE = 7 * 86400_000; // 超过 7 天的缓存视为无效
const MAX_ITEM_BYTES = 512 * 1024; // 单条过大（超长列表）不入缓存

export function readCache<T>(key: string): { data: T; at: number } | null {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { t?: number; d?: T };
    if (typeof parsed?.t !== "number" || parsed.d === undefined) return null;
    if (Date.now() - parsed.t > MAX_AGE) {
      localStorage.removeItem(PREFIX + key);
      return null;
    }
    return { data: parsed.d as T, at: parsed.t };
  } catch {
    return null;
  }
}

export function writeCache(key: string, data: unknown) {
  try {
    const json = JSON.stringify({ t: Date.now(), d: data });
    if (json.length > MAX_ITEM_BYTES) return;
    localStorage.setItem(PREFIX + key, json);
    trimCache();
  } catch {
    /* 隐私模式 / 写满：静默降级 */
  }
}

/** 按写入时间淘汰最旧的缓存，控制总条数 */
function trimCache() {
  try {
    const keys: { k: string; t: number }[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k?.startsWith(PREFIX)) continue;
      let t = 0;
      try {
        t = (JSON.parse(localStorage.getItem(k) || "") as { t?: number }).t ?? 0;
      } catch {
        /* 损坏条目按最旧处理 */
      }
      keys.push({ k, t });
    }
    if (keys.length <= MAX_ENTRIES) return;
    keys.sort((a, b) => a.t - b.t);
    for (const { k } of keys.slice(0, keys.length - MAX_ENTRIES)) localStorage.removeItem(k);
  } catch {
    /* 忽略 */
  }
}

/** 退出登录等场景：清空全部页面缓存 */
export function clearDataCache() {
  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(PREFIX)) doomed.push(k);
    }
    doomed.forEach((k) => localStorage.removeItem(k));
  } catch {
    /* 忽略 */
  }
}

/** 删除单个缓存键（用于业务写入后让相关列表下次必须重新拉取，避免展示旧数据） */
export function removeCache(key: string) {
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    /* 忽略 */
  }
}

/**
 * 积分写入（发分/归档/恢复/修正）后失效相关列表缓存：
 * 否则用户发完分再进流水页，会先渲染旧缓存，弱网下可能长时间看不到新流水。
 */
export function invalidatePointCaches(orgId?: string | null) {
  if (!orgId) return;
  for (const key of [
    `ologs:${orgId}`,
    `ologs:v2:${orgId}`,
    `pts:logs:${orgId}`,
    `pts:sum:${orgId}`,
    `home:sum:${orgId}`,
  ]) {
    removeCache(key);
  }
}

/** 对象类数据：直接命中缓存渲染 */
export function hydrateObj<T>(key: string, apply: (d: T) => void): boolean {
  const hit = readCache<T>(key);
  if (!hit) return false;
  apply(hit.data);
  return true;
}

/**
 * 分页列表缓存：缓存列表形状（list + total + finished + 可选真实进度页码）。
 * 有 page 时恢复真实进度（配合 resumeTarget 进度重放）；无 page 时旧回退：未加载完 page 指到 2。
 */
export function hydrateList<T>(
  key: string,
  opts: { list: Ref<T[]>; total?: Ref<number>; finished: Ref<boolean>; page: Ref<number> }
): boolean {
  const hit = readCache<{ list: T[]; total: number; finished: boolean; page?: number }>(key);
  if (!hit) return false;
  opts.list.value = hit.data.list ?? [];
  if (opts.total) opts.total.value = hit.data.total ?? opts.list.value.length;
  opts.finished.value = !!hit.data.finished;
  opts.page.value = hit.data.page ?? (opts.finished.value ? 1 : 2);
  return true;
}

/** reset 加载成功后回写列表形状；page 传当前进度页码（供进度重放） */
export function saveList<T>(key: string, list: T[], total: number, finished: boolean, page?: number) {
  writeCache(key, { list, total, finished, ...(page != null && { page }) });
}

/** 包一层网络请求：驱动全局同步角标（同步中 / 失败降级提示） */
export async function trackSync<T>(fn: () => Promise<T>): Promise<T> {
  const sync = useSyncStatus();
  sync.begin();
  try {
    const r = await fn();
    sync.end(true);
    return r;
  } catch (e) {
    sync.end(false);
    throw e;
  }
}

/**
 * 分页列表「缓冲式进度重放」控制器。
 * 缓存先行恢复 N 页后，后台重拉的数据先进缓冲区、不触碰列表，
 * 补齐到原进度后由调用方一次性覆盖——避免「先缩回第一页再逐页补」的闪烁缩水；
 * 服务器条数少于缓存（数据真实被删）时按服务器覆盖，属于正确缩水。
 * 用法：hydrate 后 resume.start(page)；成功分支 resume.push(...)；
 *      用户主动筛选/搜索/刷新前 resume.abort()（放弃缓冲，走直接覆盖）。
 */
export function createResume<T>() {
  let target = 0;
  let buf: T[] | null = null;
  return {
    /** 记录要补齐到的页码（hydrate 恢复的真实进度页） */
    start(page: number) {
      target = page;
      buf = null;
    },
    /** 用户主动操作时放弃重放，回归直接覆盖模式 */
    abort() {
      target = 0;
      buf = null;
    },
    get active() {
      return target > 0;
    },
    /**
     * 攒入一页响应；返回 { finished, page, go, list }：
     * finished=是否已加载完；page=下一页页码（直接回写 ref）；
     * go=是否继续自动续拉；list=累计缓冲副本（中途持久化用）。
     */
    push(list: T[], total: number, pageSize: number, curPage: number, maxPages = 4) {
      buf = [...(buf ?? []), ...list];
      const finished = (buf?.length ?? 0) >= total || list.length < pageSize;
      const page = finished ? curPage : curPage + 1;
      const go = !finished && page <= target && page <= maxPages;
      return { finished, page, go, list: [...(buf ?? [])] };
    },
    /** 补齐完成：取走缓冲区（并复位），由调用方一次性覆盖列表 */
    take(): T[] {
      const r = buf ?? [];
      buf = null;
      target = 0;
      return r;
    },
  };
}
