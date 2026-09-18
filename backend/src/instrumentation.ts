/**
 * Next.js 服务启动钩子：在 Node.js 运行时启动日程定时任务调度器。
 * 见 https://nextjs.org/docs/app/building-your-application/optimization/instrumentation
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  // 生产环境强制安全密钥（防止以默认/占位密钥上线 → 任何人可伪造会话 JWT）
  if (process.env.NODE_ENV === "production") {
    const problems: string[] = [];
    for (const key of ["SESSION_SECRET", "ALTCHA_HMAC_KEY"]) {
      const val = process.env[key] ?? "";
      if (val.length < 32) problems.push(`${key} 未设置或长度不足 32 字符`);
      else if (/change-me|insecure|dev-only|please-/i.test(val)) problems.push(`${key} 仍为占位默认值`);
    }
    if (problems.length) {
      console.error(`[startup] 生产环境安全检查未通过，拒绝启动：\n  - ${problems.join("\n  - ")}\n请用 openssl rand -base64 32 生成密钥写入 .env`);
      process.exit(1);
    }
  }

  const { startScheduler } = await import("@/lib/scheduler");
  startScheduler();
}
