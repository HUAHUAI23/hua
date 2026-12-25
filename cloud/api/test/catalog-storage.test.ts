import { afterEach, expect, it } from 'bun:test'
import { S3Client } from 'bun'
import { S3CatalogStorage } from '../src/catalog/storage.ts'

const servers: { stop(force: boolean): Promise<void> }[] = []
afterEach(async () => { await Promise.all(servers.splice(0).map(server => server.stop(true))) })

/** Minimal S3 endpoint with path-style buckets. */
function setup(timeoutMs = 5_000) {
  const objects = new Map<string, { bytes: Uint8Array<ArrayBuffer>; type: string | null }>()
  const state = { status: 0, hang: false, unsigned: 0 }
  const server = Bun.serve({
    port: 0, hostname: '127.0.0.1',
    async fetch(request) {
      if (!request.headers.get('Authorization')?.startsWith('AWS4-HMAC-SHA256 ')) state.unsigned++
      if (state.hang) await new Promise(() => {})
      if (state.status) return new Response('<Error><Code>AccessDenied</Code><Message>no</Message></Error>', { status: state.status })
      const { pathname } = new URL(request.url)
      if (request.method === 'PUT') {
        objects.set(pathname, { bytes: await request.bytes(), type: request.headers.get('Content-Type') })
        return new Response(null, { headers: { ETag: '"test"' } })
      }
      const object = objects.get(pathname)
      if (!object) return new Response('<Error><Code>NoSuchKey</Code><Message>missing</Message></Error>', { status: 404 })
      const range = request.headers.get('Range')?.match(/^bytes=(\d+)-(\d+)$/)
      return range
        ? new Response(object.bytes.slice(Number(range[1]), Number(range[2]) + 1), { status: 206 })
        : new Response(object.bytes)
    },
  })
  servers.push(server)
  const bucket = (name: string) => new S3Client({
    endpoint: server.url.origin, bucket: name, region: 'test', accessKeyId: 'test', secretAccessKey: 'test', retry: 0,
  })
  return { objects, state, storage: new S3CatalogStorage({ staging: bucket('staging'), release: bucket('release'), timeoutMs }) }
}

it('reads a bounded staged artifact and writes JSON to the release bucket only', async () => {
  const { objects, state, storage } = setup()
  objects.set('/staging/models/first', { bytes: Buffer.from('0123456789'), type: null })
  expect(Buffer.from(await storage.readStaged('models', 'first', 4) ?? []).toString()).toBe('0123')
  expect(await storage.readStaged('pricing', 'first', 4)).toBeUndefined()
  await storage.publish('catalog/models/abc.json', Buffer.from('{}'))
  const stored = objects.get('/release/catalog/models/abc.json')
  expect(Buffer.from(stored?.bytes ?? []).toString()).toBe('{}')
  expect(stored?.type).toStartWith('application/json')
  expect(objects.size).toBe(2)
  expect(state.unsigned).toBe(0)
})

it('rejects denied and stalled requests instead of reporting a missing or stored artifact', async () => {
  const { state, storage } = setup(100)
  state.status = 403
  await expect(storage.readStaged('models', 'first', 4)).rejects.toThrow()
  await expect(storage.publish('catalog/models/abc.json', Buffer.from('{}'))).rejects.toThrow()
  state.hang = true
  await expect(storage.publish('catalog/models/abc.json', Buffer.from('{}'))).rejects.toThrow('timed out')
})

it('keeps client installers binary in the release bucket', async () => {
  const { objects, storage } = setup()
  await storage.publish('client/abc', Buffer.from([0, 255]))
  expect(objects.get('/release/client/abc')?.type).toStartWith('application/octet-stream')
})
