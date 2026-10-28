/**
 * 本机图片文字识别（OCR）兜底。
 *
 * 优先使用浏览器原生 TextDetector（支持时零下载）；
 * 否则按需加载部署在同源的 tesseract.js + tessdata_fast（public/ocr，约 10MB，懒加载一次后由 SW 缓存）。
 * 全流程在浏览器内完成，图片不会上传到任何服务器。
 *
 * 资源生成：npm run ocr:setup（见 scripts/fetch-ocr-assets.mjs）。
 */

const BASE = import.meta.env.BASE_URL || "/";
const OCR_ROOT = `${BASE.replace(/\/$/, "")}/ocr`;
const LANG = "chi_sim+eng";

let assetsChecked: Promise<boolean> | null = null;
/** 资源是否可用（UI 状态用；也避免在没部署 OCR 时反复 404） */
export let ocrAssetsAvailable = false;

interface TesseractWorkerLike {
  recognize: (
    image: Blob | File | ImageData | HTMLCanvasElement,
    options?: Record<string, unknown>,
    output?: Record<string, boolean>
  ) => Promise<{ data: { text: string } }>;
  terminate: () => Promise<unknown>;
}

let workerPromise: Promise<TesseractWorkerLike> | null = null;
let workerInstance: TesseractWorkerLike | null = null;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

export interface OcrProgress {
  status: string;
  progress: number;
}

/** 同源 OCR 资源探测（只发 HEAD，不下载大文件） */
export function checkOcrAssets(): Promise<boolean> {
  if (assetsChecked) return assetsChecked;
  assetsChecked = (async () => {
    const url = `${OCR_ROOT}/lang/chi_sim.traineddata.gz`;
    try {
      const res = await fetch(url, { method: "HEAD" });
      ocrAssetsAvailable = res.ok;
    } catch {
      // 离线时 HEAD 会失败，但资源可能已由 Service Worker 缓存：查一下 CacheStorage
      try {
        ocrAssetsAvailable = !!(await caches.match(url));
      } catch {
        ocrAssetsAvailable = false;
      }
    }
    return ocrAssetsAvailable;
  })();
  return assetsChecked;
}

function resetIdleTimer() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    const w = workerInstance;
    workerInstance = null;
    workerPromise = null;
    void w?.terminate().catch(() => {});
  }, 90_000);
}

async function getWorker(onProgress?: (p: OcrProgress) => void): Promise<TesseractWorkerLike> {
  if (workerPromise) return workerPromise;
  workerPromise = (async () => {
    const mod = await import("tesseract.js");
    const createWorker = (mod as unknown as { createWorker: (...args: unknown[]) => Promise<TesseractWorkerLike> }).createWorker;
    const worker = await createWorker(LANG, 1, {
      workerPath: `${OCR_ROOT}/worker.min.js`,
      // 指定单文件，避免把 tesseract.js-core 全部构建（约 40MB）都部署/下载
      corePath: `${OCR_ROOT}/core/tesseract-core-simd-lstm.wasm.js`,
      langPath: `${OCR_ROOT}/lang`,
      gzip: true,
      logger: (m: { status?: string; progress?: number }) => {
        if (m?.status) onProgress?.({ status: m.status, progress: Number(m.progress) || 0 });
      },
    });
    workerInstance = worker;
    resetIdleTimer();
    return worker;
  })();
  try {
    return await workerPromise;
  } catch (e) {
    workerPromise = null;
    throw e;
  }
}

/** 用原生 Shape Detection API 识别文字（Chrome/Android 部分版本支持，速度快） */
async function detectWithTextDetector(file: Blob): Promise<string | null> {
  const Ctor = (globalThis as unknown as { TextDetector?: new () => { detect: (img: ImageBitmap) => Promise<{ rawValue?: string }[]> } }).TextDetector;
  if (!Ctor) return null;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    const detector = new Ctor();
    const blocks = await detector.detect(bitmap);
    const text = blocks.map((b) => b.rawValue ?? "").filter(Boolean).join("\n");
    return text.trim() || null;
  } catch {
    return null;
  } finally {
    bitmap?.close?.();
  }
}

export interface OcrResult {
  text: string;
  engine: "text-detector" | "tesseract";
}

/**
 * 识别单张图片。失败返回 null（调用方降级为“没识别到文字”，不阻塞聊天）。
 * @param onProgress 仅 tesseract 下载/识别时回调
 */
export async function recognizeImage(file: Blob, onProgress?: (p: OcrProgress) => void): Promise<OcrResult | null> {
  const native = await detectWithTextDetector(file);
  if (native) return { text: native, engine: "text-detector" };

  if (!(await checkOcrAssets())) return null;
  try {
    const worker = await getWorker(onProgress);
    onProgress?.({ status: "recognizing text", progress: 0.9 });
    const { data } = await worker.recognize(file, {}, { text: true });
    resetIdleTimer();
    const text = (data?.text ?? "").trim();
    return text ? { text, engine: "tesseract" } : null;
  } catch {
    return null;
  }
}

/** 页面卸载时释放 worker（避免后台占用内存） */
export function disposeOcr() {
  if (idleTimer) clearTimeout(idleTimer);
  const w = workerInstance;
  workerInstance = null;
  workerPromise = null;
  void w?.terminate().catch(() => {});
}
