export type SpeechProviderId = "browser" | "aliyun";

export interface SpeechUpdate {
  /** 已确定文字（累计） */
  finalText: string;
  /** 当前临时识别文字（会被下一帧覆盖） */
  interimText: string;
}

export interface SpeechCallbacks {
  onStart?: () => void;
  onUpdate: (update: SpeechUpdate) => void;
  onError: (message: string) => void;
  onEnd: () => void;
}

/**
 * 语音识别 Provider 抽象：
 * - browser：浏览器原生 Web Speech API（零配置，Chrome 可能走厂商云端）；
 * - aliyun：预留，需后端短期 token + AccessKey/AppKey，当前不启用。
 *
 * 约定：语音只产出文字，不自动发送、不直接执行任何操作。
 */
export interface SpeechProvider {
  readonly id: SpeechProviderId;
  available(): boolean;
  start(callbacks: SpeechCallbacks): void;
  stop(): void;
  abort(): void;
}

export class SpeechError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SpeechError";
  }
}
