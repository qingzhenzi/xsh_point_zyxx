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
  const needCode = ref(false); // 组织开启了访问密码：需先输入密码
  const accessHint = ref(""); // 访客端自定义提示文案（组织设置；空 = 默认文案）

  const TOKEN_KEY = `public-token:${orgId}`;
  const NONCE_KEY = `public-nonce:${orgId}`;

  /** 每个标签页独立随机 nonce；token 只认这个 nonce（旧页面回退 x-client-id） */
  function randomNonce(): string {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === "function") return c.randomUUID();
    const bytes = new Uint8Array(16);
    if (c && typeof c.getRandomValues === "function") c.getRandomValues(bytes);
    else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }

  function getNonce(): string {
    try {
      const old = sessionStorage.getItem(NONCE_KEY);
      if (old && /^[A-Za-z0-9_-]{8,128}$/.test(old)) return old;
      const n = randomNonce();
      sessionStorage.setItem(NONCE_KEY, n);
      return n;
    } catch {
      return randomNonce();
    }
  }

  function hasToken(): boolean {
    try {
      const token = sessionStorage.getItem(TOKEN_KEY);
      const nonce = sessionStorage.getItem(NONCE_KEY);
      if (token && !nonce) {
        // 旧 token 没有浏览器绑定，后端会拒绝；直接清掉走重新验证，避免多一次 401
        sessionStorage.removeItem(TOKEN_KEY);
        return false;
      }
      return !!token && !!nonce;
    } catch {
      return false;
    }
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

  /** AltchaWidget @verified：payload 换令牌；成功返回 true（页面随后重新加载）。
   * 组织开启访问密码时需带 code；服务端 401 needCode 时进入密码输入状态 */
  async function onAltchaVerified(payload: string, code?: string): Promise<boolean> {
    verifying.value = true;
    try {
      // 必须在请求前生成并写入：http 拦截器会把它作为 x-public-nonce 发给 access 接口
      getNonce();
      const { token } = await orgApi.publicAccess(orgId, payload, code);
      sessionStorage.setItem(TOKEN_KEY, token);
      needVerify.value = false;
      needCode.value = false;
      passed.value = true;
      return true;
    } catch (e) {
      // 需要访问密码 / 密码错误：展示密码输入（401 响应携带 needCode 与组织自定义提示）
      const data = (e instanceof ApiError ? e.data : undefined) ?? {};
      if (data.needCode) {
        needCode.value = true;
        if (typeof data.hint === "string" && data.hint) accessHint.value = data.hint;
      }
      // 换取失败（payload 无效/过期/密码错）：返回 false，页面重置 widget 让访客重试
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

  return { needVerify, verifying, passed, needCode, accessHint, ensure, onAltchaVerified };
}

/** 判断错误是否为公示接口 401（用于页面区分「需要验证」与「组织未公开」等其他失败） */
export function isPublicAuthError(e: unknown): boolean {
  return e instanceof ApiError && e.status === 401;
}
