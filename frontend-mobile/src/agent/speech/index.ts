import { BrowserSpeechProvider } from "./browser";
import { AliyunSpeechProvider } from "./aliyun";
import type { SpeechProvider, SpeechProviderId } from "./types";

export type { SpeechCallbacks, SpeechProvider, SpeechProviderId, SpeechUpdate } from "./types";
export { SpeechError } from "./types";
export { browserSpeechSupported } from "./browser";
export { composeSpeechText } from "./transcript";

export interface SpeechProviderOptions {
  /** 阿里云模型项目 id（后端 ALIYUN_ASR_PROFILES 的 id）；空 = 默认项目 */
  profile?: string;
}

export function createSpeechProvider(id: SpeechProviderId = "browser", options: SpeechProviderOptions = {}): SpeechProvider {
  if (id === "aliyun") return new AliyunSpeechProvider(options.profile);
  return new BrowserSpeechProvider();
}
