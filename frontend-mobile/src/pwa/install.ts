/**
 * PWA 安装入口：
 * - Android/桌面 Chrome：捕获 beforeinstallprompt，用户点「添加到主屏幕」时再 prompt()；
 * - iOS Safari：没有 beforeinstallprompt，给出「分享 → 添加到主屏幕」图文指引；
 * - 已独立窗口运行：显示「已在主屏运行」，不再提示。
 * 不自动弹安装框，避免打断用户；入口放在「我的」页。
 */
import { computed, ref } from "vue";
import { showDialog, showToast } from "vant";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

export type InstallResult = "accepted" | "dismissed" | "ios" | "unsupported" | "installed";

const deferred = ref<BeforeInstallPromptEvent | null>(null);
const installed = ref(false);
let bound = false;

function isStandalone() {
  try {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      window.matchMedia("(display-mode: fullscreen)").matches ||
      // iOS Safari 专有属性
      (navigator as Navigator & { standalone?: boolean }).standalone === true
    );
  } catch {
    return false;
  }
}

/** 是否 iPhone/iPad（iPadOS 13+ 的桌面 UA 用 maxTouchPoints 识别） */
export function detectIOS() {
  const ua = navigator.userAgent;
  return /iphone|ipad|ipod/i.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function initInstallPrompt() {
  if (bound || typeof window === "undefined") return;
  bound = true;
  installed.value = isStandalone();

  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); // 不自动弹，由「我的」页按钮触发
    deferred.value = e as BeforeInstallPromptEvent;
  });
  window.addEventListener("appinstalled", () => {
    installed.value = true;
    deferred.value = null;
    showToast("已添加到主屏幕");
  });
}

export function useInstallPrompt() {
  initInstallPrompt();
  const canInstall = computed(() => !!deferred.value);
  const ios = detectIOS();

  async function install(): Promise<InstallResult> {
    if (installed.value || isStandalone()) return "installed";
    if (deferred.value) {
      const evt = deferred.value;
      deferred.value = null;
      await evt.prompt();
      const choice = await evt.userChoice;
      return choice.outcome;
    }
    if (ios) {
      await showDialog({
        title: "添加到主屏幕",
        message:
          "1. 用 Safari 打开本页\n2. 点底部「分享」按钮\n3. 选择「添加到主屏幕」\n4. 点右上角「添加」",
        confirmButtonText: "知道了",
        messageAlign: "left",
      }).catch(() => {});
      return "ios";
    }
    showToast("浏览器未提供安装入口，请用菜单「安装应用 / 添加到主屏」");
    return "unsupported";
  }

  return { installed, canInstall, isIOS: ios, install, isStandalone };
}
