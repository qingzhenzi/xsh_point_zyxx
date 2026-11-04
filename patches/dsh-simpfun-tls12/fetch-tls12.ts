/**
 * 固定 TLS 1.2 的 fetch 实现。
 *
 * 背景：部分网络路径会把发往 api.simpfun.cn 的 TLS 1.3 ClientHello 静默丢弃
 * —— TCP 能建连、证书正常、TLS 1.2 立刻握手成功，但 TLS 1.3 的 ClientHello
 * 发出去后收不到 ServerHello，最终超时。Node 内置 fetch（undici）默认协商
 * TLS 1.3，于是插件所有接口调用都会 NETWORK 失败。
 *
 * 这里用 node:https 手写一个最小可用的 fetch，把 min/maxVersion 都钉死在
 * TLSv1.2，再通过 SimpfunClient 的 `fetch` 选项注入，只影响 Simpfun 客户端，
 * 不改动进程全局的 TLS 行为。
 */
import type { IncomingHttpHeaders } from 'node:http'
import { request as httpsRequest } from 'node:https'

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const MAX_REDIRECTS = 5

function toHeaders(raw: IncomingHttpHeaders): Headers {
  const headers = new Headers()
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item)
    } else {
      headers.set(key, value)
    }
  }
  return headers
}

interface SendArgs {
  url: string
  method: string
  headers: Record<string, string>
  body: string | undefined
  signal: AbortSignal | undefined
}

function sendOnce({ url, method, headers, body, signal }: SendArgs): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const request = httpsRequest(
      new URL(url),
      {
        method,
        headers,
        // 关键：钉死 TLS 1.2，绕开被中间设备静默丢弃的 TLS 1.3 ClientHello。
        minVersion: 'TLSv1.2',
        maxVersion: 'TLSv1.2',
      },
      (response) => {
        const chunks: Buffer[] = []
        response.on('data', (chunk: Buffer) => chunks.push(chunk))
        response.on('end', () => {
          const status = response.statusCode ?? 502
          const noBody = method === 'HEAD' || status === 204 || status === 304
          resolve(
            new Response(noBody ? null : Buffer.concat(chunks), {
              status,
              statusText: response.statusMessage ?? '',
              headers: toHeaders(response.headers),
            }),
          )
        })
        response.on('error', reject)
      },
    )

    request.on('error', reject)

    if (signal !== undefined) {
      const abort = (): void => request.destroy(new Error('aborted'))
      if (signal.aborted) {
        abort()
      } else {
        signal.addEventListener('abort', abort, { once: true })
        request.on('close', () => signal.removeEventListener('abort', abort))
      }
    }

    if (body !== undefined) request.write(body)
    request.end()
  })
}

/** 创建一个只走 TLS 1.2 的 fetch，形状与原版一致，可直接注入 SimpfunClient。 */
export function createTls12Fetch(): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    let url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    let method = (init?.method ?? 'GET').toUpperCase()
    let body = typeof init?.body === 'string' ? init.body : undefined
    const headers = Object.fromEntries(new Headers(init?.headers).entries())

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await sendOnce({ url, method, headers, body, signal: init?.signal ?? undefined })
      const location = response.headers.get('location')

      if (!REDIRECT_STATUSES.has(response.status) || location === null || hop === MAX_REDIRECTS) {
        return response
      }

      url = new URL(location, url).href
      if (response.status === 303) {
        method = 'GET'
        body = undefined
      }
    }

    throw new Error('重定向次数过多')
  }) as typeof fetch
}
