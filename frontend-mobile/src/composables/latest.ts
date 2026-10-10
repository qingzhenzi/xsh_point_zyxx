import { showToast } from "vant";
import type { Ref } from "vue";
import { useSyncStatus } from "@app/stores/sync";

/**
 * 异步加载竞态守卫（页面级）：
 * 页面内快速切换筛选/月份/tab 时，旧请求的响应可能晚于新请求返回，
 * 直接赋值会用旧数据覆盖新状态（列表与筛选不符）。
 * 用法：
 *   const L = useLatest();
 *   async function load() {
 *     const s = L.begin();
 *     try { const d = await api(); if (!L.is(s)) return; /* 赋值 *​/ }
 *     catch (e) { if (L.is(s)) showToast(...); }
 *     finally { if (L.is(s)) loading.value = false; }
 *   }
 */
export function useLatest() {
  let seq = 0;
  return {
    begin() {
      return ++seq;
    },
    is(n: number) {
      return n === seq;
    },
  };
}

/** 手动下拉刷新统一包装：等待加载完成才收起转圈，完成后明确反馈，让用户可确认拿到的是新数据。
 *  判定依据全局同步状态：刷新期间若有真实网络成功（lastOkAt 前进）→「已更新 HH:MM:SS」；
 *  全部来自 SW 缓存兑底/失败 → 诚实提示「当前为缓存数据」（角标同步变黄） */
export async function withRefresh(running: Ref<boolean>, fn: () => unknown | Promise<unknown>) {
  const sync = useSyncStatus();
  const t0 = sync.lastOkAt;
  try {
    await fn();
    if (sync.lastOkAt > t0) {
      const d = new Date();
      const t = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
      showToast(`已更新 ${t}`);
    } else {
      showToast("同步失败，当前为缓存数据");
    }
  } catch {
    showToast("刷新失败，请检查网络");
  } finally {
    running.value = false;
  }
}
