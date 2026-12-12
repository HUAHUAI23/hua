import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'
import type { MiddlewareHandler } from 'hono'
import { routePath } from 'hono/route'

import { trafficMeter, type TrafficMeter } from './traffic-meter'

const brotli = promisify(brotliCompress)
const gzipAsync = promisify(gzip)

type Encoding = 'br' | 'gzip'

const JSON_CONTENT_TYPE = /^application\/(?:[\w.+-]+\+)?json\b/i
const NO_TRANSFORM = /(?:^|,)\s*no-transform\s*(?:,|$)/i

/** Highest-q encoding the client accepts; brotli wins ties because text compresses further. */
export const pickJsonEncoding = (header: string | undefined): Encoding | undefined => {
  if (!header) return undefined
  const weights = new Map<string, number>()
  for (const part of header.split(',')) {
    const [rawName, ...params] = part.trim().split(';')
    const name = rawName?.trim().toLowerCase()
    if (!name) continue
    const q = params.map(param => param.trim()).find(param => param.startsWith('q='))
    const weight = q ? Number(q.slice(2)) : 1
    weights.set(name, Number.isFinite(weight) ? weight : 0)
  }
  const weightOf = (encoding: Encoding) => weights.get(encoding) ?? weights.get('*') ?? 0
  const br = weightOf('br')
  const gz = weightOf('gzip')
  if (br <= 0 && gz <= 0) return undefined
  return br >= gz ? 'br' : 'gzip'
}

const appendVary = (headers: Headers, value: string) => {
  const current = headers.get('Vary')
  if (!current) { headers.set('Vary', value); return }
  if (current.split(',').some(part => part.trim().toLowerCase() === value.toLowerCase() || part.trim() === '*')) return
  headers.set('Vary', `${current}, ${value}`)
}

const encode = (body: Uint8Array, encoding: Encoding): Promise<Uint8Array> => encoding === 'br'
  ? brotli(body, { params: {
    // Quality 5 keeps multi-megabyte manuscripts in single-digit milliseconds off the main thread.
    [constants.BROTLI_PARAM_QUALITY]: 5,
    [constants.BROTLI_PARAM_SIZE_HINT]: body.byteLength,
    [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
  } })
  : gzipAsync(body, { level: 6 })

/**
 * Compresses ordinary JSON responses and records every response's size.
 *
 * Only `application/json` bodies are buffered and encoded: WebSocket upgrades,
 * SSE and file streams pass through untouched so their first bytes are never
 * held back. The size threshold uses the serialized body, not Content-Length,
 * which `c.json` does not set.
 */
export const jsonCompression = (options: { thresholdBytes?: number; meter?: TrafficMeter } = {}): MiddlewareHandler => {
  const threshold = options.thresholdBytes ?? 1024
  const meter = options.meter ?? trafficMeter
  return async (c, next) => {
    await next()
    const res = c.res
    const key = `${c.req.method} ${safeRoutePath(c)}`
    const type = res.headers.get('Content-Type') ?? ''
    const isJson = JSON_CONTENT_TYPE.test(type)
    if (!isJson || c.req.method === 'HEAD' || !res.body || res.status === 101 || res.status === 204 || res.status === 304
      || res.headers.has('Content-Encoding') || NO_TRANSFORM.test(res.headers.get('Cache-Control') ?? '')) {
      const length = Number(res.headers.get('Content-Length') ?? 0)
      meter.record('http', key, Number.isFinite(length) ? length : 0)
      return
    }
    // The representation depends on Accept-Encoding even when this response stays plain.
    appendVary(res.headers, 'Accept-Encoding')
    const encoding = pickJsonEncoding(c.req.header('Accept-Encoding'))
    const raw = new Uint8Array(await res.arrayBuffer())
    if (!encoding || raw.byteLength < threshold) {
      meter.record('http', key, raw.byteLength)
      c.res = undefined
      c.res = new Response(raw, res)
      return
    }
    const encoded = await encode(raw, encoding)
    meter.record('http', key, raw.byteLength, encoded.byteLength)
    const headers = new Headers(res.headers)
    headers.delete('Content-Length')
    headers.set('Content-Encoding', encoding)
    // Hono merges the previous response's headers into a replacement; clear it first.
    c.res = undefined
    c.res = new Response(encoded, { headers, status: res.status, statusText: res.statusText })
  }
}

const safeRoutePath = (c: Parameters<MiddlewareHandler>[0]): string => {
  try { return routePath(c) || c.req.path } catch { return c.req.path }
}
