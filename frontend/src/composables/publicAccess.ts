import { onBeforeUnmount, onMounted, ref } from "vue";
import { orgApi } from "@/api";
import { ApiError } from "@/api/http";

/**
 * 公示页人机验证流程（防刷）：
 * - 进入页面先看本地是否已有有效令牌（sessionStorage，30 分钟内有效）
 * - 无令牌/请求返回 401 时进入 needVerify 状态，页面展示 <AltchaWidget>
 * - 访客完成 PoW 后 onAltchaVerified 用 payload 换取令牌，成功后由页面重新加载数据
 * 令牌的携带（x-public-token）与失效清除统一由 api/http.ts 拦截器处理。
 */
export function usePublicAccess(orgId: string) {
  const needVerify = ref(false); // 展示人机验证 UI
  const verifying = ref(false); // payload 换令牌中
  const passed = ref(false); // 本轮已通过（用于页面区分「等待验证」与「验证通过加载中」）

  const TOKEN_KEY = `public-token:${orgId}`;

  function hasToken(): boolean {
    return !!sessionStorage.getItem(TOKEN_KEY);
  }

  /** 进入页面/重试前调用：本地无令牌直接进入验证状态（不发无用请求） */
  function ensure(): boolean {
    if (hasToken()) {
      passed.value = true;
      return true;
    }
    needVerify.value = true;
    return false;
  }

  /** AltchaWidget @verified：payload 换令牌；成功返回 true（页面随后重新加载） */
  async function onAltchaVerified(payload: string): Promise<boolean> {
    verifying.value = true;
    try {
      const { token } = await orgApi.publicAccess(orgId, payload);
      sessionStorage.setItem(TOKEN_KEY, token);
      needVerify.value = false;
      passed.value = true;
      return true;
    } catch {
      // 换取失败（payload 无效/过期）：返回 false，页面重置 widget 让访客重试
      return false;
    } finally {
      verifying.value = false;
    }
  }

  /** 令牌中途失效：http 层广播的 public-auth-required → 重新进入验证状态 */
  function onAuthRequired(e: Event) {
    const detail = (e as CustomEvent).detail as { orgId?: string } | undefined;
    if (detail?.orgId === orgId) {
      needVerify.value = true;
    }
  }

  onMounted(() => window.addEventListener("public-auth-required", onAuthRequired));
  onBeforeUnmount(() => window.removeEventListener("public-auth-required", onAuthRequired));

  return { needVerify, verifying, passed, ensure, onAltchaVerified };
}

/** 判断错误是否为公示接口 401（用于页面区分「需要验证」与「组织未公开」等其他失败） */
export function isPublicAuthError(e: unknown): boolean {
  return e instanceof ApiError && e.status === 401;
}
