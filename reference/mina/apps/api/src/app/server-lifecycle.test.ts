import { describe, expect, test } from 'bun:test'
import { Hono } from 'hono'
import { upgradeWebSocket } from 'hono/bun'
import { ServerLifecycle, type ServerLifecycleHooks } from './server-lifecycle'

const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

const hooks = (overrides: Partial<ServerLifecycleHooks> = {}): ServerLifecycleHooks => ({
  stopAccepting() {}, async drain() {}, abort() {}, async closeRooms() {}, async closeDatabase() {}, report() {}, ...overrides,
})

describe('single-process server shutdown', () => {
  test('stops admission immediately and waits for an admitted write before rooms and database', async () => {
    const started = deferred(), write = deferred(), order: string[] = []
    const lifecycle = new ServerLifecycle(hooks({
      stopAccepting: () => { order.push('stop') },
      drain: async () => { order.push('background') },
      closeRooms: async () => { order.push('rooms') },
      closeDatabase: async () => { order.push('database') },
    }), { graceMs: 1000, abortMs: 100, databaseTimeoutSeconds: 1 })
    const admitted = lifecycle.handle(new Request('http://local/api/write'), async () => {
      started.resolve(); await write.promise; order.push('write'); return new Response('saved')
    })
    await started.promise
    const shutdown = lifecycle.shutdown()
    expect(lifecycle.shutdown()).toBe(shutdown)
    expect((await lifecycle.handle(new Request('http://local/api/health/ready'), () => { throw new Error('must not query DB') })).status).toBe(503)
    expect((await lifecycle.handle(new Request('http://local/api/health/live'), () => { throw new Error('must not query DB') })).status).toBe(200)
    const rejected = await lifecycle.handle(new Request('http://local/api/write'), () => { throw new Error('must not execute') })
    expect(rejected.status).toBe(503)
    expect(rejected.headers.get('Retry-After')).toBe('5')
    expect(order).toEqual(['stop'])
    write.resolve()
    expect(await (await admitted).text()).toBe('saved')
    expect(await shutdown).toEqual({ graceful: true, drained: true, errors: [] })
    expect(order).toEqual(['stop', 'write', 'background', 'rooms', 'database'])
  })

  test('closes a real socket with 1012 and waits for its asynchronous message persistence', async () => {
    const received = deferred(), persist = deferred(), order: string[] = []
    const lifecycle = new ServerLifecycle(hooks({
      closeRooms: async () => { order.push('rooms') }, closeDatabase: async () => { order.push('database') },
    }), { graceMs: 1000, abortMs: 100, databaseTimeoutSeconds: 1 })
    const app = new Hono().get('/ws', upgradeWebSocket(() => ({
      onMessage: async () => { received.resolve(); await persist.promise; order.push('persist') },
      onClose: () => { order.push('disconnect') },
    })))
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', websocket: lifecycle.websocket,
      fetch: (request, server) => lifecycle.handle(request, () => app.fetch(request, server)) })
    lifecycle.attachServer(server)
    const client = new WebSocket(`ws://127.0.0.1:${server.port}/ws`)
    const closed = new Promise<number>(resolve => client.addEventListener('close', event => resolve(event.code), { once: true }))
    try {
      await new Promise<void>((resolve, reject) => {
        client.addEventListener('open', () => resolve(), { once: true })
        client.addEventListener('error', reject, { once: true })
      })
      client.send('durable update')
      await received.promise
      const shutdown = lifecycle.shutdown()
      expect(await closed).toBe(1012)
      expect(order.includes('database')).toBe(false)
      persist.resolve()
      const result = await shutdown
      expect(result).toEqual({ graceful: true, drained: true, errors: [] })
      expect(server.pendingRequests).toBe(0)
      expect(order.indexOf('persist')).toBeLessThan(order.indexOf('rooms'))
      expect(order.at(-1)).toBe('database')
    } finally { persist.resolve(); client.close(); await server.stop(true) }
  })

  test('an uncooperative operation cannot make shutdown claim success or wait forever', async () => {
    const stuck = deferred(), started = deferred(), order: string[] = []
    const lifecycle = new ServerLifecycle(hooks({
      abort: () => { order.push('abort') }, closeRooms: async () => { order.push('rooms') },
      closeDatabase: async () => { order.push('database') },
    }), { graceMs: 10, abortMs: 10, databaseTimeoutSeconds: 1 })
    const response = lifecycle.handle(new Request('http://local/work'), async () => {
      started.resolve(); await stuck.promise; return new Response('late')
    })
    await started.promise
    try {
      const result = await lifecycle.shutdown()
      expect(result).toEqual({ graceful: false, drained: false, errors: [] })
      expect(order).toEqual(['abort', 'database'])
    } finally { stuck.resolve(); await response }
  })
})
