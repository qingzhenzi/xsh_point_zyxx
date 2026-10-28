/**
 * 移动端视口变量：把 visualViewport 的真实可视高度/偏移同步到 CSS 变量。
 *
 * 解决的实际问题：
 * - iOS/Android 键盘弹出时 100vh/100dvh 不会缩，底部输入框和固定操作栏被键盘盖住；
 * - 地址栏收起/展开导致 fixed 元素跳动；
 * - 聊天页需要把输入框钉在键盘上方。
 *
 * 变量：
 * - --app-vvh   当前真实可视高度（px）
 * - --app-vv-top 当前 visual viewport 相对布局视口的偏移（px）
 * - --app-kb    键盘遮挡高度（px，≈0 表示键盘未打开）
 */
export function installViewportVars(): () => void {
  if (typeof window === "undefined") return () => {};

  const root = document.documentElement;
  let frame = 0;

  const apply = () => {
    frame = 0;
    const vv = window.visualViewport;
    const height = Math.round(vv?.height ?? window.innerHeight);
    const top = Math.round(vv?.offsetTop ?? 0);
    const layoutHeight = Math.round(window.innerHeight);
    const kb = Math.max(0, layoutHeight - height - top);
    root.style.setProperty("--app-vvh", `${height}px`);
    root.style.setProperty("--app-vv-top", `${top}px`);
    root.style.setProperty("--app-kb", `${kb}px`);
    root.classList.toggle("keyboard-open", kb > 120);
  };

  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(apply);
  };

  apply();
  const vv = window.visualViewport;
  vv?.addEventListener("resize", schedule);
  vv?.addEventListener("scroll", schedule);
  window.addEventListener("resize", schedule);
  window.addEventListener("orientationchange", schedule);

  return () => {
    vv?.removeEventListener("resize", schedule);
    vv?.removeEventListener("scroll", schedule);
    window.removeEventListener("resize", schedule);
    window.removeEventListener("orientationchange", schedule);
    if (frame) cancelAnimationFrame(frame);
  };
}
