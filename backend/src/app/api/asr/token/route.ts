import { requireUser } from "@/lib/auth";
import { ok, fail } from "@/lib/response";
import { getNlsToken, aliyunAsrConfigured } from "@/lib/aliyun-nls";

/**
 * 阿里云实时语音识别临时 Token。
 * 只有登录用户可获取；AccessKey Secret 只在服务端使用，前端只拿短期 Token + AppKey。
 */
export async function GET() {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    if (!aliyunAsrConfigured()) {
      return fail("语音识别未配置：请设置 ALIYUN_ASR_ACCESS_KEY_ID / SECRET / APP_KEY", 503);
    }

    const token = await getNlsToken();
    return ok(token);
  } catch (e) {
    // 这里返回可读的上游错误（不含 AccessKey/Token），方便设置页定位 AppKey/权限/网络问题；
    // 其他未知异常仍只返回通用文案。
    const message = e instanceof Error ? e.message : "语音识别 Token 获取失败";
    console.error("[asr/token]", message);
    return fail(message || "语音识别 Token 获取失败", 502);
  }
}
