import { request } from "@/api/http";
import type { SpeechCallbacks, SpeechProvider } from "./types";
import { SpeechError } from "./types";

interface NlsTokenResponse {
  token: string;
  expireTime: number;
  appKey: string;
  region: string;
  wsUrl: string;
}

interface NlsEvent {
  header?: {
    name?: string;
    status?: number;
    status_text?: string;
    task_id?: string;
  };
  payload?: {
    index?: number;
    result?: string;
  };
}

type AudioCtor = new (options?: AudioContextOptions) => AudioContext;

function audioCtor(): AudioCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as {
    AudioContext?: AudioCtor;
    webkitAudioContext?: AudioCtor;
  };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function newId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID().replace(/-/g, "");
  return Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
}

/**
 * 阿里云实时语音识别（NLS WebSocket）。
 *
 * 流程：
 * 1. 前端向后端 /api/asr/token 取短期 Token + AppKey（AccessKey 不进前端）；
 * 2. WebSocket 连接 nls-gateway，发送 StartTranscription；
 * 3. getUserMedia → AudioWorklet → 16kHz 单声道 PCM 二进制帧；
 * 4. 接收 SentenceEnd / TranscriptionResultChanged，只更新输入框；
 * 5. StopTranscription → TranscriptionCompleted。
 *
 * 音频只在识别期间发往阿里云，不落盘、不进对话历史。
 */
export class AliyunSpeechProvider implements SpeechProvider {
  readonly id = "aliyun" as const;
  private readonly profile: string;

  constructor(profile?: string) {
    this.profile = String(profile ?? "").trim();
  }

  private static readonly SAMPLE_RATE = 16000;
  private static readonly FRAME_SAMPLES = 2048;

  private ws: WebSocket | null = null;
  private audioCtx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private worklet: AudioWorkletNode | null = null;
  private gain: GainNode | null = null;
  private moduleUrl = "";
  private tokenAbort: AbortController | null = null;

  private callbacks: SpeechCallbacks | null = null;
  private taskId = "";
  private appKey = "";
  private finalText = "";
  private interimText = "";
  private pending: Int16Array[] = [];
  private started = false;
  private starting = false;
  private stopping = false;
  private ended = false;
  private cancelRequested = false;
  private stopTimer: ReturnType<typeof setTimeout> | undefined;
  private startTimer: ReturnType<typeof setTimeout> | undefined;

  available(): boolean {
    return (
      typeof navigator !== "undefined" &&
      !!navigator.mediaDevices?.getUserMedia &&
      !!audioCtor() &&
      typeof AudioWorkletNode !== "undefined" &&
      typeof WebSocket !== "undefined"
    );
  }

  start(callbacks: SpeechCallbacks): void {
    if (this.active()) return;
    this.reset();
    this.callbacks = callbacks;
    this.starting = true;
    void this.bootstrap(callbacks);
  }

  private async bootstrap(callbacks: SpeechCallbacks) {
    try {
      this.tokenAbort = new AbortController();
      const token = await request<NlsTokenResponse>({
        method: "GET",
        url: "/asr/token",
        ...(this.profile ? { params: { profile: this.profile } } : {}),
        signal: this.tokenAbort.signal,
      });
      if (this.cancelRequested) {
        this.finish();
        return;
      }
      if (!token?.token || !token.appKey || !token.wsUrl) {
        throw new SpeechError("语音识别服务返回的配置不完整");
      }
      this.appKey = token.appKey;
      this.taskId = newId();
      callbacks.onStart?.();
      this.connect(token);
    } catch (e) {
      if (this.cancelRequested) {
        this.finish();
        return;
      }
      this.fail(e);
    }
  }

  private connect(token: NlsTokenResponse) {
    try {
      const url = new URL(token.wsUrl);
      url.searchParams.set("token", token.token);
      const ws = new WebSocket(url.toString());
      this.ws = ws;
      ws.binaryType = "arraybuffer";
      ws.onopen = () => {
        if (this.cancelRequested) return;
        this.sendStart();
        void this.startAudio();
      };
      ws.onmessage = (event) => {
        if (typeof event.data === "string") this.onEvent(event.data);
      };
      ws.onerror = () => {
        if (!this.stopping && !this.ended) this.fail(new SpeechError("阿里云语音连接失败，请检查网络或 Token"));
      };
      ws.onclose = () => {
        if (this.ended) return;
        if (this.stopping) {
          this.finish();
          return;
        }
        this.fail(new SpeechError("阿里云语音连接已断开"));
      };
      // 防止 Token/网络异常时一直停在“连接中”
      this.startTimer = setTimeout(() => {
        if (!this.started && !this.ended) this.fail(new SpeechError("阿里云语音连接超时，请重试"));
      }, 10_000);
    } catch (e) {
      this.fail(e);
    }
  }

