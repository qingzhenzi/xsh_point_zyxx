import type { SpeechCallbacks, SpeechProvider } from "./types";
import { SpeechError } from "./types";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}
interface SpeechRecognitionErrorLike {
  error?: string;
  message?: string;
}
interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export function browserSpeechSupported(): boolean {
  return !!getCtor();
}

/**
 * 浏览器原生语音识别。
 *
 * 注意：Chrome/Edge 的 Web Speech API 通常由浏览器厂商云端识别，音频可能离开设备；
 * Safari 走 Apple。这个 Provider 只是把识别结果填进输入框，不自动发送。
 */
export class BrowserSpeechProvider implements SpeechProvider {
  readonly id = "browser" as const;
  private recognition: SpeechRecognitionLike | null = null;
  private active = false;
  private finalText = "";
  private ended = false;

  available(): boolean {
    return browserSpeechSupported();
  }

  start(callbacks: SpeechCallbacks) {
    if (this.active) return;
    const Ctor = getCtor();
    if (!Ctor) throw new SpeechError("当前浏览器不支持语音识别，请使用 Chrome/Edge/Safari");
    this.abort();
    this.finalText = "";
    this.ended = false;

    const rec = new Ctor();
    this.recognition = rec;
    rec.lang = "zh-CN";
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      this.active = true;
      callbacks.onStart?.();
    };
    rec.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const text = result?.[0]?.transcript ?? "";
        if (!text) continue;
        if (result.isFinal) this.finalText += text;
        else interim += text;
      }
      callbacks.onUpdate({ finalText: this.finalText, interimText: interim });
    };
    rec.onerror = (event) => {
      this.active = false;
      const message = speechErrorMessage(event.error);
      // aborted 是主动取消，不提示
      if (message) callbacks.onError(message);
    };
    rec.onend = () => {
      this.active = false;
      if (!this.ended) {
        this.ended = true;
        callbacks.onEnd();
      }
    };

    try {
      rec.start();
    } catch (e) {
      this.active = false;
      this.recognition = null;
      throw e instanceof SpeechError ? e : new SpeechError("语音识别启动失败，请重试");
    }
  }

  stop() {
    if (!this.active || !this.recognition) return;
    try {
      this.recognition.stop();
    } catch {
      /* 忽略 */
    }
  }

  abort() {
    const rec = this.recognition;
    this.recognition = null;
    this.active = false;
    if (!rec) return;
    try {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      rec.abort();
    } catch {
      /* 忽略 */
    }
  }
}

function speechErrorMessage(code?: string): string {
  switch (code) {
    case "not-allowed":
    case "service-not-allowed":
      return "麦克风权限被拒绝，请在浏览器设置中允许麦克风后重试";
    case "audio-capture":
      return "没有检测到可用麦克风";
    case "no-speech":
      return "没有听到声音，请再试一次";
    case "network":
      return "语音识别网络异常（浏览器语音可能需要联网）";
    case "aborted":
      return "";
    default:
      return code ? `语音识别失败：${code}` : "语音识别失败，请重试";
  }
}
