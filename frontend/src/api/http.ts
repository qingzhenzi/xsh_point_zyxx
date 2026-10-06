import axios, { AxiosError } from "axios";

/** 后端统一响应：{ ok: true, data } 或 { ok: false, error } */
export interface ApiEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export const http = axios.create({
  // API 基地址：构建时可用 VITE_API_BASE 注入（如 https://api.example.com，跨域需后端开 CORS）；
  // 默认 "/api" 走同源相对路径，由同站 nginx 反代到后端（推荐，无跨域问题）
  baseURL: (import.meta.env.VITE_API_BASE as string | undefined) || "/api",
  withCredentials: true,
  timeout: 20000,
});

/** 请求失败（业务错误或 HTTP 错误）时抛出带 message 的 Error */
export class ApiError extends Error {
  status?: number;
  /** 服务端 fail(message, status, extra) 附加字段（如公示页 needCode/hint） */
  data?: Record<string, unknown>;
  constructor(message: string, status?: number, data?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

http.interceptors.response.use(
  (res) => {
    // 广播请求结果（移动端同步角标消费；桌面端无监听者，零影响）
    // cachedAt > 0 表示响应来自 SW 缓存兕底（离线/超时回退），消费方应标记“数据来自缓存”
    const swCachedAt = Number((res.headers?.["x-sw-cached-at"] as string) || 0);
    window.dispatchEvent(new CustomEvent("api:done", { detail: { ok: true, cachedAt: swCachedAt } }));
    const body = res.data as ApiEnvelope<unknown>;
    if (body && typeof body === "object" && "ok" in body) {
      if (body.ok) return res;
      window.dispatchEvent(new CustomEvent("api:done", { detail: { ok: false } }));
      throw new ApiError(body.error || "请求失败", res.status, body as Record<string, unknown>);
    }
    return res;
  },
  (err: AxiosError<ApiEnvelope<unknown>>) => {
    window.dispatchEvent(new CustomEvent("api:done", { detail: { ok: false } }));
    const status = err.response?.status;
    const message = err.response?.data?.error || err.message || "网络错误";
    // 公示页令牌缺失/过期：清除本地令牌并广播，公示页监听后重新弹人机验证
    if (status === 401) {
      const orgMatch = (err.config?.url || "").match(/\/org\/public\/([^/?]+)/);
      if (orgMatch) {
        sessionStorage.removeItem(`public-token:${orgMatch[1]}`);
        window.dispatchEvent(new CustomEvent("public-auth-required", { detail: { orgId: orgMatch[1] } }));
      }
    }
    throw new ApiError(message, status, (err.response?.data ?? undefined) as Record<string, unknown> | undefined);
  }
);

/** 设备标识：同一浏览器稳定（审计主体绑定用，后端存入 AuditActor.clientId） */
function getClientId(): string {
  const KEY = "x-client-id";
  let id = localStorage.getItem(KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(KEY, id);
  }
  return id;
}

http.interceptors.request.use((config) => {
  // 广播请求开始（移动端同步角标的“同步中”状态；与 api:done 配对）
  window.dispatchEvent(new CustomEvent("api:start"));
  config.headers.set("x-client-id", getClientId());
  // 公示页防刷令牌：/org/public/* 请求自动附带 sessionStorage 中的短时令牌（altcha 验证后签发）
  const orgMatch = (config.url || "").match(/\/org\/public\/([^/?]+)/);
  if (orgMatch) {
    const token = sessionStorage.getItem(`public-token:${orgMatch[1]}`);
    if (token) config.headers.set("x-public-token", token);
  }
  return config;
});

/** 发起请求并直接解包 data */
export async function request<T = unknown>(config: Parameters<typeof http.request>[0]): Promise<T> {
  const res = await http.request<ApiEnvelope<T>>(config);
  return res.data.data as T;
}

/** 下载文件（blob 响应，CSV 导出等用） */
export async function download(url: string, params: Record<string, unknown> = {}, timeout = 60000): Promise<Blob> {
  const res = await http.request<Blob>({ method: "GET", url, params, responseType: "blob", timeout });
  return res.data;
}
