import axios, { AxiosError } from "axios";

/** 后端统一响应：{ ok: true, data } 或 { ok: false, error } */
export interface ApiEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

export const http = axios.create({
  baseURL: "/api",
  withCredentials: true,
  timeout: 20000,
});

/** 请求失败（业务错误或 HTTP 错误）时抛出带 message 的 Error */
export class ApiError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

http.interceptors.response.use(
  (res) => {
    const body = res.data as ApiEnvelope<unknown>;
    if (body && typeof body === "object" && "ok" in body) {
      if (body.ok) return res;
      throw new ApiError(body.error || "请求失败", res.status);
    }
    return res;
  },
  (err: AxiosError<ApiEnvelope<unknown>>) => {
    const status = err.response?.status;
    const message = err.response?.data?.error || err.message || "网络错误";
    throw new ApiError(message, status);
  }
);

/** 发起请求并直接解包 data */
export async function request<T = unknown>(config: Parameters<typeof http.request>[0]): Promise<T> {
  const res = await http.request<ApiEnvelope<T>>(config);
  return res.data.data as T;
}
