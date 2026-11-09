import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { noteRequest } from "@/lib/metrics";

/**
 * 统一成功响应（不做 HTTP 协商缓存）
 * 响应恒为 200 全量 + no-store：浏览器/CDN 无 ETag 可协商，不会出现 304；
 * 新鲜度完全由移动端 SW 的 network-first + 60s 保鲜回退管理。
 *
 * 历史：曾用 ETag 支持 304（body sha1），但部署在 CDN 后，CDN 会拿缓存副本直接回 304 给 SW，
 * Chromium 在 SW 内 fetch 收到 304 不会合并 HTTP 缓存体，透传空响应让页面拿到空数据
 * （考勤页误显示「未启用打卡」/打卡列表空白，打卡页最严重）。客户端条件头（旧 SW/旧 CDN 缓存）
 * 在无 ETag 响应下自然失效：服务端永远 200 全量，旧客户端不升级也能自愈。
 */
export function ok<T>(data: T, status = 200) {
  noteRequest(status);
  const body = JSON.stringify({ ok: true, data });
  return new NextResponse(body, {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      // 不缓存（no-store）：浏览器与 CDN 都不做存储/304 协商，杜绝 SW 内 304 空体问题
      "cache-control": "no-store",
    },
  });
}

/** 统一失败响应（同样 no-store：错误响应绝不能被浏览器/CDN/SW 缓存，否则权限恢复后仍持续报错） */
export function fail(message: string, status = 400, extra?: Record<string, unknown>) {
  noteRequest(status);
  return NextResponse.json(
    { ok: false, error: message, ...extra },
    { status, headers: { "cache-control": "no-store" } },
  );
}

/** 提取可安全返回给客户端的错误文案：业务错误透传，其他（Prisma/网络/未知）一律通用文案不泄漏内部细节 */
export function safeErrMsg(e: unknown, fallback: string): string {
  return e instanceof BizError ? e.message : fallback;
}

/** 捕获异常并返回 500；任何环境都不透传内部错误细节（Prisma/堆栈/SQL），细节仅进服务端日志 */
export function handleError(e: unknown, context?: string) {
  if (e instanceof BizError) return fail(e.message, e.status);
  console.error(`[api${context ? ":" + context : ""}]`, e);
  return fail("服务器内部错误，请稍后重试", 500);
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

/** 从 zod 解析失败的 error 里取出可读信息（避免暴露技术细节） */
export function zodMessage(e: unknown): string {
  if (e && typeof e === "object" && "issues" in e) {
    const issues = (e as { issues: { path: (string | number)[]; message: string }[] }).issues;
    if (issues?.length) {
      const first = issues[0];
      const field = first.path.join(".");
      const msg = first.message;
      // 常见类型错误转为友好中文提示，不暴露 "expected int / received number" 等技术细节
      if (msg.includes("expected int")) return `${field || "该字段"} 必须为数字`;
      if (msg.includes("Invalid type")) return `${field || "该字段"} 类型不正确`;
      if (msg.includes("too small")) return `${field || "该字段"} 过小`;
      if (msg.includes("too big")) return `${field || "该字段"} 过大`;
      return `${field || "该字段"}：${msg}`;
    }
  }
  return "参数校验失败";
}
