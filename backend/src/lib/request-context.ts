/**
 * 请求上下文（身份/网络/设备），供审计日志绑定操作主体。
 * 读取时机：recordAudit 在请求作用域内直接调 next/headers 的 headers()；
 * 未登录路由可用 metaFromHeaders(req.headers) 显式传入。
 */
import { AsyncLocalStorage } from "node:async_hooks";

export interface RequestMeta {
  /** 客户端真实 IP（代理感知，见 extractIp） */
  ip: string | null;
  /** 原始 User-Agent */
  userAgent: string | null;
  /** 解析出的浏览器（如 Chrome 141 / Firefox 132） */
  browser: string | null;
  /** 解析出的操作系统（如 Windows / macOS / Android 14） */
  os: string | null;
  /** 设备类型：desktop | mobile | tablet | bot */
  device: string | null;
  /** 前端设备标识（localStorage UUID，随 x-client-id 头上报，同一浏览器稳定） */
  clientId: string | null;
  referer: string | null;
}

const als = new AsyncLocalStorage<RequestMeta>();

function clean(v: string | null | undefined, max = 64): string | null {
  const s = v?.trim();
  return s ? s.slice(0, max) : null;
}

/** 去掉 IPv6 映射前缀（::ffff:1.2.3.4 → 1.2.3.4） */
function normalizeIp(raw: string | null | undefined): string | null {
  const s = raw?.trim();
  if (!s) return null;
  return (s.startsWith("::ffff:") ? s.slice(7) : s).slice(0, 64);
}

/**
 * 提取客户端真实 IP，兼容反向代理：
 * - x-forwarded-for：取第一个地址（代理链路中第一个 = 原始客户端，后面的可能是内部节点）
 * - 依次回退 x-real-ip / cf-connecting-ip（Cloudflare）/ true-client-ip / client-ip
 * 部署在 nginx 等代理后时由代理注入这些头；直连时缺失则返回 null。
 */
export function extractIp(h: Headers): string | null {
  const xff = h.get("x-forwarded-for");
  if (xff) {
    const first = normalizeIp(xff.split(",")[0]);
    if (first) return first;
  }
  return (
    normalizeIp(h.get("x-real-ip")) ??
    normalizeIp(h.get("cf-connecting-ip")) ??
    normalizeIp(h.get("true-client-ip")) ??
    normalizeIp(h.get("client-ip"))
  );
}

/** 轻量 UA 解析（零依赖，够审计展示用；识别主流浏览器/OS/设备类型） */
export function parseUserAgent(ua: string | null): { browser: string | null; os: string | null; device: string | null } {
  if (!ua) return { browser: null, os: null, device: null };
  const s = ua.slice(0, 300);

  // bot 优先判断
  if (/bot|crawler|spider|slurp|curl|wget|python-requests|undici|axios\/|node/i.test(s)) {
    const m = s.match(/(curl|wget|python-requests|axios)\/([\d.]+)/i);
    return { browser: m ? `${m[1]}/${m[2]}` : "Bot/脚本", os: null, device: "bot" };
  }

  // 浏览器（顺序敏感：Edg/OPR 要在 Chrome 前判，Safari 最后判）
  let browser: string | null = null;
  const ver = (re: RegExp) => s.match(re)?.[1];
  if (/Edg(e|A|iOS)?\//.test(s)) browser = `Edge ${ver(/Edg(e|A|iOS)?\/([\d.]+)/)?.[2] ?? ""}`.trim();
  else if (/OPR\/|Opera/.test(s)) browser = `Opera ${ver(/OPR\/([\d.]+)/) ?? ""}`.trim();
  else if (/Firefox\//.test(s)) browser = `Firefox ${ver(/Firefox\/([\d.]+)/)}`;
  else if (/Chrome\//.test(s)) browser = `Chrome ${ver(/Chrome\/([\d.]+)/)}`;
  else if (/Version\/[\d.]+.*Safari/.test(s)) browser = `Safari ${ver(/Version\/([\d.]+)/)}`;
  else if (/Safari/.test(s)) browser = "Safari";
  else if (/MSIE|Trident/.test(s)) browser = "IE";
  else browser = clean(s.split(" ")[0], 40);

  // 操作系统
  let os: string | null = null;
  if (/Windows NT 10\.0/.test(s)) os = /Windows NT 10\.0; Win64; x64.*ARM64/.test(s) ? "Windows 11" : "Windows 10/11";
  else if (/Windows NT 6\.3/.test(s)) os = "Windows 8.1";
  else if (/Windows NT 6\.1/.test(s)) os = "Windows 7";
  else if (/Windows/.test(s)) os = "Windows";
  else if (/Android ([\d.]+)/.exec(s)) os = `Android ${/Android ([\d.]+)/.exec(s)![1]}`;
  else if (/iPhone|iPad|iPod/.test(s)) {
    const v = /OS ([\d_]+)/.exec(s)?.[1]?.replace(/_/g, ".");
    os = `iOS ${v ?? ""}`.trim();
  } else if (/Mac OS X ([\d_.]+)/.exec(s)) os = `macOS ${/Mac OS X ([\d_.]+)/.exec(s)![1].replace(/_/g, ".")}`;
  else if (/Macintosh|Mac OS/.test(s)) os = "macOS";
  else if (/Linux/.test(s)) os = "Linux";

  // 设备类型
  let device: string | null = "desktop";
  if (/iPad|Tablet/.test(s)) device = "tablet";
  else if (/Mobile|iPhone|Android.*Mobile/.test(s)) device = "mobile";
  else if (/Android/.test(s)) device = "tablet";

  return { browser: clean(browser, 60), os: clean(os, 60), device };
}

/** 从 Headers 构建完整请求元数据（供 requireUser 及未登录路由使用） */
export function metaFromHeaders(h: Headers): RequestMeta {
  const userAgent = clean(h.get("user-agent"), 300);
  const parsed = parseUserAgent(userAgent);
  return {
    ip: extractIp(h),
    userAgent,
    browser: parsed.browser,
    os: parsed.os,
    device: parsed.device,
    clientId: clean(h.get("x-client-id"), 64),
    referer: clean(h.get("referer"), 300),
  };
}
