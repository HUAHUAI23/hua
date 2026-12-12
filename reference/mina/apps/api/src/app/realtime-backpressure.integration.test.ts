import { expect, test } from 'bun:test'
import { connect } from 'node:net'
import { randomBytes } from 'node:crypto'
import { Hono } from 'hono'
import { upgradeWebSocket } from 'hono/bun'
import type { WSContext } from 'hono/ws'
import { ServerLifecycle } from './server-lifecycle'

const lifecycle = () => new ServerLifecycle({ stopAccepting() {}, async drain() {}, abort() {},
  async closeRooms() {}, async closeDatabase() {}, report(error) { throw error },
}, { graceMs: 1000, abortMs: 100, databaseTimeoutSeconds: 1 })
const waitFor = async (predicate: () => boolean) => {
  for (let i = 0; i < 500; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)) }
  throw new Error('Timed out waiting for realtime state.')
}

test('paused TCP reader is disconnected within native buffer budget while another WS stays usable', async () => {
  const runtime = lifecycle()
  let slow: WSContext | undefined
  let slowClosed = false
  const app = new Hono().get('/ws', upgradeWebSocket(c => ({
    onOpen: (_event, ws) => { if (c.req.query('slow')) slow = ws },
    onMessage: (event, ws) => ws.send(String(event.data)),
    onClose: () => { if (c.req.query('slow')) slowClosed = true },
  })))
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, websocket: runtime.websocket,
    fetch: (request, server) => runtime.handle(request, () => app.fetch(request, server)) })
  runtime.attachServer(server)
  const raw = connect({ host: '127.0.0.1', port: server.port! })
  const healthy = new WebSocket(`ws://127.0.0.1:${server.port}/ws`)
  try {
    await new Promise<void>((resolve, reject) => {
      let response = ''
      raw.on('error', reject)
      raw.on('data', chunk => {
        response += chunk.toString()
        if (response.includes('\r\n\r\n')) {
          if (!response.startsWith('HTTP/1.1 101')) { reject(new Error('Handshake rejected.')); return }
          raw.pause(); resolve()
        }
      })
      raw.once('connect', () => raw.write(`GET /ws?slow=1 HTTP/1.1\r\nHost: 127.0.0.1:${server.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n\r\n`))
    })
    await waitFor(() => healthy.readyState === WebSocket.OPEN && slow !== undefined)
    const chunk = 'synthetic'.repeat(4096)
    for (let i = 0; i < 4096 && slow!.readyState === 1; i++) slow!.send(chunk)
    const pressure = runtime.realtime.snapshot()
    expect(pressure.rejected).toBe(1)
    expect(pressure.peakBufferedBytes).toBeGreaterThan(0)
    expect(pressure.peakBufferedBytes).toBeLessThanOrEqual(runtime.realtime.limits.socketBytes)
    const pong = new Promise<string>(resolve => healthy.addEventListener('message', event => resolve(String(event.data)), { once: true }))
    healthy.send('still healthy')
    expect(await pong).toBe('still healthy')
    await waitFor(() => slowClosed)
    expect(runtime.realtime.snapshot()).toMatchObject({ connections: 1, bufferedBytes: 0 })
    console.info('REALTIME_NATIVE_EVIDENCE', JSON.stringify({
      socketBudgetBytes: runtime.realtime.limits.socketBytes, peakNativeBufferedBytes: pressure.peakBufferedBytes,
      rejected: pressure.rejected, healthyEcho: true, bufferedBytesAfterClose: runtime.realtime.snapshot().bufferedBytes,
    }))
  } finally {
    raw.destroy(); healthy.close()
    await runtime.shutdown(); await server.stop(true)
  }
}, 15_000)

test('a burst of real WS messages cannot create unbounded asynchronous writes', async () => {
  const runtime = lifecycle()
  const release = Promise.withResolvers<void>()
  let started = 0, persisted = 0
  const app = new Hono().get('/ws', upgradeWebSocket(() => ({
    onMessage: async () => { started++; await release.promise; persisted++ },
  })))
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, websocket: runtime.websocket,
    fetch: (request, server) => runtime.handle(request, () => app.fetch(request, server)) })
  runtime.attachServer(server)
  const client = new WebSocket(`ws://127.0.0.1:${server.port}/ws`)
  const closed = new Promise<number>(resolve => client.addEventListener('close', event => resolve(event.code), { once: true }))
  try {
    await waitFor(() => client.readyState === WebSocket.OPEN)
    for (let i = 0; i < 100; i++) client.send('synthetic update')
    expect(await closed).toBe(1013)
    expect(started).toBe(16)
    expect(runtime.realtime.snapshot()).toMatchObject({ incomingMessages: 16, incomingBytes: 16 * 16 })
    release.resolve()
    await waitFor(() => persisted === 16 && runtime.realtime.snapshot().incomingMessages === 0)
  } finally { release.resolve(); client.close(); await runtime.shutdown(); await server.stop(true) }
}, 15_000)
