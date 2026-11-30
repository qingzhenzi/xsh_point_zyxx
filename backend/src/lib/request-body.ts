/**
 * 有上限的 JSON 读取。
 *
 * 背景：Route Handler 的 `req.json()` 没有大小限制，校验发生在解析之后——
 * 攻击者发一个 450MB 的 body，即使业务校验必然失败，内存也已经被吃完。
 * 这里先看 Content-Length，再在流式读取过程中累计字节数，超过上限立即中止。
 *
 * 网关层（APISIX/nginx）仍应配置 client_max_body_size 作为第一道防线；
 * 本函数负责兜住 chunked 编码等没有 Content-Length 的请求。
 */
export class BodyTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`请求体超过 ${Math.round(maxBytes / 1024)}KB 上限`);
    this.name = "BodyTooLargeError";
  }
}

export async function readJsonLimited(req: Request, maxBytes: number): Promise<unknown> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new BodyTooLargeError(maxBytes);
  }
  if (!req.body) return null;

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new BodyTooLargeError(maxBytes);
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }

  const buf = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    buf.set(chunk, offset);
    offset += chunk.byteLength;
  }

  try {
    return JSON.parse(new TextDecoder().decode(buf));
  } catch {
    return null;
  }
}
