/**
 * 本机 OCR 资源准备（可选能力）。
 *
 * 把 tesseract.js worker / core 以及 tessdata_fast 中英文字库复制到 public/ocr，
 * 让图片识别完全走同源静态资源，不依赖任何第三方 CDN 或 AI 服务。
 *
 * 用法：
 *   npm run ocr:setup
 *
 * 不跑这个脚本也能用：助手会降级为端侧模型/本地规则；图片 OCR 会提示不可用。
 * 资源约 10MB，已加入 .gitignore（模型文件不进源码仓库）。
 */
import { createReadStream, createWriteStream, existsSync, mkdirSync, statSync, copyFileSync, unlinkSync } from "node:fs";
import { createGzip } from "node:zlib";
import { pipeline } from "node:stream/promises";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outRoot = path.join(root, "public", "ocr");
const outCore = path.join(outRoot, "core");
const outLang = path.join(outRoot, "lang");

const pkg = (name) => path.join(root, "node_modules", name);
const workerSrc = pkg("tesseract.js/dist/worker.min.js");
const coreSrc = pkg("tesseract.js-core");
const coreFiles = ["tesseract-core-simd-lstm.wasm.js", "tesseract-core-simd-lstm.wasm"];

const LANGS = [
  {
    code: "chi_sim",
    urls: [
      "https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@main/chi_sim.traineddata",
      "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/main/chi_sim.traineddata",
    ],
  },
  {
    code: "eng",
    urls: [
      "https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@main/eng.traineddata",
      "https://raw.githubusercontent.com/tesseract-ocr/tessdata_fast/main/eng.traineddata",
    ],
  },
];

function ensureDir(p) {
  mkdirSync(p, { recursive: true });
}

function logSize(p) {
  const mb = statSync(p).size / 1024 / 1024;
  console.log(`  ${path.relative(root, p)} (${mb.toFixed(1)} MB)`);
}

async function download(url, dest) {
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (!res.body) throw new Error("empty body");
    await pipeline(res.body, createWriteStream(dest));
    return;
  } catch (e) {
    // 某些网络环境下 Node fetch 会被代理/CDN 拦截，回退到系统 curl（Git for Windows 也自带）
    const fallback = spawnSync(
      "curl",
      ["-fL", "--retry", "3", "--connect-timeout", "20", "--max-time", "300", "-o", dest, url],
      { encoding: "utf8" }
    );
    if (fallback.status === 0 && existsSync(dest) && statSync(dest).size > 0) return;
    throw new Error(`fetch 失败（${e instanceof Error ? e.message : e}）；curl 回退也失败`);
  }
}

async function gzipFile(src, dest) {
  await pipeline(createReadStream(src), createGzip({ level: 9 }), createWriteStream(dest));
}

async function main() {
  ensureDir(outCore);
  ensureDir(outLang);

  if (!existsSync(workerSrc)) throw new Error("未找到 tesseract.js，请先 npm install");
  const workerDest = path.join(outRoot, "worker.min.js");
  if (!existsSync(workerDest) || statSync(workerDest).size !== statSync(workerSrc).size) {
    copyFileSync(workerSrc, workerDest);
    logSize(workerDest);
  }

  for (const file of coreFiles) {
    const src = path.join(coreSrc, file);
    if (!existsSync(src)) throw new Error(`缺少 tesseract.js-core/${file}`);
    const dest = path.join(outCore, file);
    if (!existsSync(dest) || statSync(dest).size !== statSync(src).size) {
      copyFileSync(src, dest);
      logSize(dest);
    }
  }
  // Emscripten 在 Web Worker 里用 self.location（worker.min.js）解析 .wasm 路径，
  // 因此 wasm 还要在 /ocr/ 根目录放一份，否则会 404。
  const wasmSrc = path.join(coreSrc, "tesseract-core-simd-lstm.wasm");
  const wasmDest = path.join(outRoot, "tesseract-core-simd-lstm.wasm");
  if (!existsSync(wasmDest) || statSync(wasmDest).size !== statSync(wasmSrc).size) {
    copyFileSync(wasmSrc, wasmDest);
    logSize(wasmDest);
  }

  for (const lang of LANGS) {
    const gz = path.join(outLang, `${lang.code}.traineddata.gz`);
    if (existsSync(gz) && statSync(gz).size > 0) {
      console.log(`  ${path.relative(root, gz)} 已存在，跳过`);
      continue;
    }
    const tmp = path.join(outLang, `${lang.code}.traineddata`);
    console.log(`下载 ${lang.code} 字库…`);
    let lastError;
    for (const url of lang.urls) {
      try {
        await download(url, tmp);
        lastError = null;
        break;
      } catch (e) {
        lastError = e;
        console.warn(`  ${url} 失败：${e instanceof Error ? e.message : e}`);
      }
    }
    if (lastError) throw lastError;
    await gzipFile(tmp, gz);
    logSize(gz);
    // 删除中间文件
    unlinkSync(tmp);
  }

  console.log("OCR 资源就绪：public/ocr");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
