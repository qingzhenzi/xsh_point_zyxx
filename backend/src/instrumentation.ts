/**
 * Next.js 服务启动钩子：在 Node.js 运行时启动日程定时任务调度器。
 * 见 https://nextjs.org/docs/app/building-your-application/optimizing/instrumentation
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startScheduler } = await import("@/lib/scheduler");
  startScheduler();
}
