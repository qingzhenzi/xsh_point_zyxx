import { requireUser } from "@/lib/auth";
import { ok, fail, handleError } from "@/lib/response";
import { getPublicNlsProfiles, aliyunAsrConfigured } from "@/lib/aliyun-nls";

/**
 * 返回后端配置的阿里云语音模型项目（不包含 AppKey）。
 * 页面据此渲染“模型/项目”下拉；模型本身由阿里云项目决定，不能通过 WebSocket 参数切换。
 */
export async function GET() {
  try {
    const auth = await requireUser();
    if (!auth.ok) return fail(auth.error, auth.status);

    const data = getPublicNlsProfiles();
    return ok({ ...data, configured: aliyunAsrConfigured() });
  } catch (e) {
    return handleError(e, "asr/profiles");
  }
}
