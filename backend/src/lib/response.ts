import { NextResponse } from "next/server";

/** 统一成功响应 */
export function ok<T>(data: T, status = 200) {
  return NextResponse.json({ ok: true, data }, { status });
}

/** 统一失败响应 */
export function fail(message: string, status = 400, extra?: Record<string, unknown>) {
  return NextResponse.json({ ok: false, error: message, ...extra }, { status });
}

/** 捕获异常并返回 500 */
export function handleError(e: unknown, context?: string) {
  const message = e instanceof Error ? e.message : "服务器内部错误";
  console.error(`[api${context ? ":" + context : ""}]`, e);
  return fail(message, 500);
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
