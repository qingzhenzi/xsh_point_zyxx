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
  // 绝不透传底层技术细节：若消息包含数据库/Prisma/Zod 等内部关键字，统一返回通用提示
  const safeMsg = isInternalErrorMsg(message) ? "请求参数有误，请检查后重试" : message;
  return NextResponse.json(
    { ok: false, error: safeMsg, ...extra },
    { status, headers: { "cache-control": "no-store" } },
  );
}

/** 判断错误消息是否包含底层技术细节，应屏蔽后返回通用提示 */
function isInternalErrorMsg(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes("expected int") ||
    lower.includes("received number") ||
    lower.includes("invalid type") ||
    lower.includes("unique constraint") ||
    lower.includes("foreign key constraint") ||
    lower.includes("prisma") ||
    lower.includes("sql") ||
    lower.includes("constraint failed") ||
    lower.includes("at position") ||
    lower.includes("identifier") ||
    lower.includes("column") ||
    lower.includes("table") ||
    lower.includes("database")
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
    const issues = (e as { issues: { path: (string | number)[]; code?: string; message: string }[] }).issues;
    if (issues?.length) {
      const first = issues[0];
      const field = first.path.join(".");
      const code = first.code;
      const msg = first.message;
      // 按 Zod 错误码返回友好中文提示，绝不透传原始技术消息
      if (code === "invalid_type") return `${field || "该字段"} 类型不正确`;
      if (code === "too_small") return `${field || "该字段"} 过小`;
      if (code === "too_big") return `${field || "该字段"} 过大`;
      if (code === "invalid_string") return `${field || "该字段"} 格式不正确`;
      if (code === "invalid_date") return `${field || "该字段"} 日期不正确`;
      if (msg.includes("expected int") || msg.includes("received number")) return `${field || "该字段"} 必须为数字`;
      // 其他未知码统一返回通用提示，不暴露原始消息
      return `${field || "该字段"} 校验不通过`;
    }
  }
  return "参数校验失败";
}
