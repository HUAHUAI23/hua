import { describe, expect, test } from 'bun:test'

import { realtimeChannelKey } from './realtime-socket-budget'
import { instrumentOutboundFetch, outboundBodyBytes, TrafficMeter } from './traffic-meter'

describe('TrafficMeter', () => {
  test('aggregates per channel and key, largest senders first, and resets on drain', () => {
    const meter = new TrafficMeter()
    meter.record('http', 'GET /api/scripts/:id/overview', 5_000, 900)
    meter.record('http', 'GET /api/scripts/:id/overview', 5_000, 900)
    meter.record('realtime', '/api/scripts/:id/events', 3_000)
    const summary = meter.drain()
    expect(summary.top.map(row => row.key)).toEqual(['realtime /api/scripts/:id/events', 'http GET /api/scripts/:id/overview'])
    expect(summary.top[1]).toEqual({ key: 'http GET /api/scripts/:id/overview', count: 2, rawBytes: 10_000, sentBytes: 1_800 })
    expect(summary.totalSentBytes).toBe(4_800)
    expect(meter.drain().top).toEqual([])
  })

  test('folds unexpected key cardinality into one bucket', () => {
    const meter = new TrafficMeter()
    for (let index = 0; index < 600; index++) meter.record('outbound', `host-${index}`, 1)
    const rows = meter.drain().top
    expect(rows.find(row => row.key === 'outbound (other)')?.count).toBe(600 - 512)
  })
})

describe('outbound sizes', () => {
  test('known body shapes are measured in bytes', () => {
    expect(outboundBodyBytes('剧本')).toBe(6)
    expect(outboundBodyBytes(new Uint8Array(10))).toBe(10)
    expect(outboundBodyBytes(new Blob(['abc']))).toBe(3)
    const form = new FormData(); form.set('image', new Blob(['12345'])); form.set('model', 'x')
    expect(outboundBodyBytes(form)).toBe('image'.length + 5 + 'model'.length + 1)
    expect(outboundBodyBytes(new ReadableStream())).toBeUndefined()
  })

  test('instrumented fetch records the destination host and still sends the request', async () => {
    const meter = new TrafficMeter()
    const original = globalThis.fetch
    globalThis.fetch = (async () => new Response('ok')) as unknown as typeof fetch
    const restore = instrumentOutboundFetch(meter)
    try {
      const response = await fetch('https://relay.example.com/v1/chat', { method: 'POST', body: 'x'.repeat(42) })
      expect(await response.text()).toBe('ok')
    } finally {
      restore()
      globalThis.fetch = original
    }
    expect(meter.drain().top).toEqual([{ key: 'outbound relay.example.com', count: 1, rawBytes: 42, sentBytes: 42 }])
  })
})

test('realtime channels are keyed by route shape, not by ids', () => {
  expect(realtimeChannelKey('/api/scripts/script_9f3a2c71/events')).toBe('/api/scripts/:id/events')
  expect(realtimeChannelKey('/api/workflows/wf_1234567/collab')).toBe('/api/workflows/:id/collab')
})
