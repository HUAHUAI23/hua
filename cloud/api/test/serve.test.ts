import { afterEach, expect, it } from 'bun:test'
import { loadListen, serve, type Service } from '../src/serve.ts'

const stops: (() => Promise<void>)[] = []
afterEach(async () => { await Promise.all(stops.splice(0).map(stop => stop())) })

function start(changes: Partial<Service> = {}, drainMs = 5000) {
  const events: string[] = []
  const { server, stop } = serve({
    name: 'Test', listen: { hostname: '127.0.0.1', port: 0, drainMs }, ready: async () => {},
    close: async () => { events.push('closed') }, ...changes,
  })
  stops.push(stop)
  return { events, stop, url: `http://127.0.0.1:${server.port}` }
}

/** A response that stays open until `finish`. */
function slow() {
  const gate = Promise.withResolvers<void>()
  const encoder = new TextEncoder()
  const fetch = () => new Response(new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(encoder.encode('first '))
      await gate.promise
      controller.enqueue(encoder.encode('last'))
      controller.close()
    },
  }))
  return { fetch, finish: gate.resolve }
}

it('separates liveness from readiness and hides the reason', async () => {
  let ready: () => Promise<unknown> = async () => {}
  const { url } = start({ ready: () => ready() })
  expect((await fetch(url + '/ready')).status).toBe(200)
  ready = async () => { throw new Error('postgres://user:secret@host') }
  const down = await fetch(url + '/ready')
  expect([down.status, await down.text()]).toEqual([503, '{"status":"unavailable"}'])
  expect((await fetch(url + '/health')).status).toBe(200)
  expect((await fetch(url + '/other')).status).toBe(404)
})

it('refuses new connections and finishes running responses and detached work before closing', async () => {
  const { fetch: respond, finish } = slow()
  const detached = Promise.withResolvers<void>()
  const { url, stop, events } = start({ fetch: respond, settled: () => detached.promise })
  const response = await fetch(url)
  const stopped = stop()
  expect(await fetch(url + '/health', { keepalive: false }).catch(() => 'refused')).toBe('refused')
  finish()
  expect(await response.text()).toBe('first last')
  await Bun.sleep(20)
  expect(events).toEqual([])
  detached.resolve()
  await stopped
  expect(events).toEqual(['closed'])
})

it('closes after the drain limit when a response never ends', async () => {
  const { fetch: respond, finish } = slow()
  const { url, stop, events } = start({ fetch: respond }, 50)
  const body = (await fetch(url)).text().catch(() => 'cut off')
  await stop()
  expect(events).toEqual(['closed'])
  expect(await body).not.toBe('first last')
  finish()
})

it('names the invalid listen variable', () => {
  expect(loadListen('API', 3100, {})).toEqual({ hostname: '0.0.0.0', port: 3100, drainMs: 30_000 })
  expect(() => loadListen('API', 3100, { HUA_CLOUD_API_PORT: '70000' })).toThrow('HUA_CLOUD_API_PORT')
  expect(() => loadListen('WORKER', 3102, { HUA_CLOUD_WORKER_DRAIN_MS: 'soon' })).toThrow('HUA_CLOUD_WORKER_DRAIN_MS')
})
