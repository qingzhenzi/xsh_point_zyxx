import { BrowserSpeechProvider } from "./browser";
import { AliyunSpeechProvider } from "./aliyun";
import type { SpeechProvider, SpeechProviderId } from "./types";

export type { SpeechCallbacks, SpeechProvider, SpeechProviderId, SpeechUpdate } from "./types";
export { SpeechError } from "./types";
export { browserSpeechSupported } from "./browser";
export { composeSpeechText } from "./transcript";

export function createSpeechProvider(id: SpeechProviderId = "browser"): SpeechProvider {
  if (id === "aliyun") return new AliyunSpeechProvider();
  return new BrowserSpeechProvider();
}