  private sendStart() {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        header: {
          appkey: this.appKey,
          message_id: newId(),
          task_id: this.taskId,
          namespace: "SpeechTranscriber",
          name: "StartTranscription",
        },
        payload: {
          format: "pcm",
          sample_rate: AliyunSpeechProvider.SAMPLE_RATE,
          enable_intermediate_result: true,
          enable_punctuation_prediction: true,
          enable_inverse_text_normalization: true,
          max_sentence_silence: 800,
        },
      })
    );
  }

  private sendStop() {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        header: {
          appkey: this.appKey,
          message_id: newId(),
          task_id: this.taskId,
          namespace: "SpeechTranscriber",
          name: "StopTranscription",
        },
      })
    );
  }

  private async startAudio() {
    if (!this.available()) throw new SpeechError("当前浏览器不支持麦克风或 AudioWorklet");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      if (this.cancelRequested) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      this.stream = stream;

      const Ctx = audioCtor();
      if (!Ctx) throw new SpeechError("当前浏览器不支持 AudioContext");
      let ctx: AudioContext;
      try {
        ctx = new Ctx({ sampleRate: AliyunSpeechProvider.SAMPLE_RATE });
      } catch {
        ctx = new Ctx();
      }
      this.audioCtx = ctx;
      if (ctx.state === "suspended") await ctx.resume();

      const source = ctx.createMediaStreamSource(stream);
      this.source = source;
      const workletCode = `
        class PCMProcessor extends AudioWorkletProcessor {
          constructor() { super(); this.buf = new Float32Array(${AliyunSpeechProvider.FRAME_SAMPLES}); this.len = 0; }
          process(inputs) {
            const ch = inputs[0] && inputs[0][0];
            if (ch) {
              for (let i = 0; i < ch.length; i++) {
                this.buf[this.len++] = ch[i];
                if (this.len === this.buf.length) {
                  this.port.postMessage(this.buf.slice(0, this.len));
                  this.len = 0;
                }
              }
            }
            return true;
          }
        }
        registerProcessor("pcm-capture", PCMProcessor);
      `;
      this.moduleUrl = URL.createObjectURL(new Blob([workletCode], { type: "application/javascript" }));
      await ctx.audioWorklet.addModule(this.moduleUrl);
      if (this.cancelRequested || this.ended) {
        stream.getTracks().forEach((t) => t.stop());
        void ctx.close().catch(() => {});
        return;
      }
      const worklet = new AudioWorkletNode(ctx, "pcm-capture");
      this.worklet = worklet;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      this.gain = gain;
      source.connect(worklet);
      worklet.connect(gain);
      gain.connect(ctx.destination);
      worklet.port.onmessage = (event) => {
        const samples = event.data as Float32Array;
        if (samples?.length) this.pushAudio(samples, ctx.sampleRate);
      };
    } catch (e) {
      const name = (e as { name?: string })?.name;
      if (name === "NotAllowedError" || name === "SecurityError") {
        this.fail(new SpeechError("麦克风权限被拒绝，请在浏览器设置中允许麦克风"));
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        this.fail(new SpeechError("没有检测到可用麦克风"));
      } else {
        this.fail(e);
      }
    }
  }

  private pushAudio(samples: Float32Array, sourceRate: number) {
    if (this.ended || this.cancelRequested) return;
    const resampled =
      sourceRate === AliyunSpeechProvider.SAMPLE_RATE ? samples : resampleLinear(samples, sourceRate, AliyunSpeechProvider.SAMPLE_RATE);
    const pcm = new Int16Array(resampled.length);
    for (let i = 0; i < resampled.length; i++) {
      const v = Math.max(-1, Math.min(1, resampled[i]));
      pcm[i] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
    }
    if (!this.started) {
      // 等 TranscriptionStarted 前的少量音频先缓存，避免开头被丢掉
      this.pending.push(pcm);
      if (this.pending.length > 50) this.pending.shift();
      return;
    }
    this.sendPcm(pcm);
  }

  private flushPending() {
    const queued = this.pending;
    this.pending = [];
    for (const pcm of queued) this.sendPcm(pcm);
  }

  private sendPcm(pcm: Int16Array) {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    // Int16Array 的 buffer 类型在 TS 里是 ArrayBufferLike，WebSocket.send 需要 ArrayBuffer
    const bytes = new Uint8Array(pcm.byteLength);
    bytes.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));
    ws.send(bytes.buffer);
  }

  private onEvent(raw: string) {
    let event: NlsEvent;
    try {
      event = JSON.parse(raw) as NlsEvent;
    } catch {
      return;
    }
    const name = event.header?.name ?? "";
    const payload = event.payload ?? {};
    switch (name) {
      case "TranscriptionStarted":
        this.started = true;
        this.starting = false;
        if (this.startTimer) clearTimeout(this.startTimer);
        this.flushPending();
        break;
      case "TranscriptionResultChanged":
        this.interimText = payload.result ?? "";
        this.emit();
        break;
      case "SentenceEnd": {
        const result = payload.result ?? "";
        if (result) this.finalText += result;
        this.interimText = "";
        this.emit();
        break;
      }
      case "TranscriptionCompleted":
        this.finish();
        break;
      case "TaskFailed":
        this.fail(new SpeechError(event.header?.status_text || `阿里云语音识别失败（${event.header?.status ?? "unknown"}）`));
        break;
      default:
        break;
    }
  }

  private emit() {
    this.callbacks?.onUpdate({ finalText: this.finalText, interimText: this.interimText });
  }

  stop() {
    if (this.ended) return;
    if (this.starting && !this.started) {
      this.cancelRequested = true;
      this.tokenAbort?.abort();
      this.finish();
      return;
    }
    if (this.stopping) return;
    this.stopping = true;
    // 停止后禁止再启动麦克风/发送音频（getUserMedia 可能比 Stop 更晚返回）
    this.cancelRequested = true;
    if (this.interimText) {
      this.finalText += this.interimText;
      this.interimText = "";
    }
    this.emit();
    this.sendStop();
    this.stopAudioTracks();
    // 服务端可能因网络原因不回 Completed；最多等 8s 后本地收尾
    this.stopTimer = setTimeout(() => this.finish(), 8000);
  }

  abort() {
    this.cancelRequested = true;
    this.ended = true;
    this.cleanup();
  }

  private fail(error: unknown) {
    if (this.ended) return;
    const message = error instanceof Error ? error.message : "阿里云语音识别失败";
    this.ended = true;
    this.cleanup();
    this.callbacks?.onError(message);
    this.callbacks?.onEnd();
  }

  private finish() {
    if (this.ended) return;
    this.ended = true;
    if (!this.finalText && this.interimText) this.finalText = this.interimText;
    this.interimText = "";
    this.cleanup();
    this.callbacks?.onEnd();
  }

  private stopAudioTracks() {
    this.stream?.getTracks().forEach((t) => t.stop());
  }

  private cleanup() {
    if (this.startTimer) clearTimeout(this.startTimer);
    if (this.stopTimer) clearTimeout(this.stopTimer);
    this.stopTimer = undefined;
    this.startTimer = undefined;
    this.tokenAbort?.abort();
    this.tokenAbort = null;

    try {
      this.worklet?.port.close();
      this.worklet?.disconnect();
    } catch {
      /* 忽略 */
    }
    try {
      this.source?.disconnect();
      this.gain?.disconnect();
    } catch {
      /* 忽略 */
    }
    this.stopAudioTracks();
    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
    }
    if (this.moduleUrl) {
      try {
        URL.revokeObjectURL(this.moduleUrl);
      } catch {
        /* 忽略 */
      }
    }
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        this.ws.close();
      } catch {
        /* 忽略 */
      }
    }
    this.ws = null;
    this.audioCtx = null;
    this.stream = null;
    this.source = null;
    this.worklet = null;
    this.gain = null;
    this.moduleUrl = "";
    this.started = false;
    this.starting = false;
    this.stopping = false;
  }

  private reset() {
    this.cleanup();
    this.callbacks = null;
    this.taskId = "";
    this.appKey = "";
    this.finalText = "";
    this.interimText = "";
    this.pending = [];
    this.ended = false;
    this.cancelRequested = false;
  }

  private active(): boolean {
    return this.starting || !!this.ws || !!this.audioCtx;
  }
}

/** 简单线性重采样；实时语音对音质要求不高，避免引入额外依赖 */
function resampleLinear(input: Float32Array, from: number, to: number): Float32Array {
  if (!input.length || from === to) return input;
  const outLength = Math.max(1, Math.round((input.length * to) / from));
  const out = new Float32Array(outLength);
  const ratio = from / to;
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = input[Math.min(idx, input.length - 1)] ?? 0;
    const b = input[Math.min(idx + 1, input.length - 1)] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}
