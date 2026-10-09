/**
 * 升级过渡动画（纯 DOM 注入，不依赖 Vue 挂载状态，卸载随整页刷新自然消失）。
 *
 * 时间线：
 *  - 0~8s：全屏遮罩 + 白卡片（转圈 + 「正在更新」），阻断操作——正常 1~2s 内完成，
 *    期间用户点击避免触发会被刷新打断的导航
 *  - 8s 仍未完成（弱网下 SW install 可能很慢）：遮罩淡出、卡片收起为顶部横幅，
 *    解除阻断，用户可继续使用旧版，横幅保持「正在后台更新」提示
 *  - 180s 硬上限：仍未接管完成 → 整体退场并回调 onGiveUp，绝不一直卡着用户，
 *    等下次回前台/定时检测重新提示；期间任一时刻 SW 接管完成（controllerchange）
 *    都会立即整页刷新进入新版本
 */
const STYLE = `
.upg-root{position:fixed;inset:0;z-index:3000}
.upg-root,.upg-root *{box-sizing:border-box;margin:0}
.upg-mask{position:absolute;inset:0;background:rgba(0,0,0,.45);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);transition:opacity .35s}
.upg-card{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:172px;padding:26px 20px 22px;border-radius:16px;background:#fff;box-shadow:0 10px 40px rgba(0,0,0,.16);text-align:center;transition:all .35s cubic-bezier(.4,0,.2,1);animation:upg-pop .3s cubic-bezier(.34,1.4,.64,1)}
.upg-spin{width:34px;height:34px;margin:0 auto 12px;border-radius:50%;border:3px solid rgba(25,137,250,.16);border-top-color:#1989fa;animation:upg-rot .8s linear infinite}
.upg-title{font-size:15px;font-weight:600;color:#323233;line-height:1.4}
.upg-sub{margin-top:4px;font-size:12px;color:#969799}
.upg-root.upg-compact .upg-mask{opacity:0;pointer-events:none}
.upg-root.upg-compact .upg-card{left:0;top:0;transform:none;width:100%;padding:9px 16px;border-radius:0 0 14px 14px;box-shadow:0 2px 12px rgba(0,0,0,.08);display:flex;align-items:center;gap:10px;text-align:left;animation:none}
.upg-root.upg-compact .upg-spin{width:18px;height:18px;margin:0;border-width:2px;flex:none}
.upg-root.upg-compact .upg-title{font-size:13px;font-weight:500}
.upg-root.upg-compact .upg-sub{display:none}
.upg-root.upg-out{opacity:0;transition:opacity .3s;pointer-events:none}
@keyframes upg-rot{to{transform:rotate(360deg)}}
@keyframes upg-pop{from{opacity:0;transform:translate(-50%,-50%) scale(.92)}}
`;

/** 8s 后解除阻断（收起为顶部横幅）；180s 硬上限整体退场 */
const UNBLOCK_MS = 8_000;
const CAP_MS = 180_000;

export function showUpgradeOverlay(onGiveUp?: () => void): () => void {
  if (!document.getElementById("upg-style")) {
    const style = document.createElement("style");
    style.id = "upg-style";
    style.textContent = STYLE;
    document.head.appendChild(style);
  }

  const root = document.createElement("div");
  root.className = "upg-root";
  root.setAttribute("role", "alert");
  root.innerHTML = `
    <div class="upg-mask"></div>
    <div class="upg-card">
      <div class="upg-spin"></div>
      <div>
        <div class="upg-title">正在更新</div>
        <div class="upg-sub">完成后将自动刷新</div>
      </div>
    </div>`;
  document.body.appendChild(root);

  let done = false;
  const release = () => {
    if (done) return;
    done = true;
    clearTimeout(unblockTimer);
    clearTimeout(capTimer);
    root.classList.add("upg-out");
    setTimeout(() => root.remove(), 300);
  };

  // 弱网兜底：8s 未完成 → 解除阻断，收起为顶部横幅，用户可继续操作旧版
  const unblockTimer = setTimeout(() => {
    root.classList.add("upg-compact");
    root.querySelector<HTMLElement>(".upg-title")!.textContent = "正在后台更新，完成后将自动刷新";
  }, UNBLOCK_MS);

  // 180s 硬上限：释放用户，等待下次自动检测重新提示
  const capTimer = setTimeout(() => {
    release();
    onGiveUp?.();
  }, CAP_MS);

  return release;
}
