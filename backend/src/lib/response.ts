import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { noteRequest } from "@/lib/metrics";

/**
 * 统一成功响应（带 ETag 条件请求支持）
 * 移动端 http 层对 GET 附带 If-None-Match：内容未变化时返回 304 空响应，
 * 客户端本地重放上次数据 —— 省流量省解析；写入类请求不会带该头，不受影响
 */
export async function ok<T>(data: T, status = 200) {
  noteRequest(status);
  const body = JSON.stringify({ ok: true, data });
  const res = new NextResponse(body, {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      // 跨域部署时允许前端读取 ETag（同源无影响）
      "access-control-expose-headers": "etag",
      // 强制浏览器每次回源校验（ETag 未变则 304）：
      // 无此头时浏览器会对带 ETag 的 GET 做启发式缓存，XHR 手动刷新拿到旧响应体（公示页“刷新不新鲜”问题）
      "cache-control": "no-cache",
    },
  });
  try {
    const etag = `W/"${createHash("sha1").update(body).digest("base64url").slice(0, 20)}"`;
    const inm = (await headers()).get("if-none-match");
    if (inm && inm === etag) {
      noteRequest(304);
      return new NextResponse(null, { status: 304, headers: { etag, "cache-control": "no-cache" } });
    }
    res.headers.set("etag", etag);
  } catch {
    /* 非请求上下文调用（预热/脚本）：跳过条件请求支持 */
  }
  return res;
}

/** 统一失败响应 */
export function fail(message: string, status = 400, extra?: Record<string, unknown>) {
  noteRequest(status);
  return NextResponse.json({ ok: false, error: message, ...extra }, { status });
}

/** 捕获异常并返回 500；生产环境隐藏内部错误细节，避免泄漏 Prisma/堆栈信息 */
export function handleError(e: unknown, context?: string) {
  if (e instanceof BizError) return fail(e.message, e.status);
  console.error(`[api${context ? ":" + context : ""}]`, e);
  if (process.env.NODE_ENV === "production") return fail("服务器内部错误，请稍后重试", 500);
  const message = e instanceof Error ? e.message : "服务器内部错误";
  return fail(message, 500);
}

/** 业务错误：可预测、由调用方输入或状态导致，返回 4xx 而非 500 */
export class BizError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "BizError";
    this.status = status;
  }
}

/** 从 zod 解析失败的 error 里取出可读信息 */
export function zodMessage(e: unknown): string {
  if (e && typeof e === "object" && "issues" in e) {
    const issues = (e as { issues: { path: (string | number)[]; message: string }[] }).issues;
    if (issues?.length) {
      const first = issues[0];
      const field = first.path.join(".");
      return `${field}: ${first.message}`;
    }
  }
  return "参数校验失败";
}
