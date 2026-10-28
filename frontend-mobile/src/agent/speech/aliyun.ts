import type { SpeechCallbacks, SpeechProvider } from "./types";
import { SpeechError } from "./types";

/**
 * 阿里云 ASR Provider（预留）。
 *
 * 真正接入时需要：
 * 1. 后端新增登录态 token 接口，用 ALIYUN_ACCESS_KEY_ID/SECRET + APPKEY 换短期 token；
 * 2. 前端 getUserMedia → AudioWorklet → 16kHz 单声道 PCM → WebSocket 实时流；
 * 3. 设置页增加“语音识别 Provider”切换与音频上传隐私提示。
 *
 * 现在保持不可用，避免用户误以为音频已经发往阿里云。
 */
export class AliyunSpeechProvider implements SpeechProvider {
  readonly id = "aliyun" as const;

  available(): boolean {
    return false;
  }

  start(_callbacks: SpeechCallbacks): void {
    throw new SpeechError("阿里云 ASR 尚未接入：需要先配置后端 token 接口与 AccessKey/AppKey");
  }

  stop(): void {
    /* 预留 */
  }

  abort(): void {
    /* 预留 */
  }
}
