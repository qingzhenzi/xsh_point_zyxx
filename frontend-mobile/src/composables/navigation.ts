import { onBeforeUnmount, watch, type Ref } from "vue";
import { useRouter } from "vue-router";

/**
 * 移动端导航兜底工具：
 * - 直接输入链接/分享进入的页面 history 里没有上一页，router.back() 会毫无反应（表现为"没有返回"）；
 * - 弹层打开时按浏览器返回/手势，默认直接退出整个页面（表现为"点返回直接退出日程"）。
 * 这里统一修：safeBack 兜底跳转；usePopupBack 让弹层吃掉一次返回（关闭弹层而非退出页面）。
 */

/** 返回上一页；无历史可退（state.back 为空，直接进入的页面）时替换到 fallback 路由。
 * 组合式：在 setup 里调用一次得到回调，供模板 @click-left 使用 */
export function useSafeBack(fallback = "/") {
  const router = useRouter();
  return () => {
    // vue-router 4 在 history.state.back 记录来源路径；直接进入/新开标签时为 null
    if (window.history.state?.back) router.back();
    else router.replace(fallback);
  };
}

/* ---------- 弹层返回拦截（模块级哨兵栈，支持嵌套：后开先关） ---------- */

interface GuardEntry {
  show: Ref<boolean>;
  armed: boolean;
  /** 打开弹层前的页面滚动位置（关闭后恢复；history.back 会把滚动位置带回顶部） */
  scrollY: number;
  /** 打开弹层时的地址：恢复滚动前确认没导航到别的页面 */
  href: string;
}
const guardStack: GuardEntry[] = [];

function currentHref() {
  return window.location.pathname + window.location.search;
}

function pushGuard(entry: GuardEntry) {
  entry.armed = true;
  entry.scrollY = window.scrollY;
  entry.href = currentHref();
  guardStack.push(entry);
  // 保留 vue-router 自身 state 字段（current/back 等），返回时 router 恢复同一路由，页面不动
  window.history.pushState({ ...(window.history.state ?? {}), __popupGuard: true }, "");
}

function popGuard(entry: GuardEntry) {
  if (!entry.armed) return;
  entry.armed = false;
  const i = guardStack.indexOf(entry);
  if (i >= 0) guardStack.splice(i, 1);
  // 只有当前历史条目确实是哨兵时才 back 弹掉它：双弹层快速切换（如代打卡→批量打卡）、
  // 返回手势与程序关闭竞态时，哨兵条目可能已被别的导航消费/偏移；此时再无条件 back
  // 会把历史从页面主条目再退一层，直接退出页面（曾致批量打卡提交后回到 home）。
  const st = window.history.state as Record<string, unknown> | null;
  if (st?.__popupGuard) {
    popping++;
    poppingAt = Date.now();
    restoreQueue.push({ y: entry.scrollY, href: entry.href });
    window.history.back();
  }
}

/** 卸载清理：当前 history 条目就是哨兵（弹层开着时离开页面），用 replaceState 抹掉标记——
 * 不能 history.back()：路由返回本身也是 back，再来一次会连退两层 */
function disarmSilently(entry: GuardEntry) {
  if (!entry.armed) return;
  entry.armed = false;
  const i = guardStack.indexOf(entry);
  if (i >= 0) guardStack.splice(i, 1);
  const st = window.history.state as Record<string, unknown> | null;
  if (st?.__popupGuard) window.history.replaceState({ ...st, __popupGuard: undefined }, "");
}

/** popGuard 排队的 back 计数：popstate 到达时逐个消费；
 *  用计数器而非布尔（双弹层快速切换时可能连续排队多个 back，布尔会被提前消费导致后续
 *  真实用户返回被误吞/错位）。附带 2s 过期：popstate 万一丢失（异常导航/浏览器吞事件）
 *  也不至于永久卡在“吞返回”状态 */
let popping = 0;
let poppingAt = 0;
/** 与 popping 对齐的待恢复滚动位置（程序关闭弹层时 history.back 会触发 popstate） */
const restoreQueue: { y: number; href: string }[] = [];

/** history.back 后浏览器可能把页面滚回顶部；等 popstate/渲染完成再恢复一次（导航走了就不恢复） */
function restoreScroll(y: number, href: string) {
  if (!Number.isFinite(y) || y <= 0) return;
  const run = () => {
    if (currentHref() !== href) return;
    if (Math.abs(window.scrollY - y) > 2) window.scrollTo(0, y);
  };
  requestAnimationFrame(run);
  setTimeout(run, 60);
  setTimeout(run, 300);
}

function onPopState() {
  if (popping > 0 && Date.now() - poppingAt < 2_000) {
    popping--;
    const point = restoreQueue.shift();
    if (point) restoreScroll(point.y, point.href);
    return;
  }
  popping = 0;
  restoreQueue.length = 0;
  // 用户按返回：只处理栈顶（最后打开的哨兵），关闭对应弹层
  const top = guardStack[guardStack.length - 1];
  if (top) {
    top.armed = false;
    guardStack.pop();
    top.show.value = false;
    restoreScroll(top.scrollY, top.href);
  }
}

/** popstate 监听全局只挂一次（多弹层实例共享，避免重复消费 popping 标志） */
let listenerBound = false;
function ensureListener() {
  if (listenerBound) return;
  listenerBound = true;
  window.addEventListener("popstate", onPopState);
}

/**
 * 弹层返回拦截：show 为 true 时压入哨兵，此时按浏览器返回/手势 = 关闭弹层（不再退出页面）；
 * show 变回 false（点遮罩/点取消/程序关闭）时自动弹掉哨兵；组件卸载时兜底清理。
 * 用法：const show = ref(false); usePopupBack(show);
 */
export function usePopupBack(show: Ref<boolean>) {
  const entry: GuardEntry = { show, armed: false, scrollY: 0, href: "" };
  ensureListener();
  const stop = watch(show, (v) => {
    if (v && !entry.armed) pushGuard(entry);
    else if (!v && entry.armed) popGuard(entry);
  });
  onBeforeUnmount(() => {
    stop();
    disarmSilently(entry);
  });
}
