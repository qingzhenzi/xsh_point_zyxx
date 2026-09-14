/**
 * 进程内轻量指标（零依赖、单线程无锁，重启清零）：
 * - 请求计数：所有 API 响应都经由 lib/response 的 ok/fail，在此统一挂载
 * - 登录计数：登录成功/失败（失败含 altcha 失败、密码错误等）
 * 内存计数仅反映本进程运行周期，历史累计以审计表为准（scope=auth）。
 */

const startedAt = Date.now();

const requests = { total: 0, ok: 0, clientError: 0, serverError: 0 };
const logins = { success: 0, failed: 0 };

/** 记录一次 API 响应（ok/fail 内部调用，勿在业务代码直接使用） */
export function noteRequest(status: number) {
  requests.total++;
  if (status < 400) requests.ok++;
  else if (status < 500) requests.clientError++;
  else requests.serverError++;
}

/** 记录一次登录尝试结果 */
export function noteLogin(success: boolean) {
  if (success) logins.success++;
  else logins.failed++;
}

/** 当前指标快照 */
export function metricsSnapshot() {
  return {
    startedAt: new Date(startedAt).toISOString(),
    uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    requests: { ...requests },
    logins: { ...logins },
  };
}
