import { describe, expect, test } from 'bun:test'
import { gunzipSync, brotliDecompressSync } from 'node:zlib'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'

import { jsonCompression, pickJsonEncoding } from './json-compression'
import { TrafficMeter } from './traffic-meter'

const manuscript = { items: Array.from({ length: 200 }, (_, index) => ({ id: `doc_${index}`, content: '第一场 内景 夜。她推开门，雨声灌进来。'.repeat(20) })) }

const createTestApp = (meter = new TrafficMeter()) => {
  const app = new Hono()
  app.use('/api/*', jsonCompression({ meter }))
  app.get('/api/scripts/:id/overview', c => c.json(manuscript))
  app.get('/api/tiny', c => c.json({ ok: true }))
  app.get('/api/fail', c => c.json({ error: { code: 'NOT_FOUND', message: 'x'.repeat(4000) } }, 404))
  app.get('/api/events', c => streamSSE(c, async stream => { await stream.writeSSE({ data: 'x'.repeat(4000) }) }))
  app.get('/api/no-transform', c => { c.header('Cache-Control', 'no-transform'); return c.json(manuscript) })
  return { app, meter }
}

describe('pickJsonEncoding', () => {
  test('prefers brotli, honours q-values and refusals', () => {
    expect(pickJsonEncoding('gzip, deflate, br')).toBe('br')
    expect(pickJsonEncoding('gzip')).toBe('gzip')
    expect(pickJsonEncoding('br;q=0.5, gzip')).toBe('gzip')
    expect(pickJsonEncoding('br;q=0, gzip;q=0')).toBeUndefined()
    expect(pickJsonEncoding('identity')).toBeUndefined()
    expect(pickJsonEncoding('*')).toBe('br')
    expect(pickJsonEncoding(undefined)).toBeUndefined()
  })
})

describe('jsonCompression', () => {
  test('brotli-encodes large JSON and the decoded body is identical', async () => {
    const { app } = createTestApp()
    const response = await app.request('/api/scripts/script_1/overview', { headers: { 'Accept-Encoding': 'gzip, br' } })
    expect(response.headers.get('Content-Encoding')).toBe('br')
    expect(response.headers.get('Vary')).toContain('Accept-Encoding')
    expect(response.headers.get('Content-Length')).toBeNull()
    const body = new Uint8Array(await response.arrayBuffer())
    const plain = JSON.stringify(manuscript)
    expect(body.byteLength).toBeLessThan(Buffer.byteLength(plain) / 5)
    expect(JSON.parse(brotliDecompressSync(body).toString())).toEqual(manuscript)
  })

  test('falls back to gzip', async () => {
    const { app } = createTestApp()
    const response = await app.request('/api/scripts/script_1/overview', { headers: { 'Accept-Encoding': 'gzip' } })
    expect(response.headers.get('Content-Encoding')).toBe('gzip')
    expect(JSON.parse(gunzipSync(new Uint8Array(await response.arrayBuffer())).toString())).toEqual(manuscript)
  })

  test('leaves clients without compression support and tiny bodies plain', async () => {
    const { app } = createTestApp()
    const plain = await app.request('/api/scripts/script_1/overview')
    expect(plain.headers.get('Content-Encoding')).toBeNull()
    expect(plain.headers.get('Vary')).toContain('Accept-Encoding')
    expect(await plain.json()).toEqual(manuscript)
    const tiny = await app.request('/api/tiny', { headers: { 'Accept-Encoding': 'br' } })
    expect(tiny.headers.get('Content-Encoding')).toBeNull()
    expect(await tiny.json()).toEqual({ ok: true })
  })

  test('compresses error payloads with their status intact', async () => {
    const { app } = createTestApp()
    const response = await app.request('/api/fail', { headers: { 'Accept-Encoding': 'gzip' } })
    expect(response.status).toBe(404)
    expect(response.headers.get('Content-Encoding')).toBe('gzip')
    expect(JSON.parse(gunzipSync(new Uint8Array(await response.arrayBuffer())).toString()).error.code).toBe('NOT_FOUND')
  })

  test('never buffers or encodes event streams, and respects no-transform', async () => {
    const { app } = createTestApp()
    const sse = await app.request('/api/events', { headers: { 'Accept-Encoding': 'br' } })
    expect(sse.headers.get('Content-Type')).toContain('text/event-stream')
    expect(sse.headers.get('Content-Encoding')).toBeNull()
    expect(await sse.text()).toContain('data: x')
    const kept = await app.request('/api/no-transform', { headers: { 'Accept-Encoding': 'br' } })
    expect(kept.headers.get('Content-Encoding')).toBeNull()
  })

  test('records raw and sent bytes per route pattern', async () => {
    const { app, meter } = createTestApp()
    await app.request('/api/scripts/script_1/overview', { headers: { 'Accept-Encoding': 'br' } })
    await app.request('/api/scripts/script_2/overview', { headers: { 'Accept-Encoding': 'br' } })
    const row = meter.drain().top.find(entry => entry.key === 'http GET /api/scripts/:id/overview')
    expect(row?.count).toBe(2)
    expect(row!.rawBytes).toBe(2 * Buffer.byteLength(JSON.stringify(manuscript)))
    expect(row!.sentBytes).toBeLessThan(row!.rawBytes / 5)
  })
})
