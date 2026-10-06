import { defineStore } from "pinia";
import { ref } from "vue";

/**
 * 全局数据同步状态（SyncBadge 角标消费）：
 * - pending > 0：有请求正在进行 →「同步中…」
 * - offline / degraded：网络不可用或最近一次同步失败 →「离线 · 缓存数据」
 * - lastOkAt：最近一次成功同步的时间 →「已同步 HH:mm」
 * 页面通过 dataCache.ts 的 trackSync() 自动上报，无需手动维护。
 */
export const useSyncStatus = defineStore("sync", () => {
  /** 进行中的同步请求数 */
  const pending = ref(0);
  /** 最近一次成功同步的时间戳 */
  const lastOkAt = ref(0);
  /** 最近一次同步失败（页面可能正在展示缓存兜底数据） */
  const degraded = ref(false);
  const offline = ref(typeof navigator !== "undefined" && !navigator.onLine);

  function begin() {
    pending.value += 1;
  }

  function end(ok: boolean) {
    pending.value = Math.max(0, pending.value - 1);
    if (ok) {
      lastOkAt.value = Date.now();
      degraded.value = false;
      // 请求实际成功说明网络是通的，纠正系统误报的 offline
      if (offline.value) offline.value = false;
    } else {
      degraded.value = true;
    }
  }

  if (typeof window !== "undefined") {
    window.addEventListener("online", () => (offline.value = false));
    window.addEventListener("offline", () => (offline.value = true));
    // http 层（frontend/src/api/http.ts）广播：所有请求（含写操作、未包 trackSync 的）统一驱动角标
    window.addEventListener("api:start", () => begin());
    window.addEventListener("api:done", ((e: CustomEvent) => {
      const d = (e.detail || {}) as { ok?: boolean; cachedAt?: number };
      if (!d.ok) {
        end(false);
        return;
      }
      if (d.cachedAt) {
        // SW 缓存兕底（离线/超时回退）：请求“成功”但数据来自缓存，诚实标记，不算真实同步
        pending.value = Math.max(0, pending.value - 1);
        degraded.value = true;
        return;
      }
      end(true);
    }) as EventListener);
  }

  return { pending, lastOkAt, degraded, offline, begin, end };
});
