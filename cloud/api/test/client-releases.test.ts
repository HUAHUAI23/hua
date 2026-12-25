import { createHash, createPublicKey, verify } from 'node:crypto'
import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { createApiApp } from '../src/app.ts'
import { latestClient } from '../src/catalog/latest.ts'
import { CatalogReleases } from '../src/catalog/releases.ts'
import { platformSchemas } from '../src/contracts/platform.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { createAdminApp } from '../src/ops/admin.ts'
import { clientHeaders } from './auth-contract.ts'
import { createAuthFixture } from './auth-fixture.ts'
import { MemoryStorage, sample, sampleKey } from './catalog-fixture.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

const target = { platform: 'linux', arch: 'x64', channel: 'stable' }
const policy = { ...target, version: '1.9', minimum_version: '1.0', mandatory: true, notes: '升级', artifact_ref: 'build' }
const bytes = Buffer.from([0, 255, 1])

async function setup(db: CloudDatabase) {
  await upgrade(db)
  const storage = new MemoryStorage()
  storage.staged.set('client/build', bytes)
  const state = { available: true }
  const releases = new CatalogReleases({
    db,
    storage, publicBaseUrl: 'https://cdn.example.test', maxClientBytes: bytes.length,
    signingKey: async () => {
      if (!state.available) throw new Error('private detail')
      return sampleKey()
    },
  })
  const actor = { id: uuidv7(), role: 'publisher' } as const
  const admin = createAdminApp(db, async () => actor, { publishClient: releases.publishClient })
  const publish = (key: string, changes: Partial<typeof policy> = {}) => admin.request('/v1/admin/client/releases', {
    method: 'POST', headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify({ ...policy, ...changes }),
  }, { internal: true })
  const { auth, rateLimiter } = createAuthFixture()
  const app = createApiApp({
    auth, rateLimiter, publicBaseUrl: 'https://cloud.example.test', secureCookies: true, clientIp: () => '192.0.2.1',
    clientRelease: query => latestClient(db, query),
  })
  const get = (query: Record<string, string> = target) =>
    app.request('/v1/client/latest?' + new URLSearchParams(query), { headers: clientHeaders })
  return { state, storage, get, publish }
}

it.skipIf(!hasPostgres)('isolates each target and signs the public policy and installer digest', () => withDatabase(async db => {
  const { publish, get, storage } = await setup(db)
  expect((await get({ platform: 'linux' })).status).toBe(400)
  expect((await get({ ...target, channel: '' })).status).toBe(400)
  const response = await publish('initial')
  expect(response.status).toBe(200)
  const release = platformSchemas.ClientRelease.parse(await response.json())
  const { signature, ...unsigned } = release
  const key = createPublicKey({ key: sample.public_key, format: 'jwk' })
  const valid = (data: object) => verify(null, Buffer.from(JSON.stringify(data)), key, Buffer.from(signature, 'base64url'))
  expect(valid(unsigned)).toBe(true)
  expect(valid({ ...unsigned, mandatory: false })).toBe(false)
  const digest = createHash('sha256').update(bytes).digest('hex')
  expect(release).toMatchObject({ url: 'https://cdn.example.test/client/' + digest, length: '3', sha256: digest })
  expect(storage.released.get('client/' + digest)).toEqual(bytes)
  for (const other of [{ platform: 'mac' }, { arch: 'arm64' }, { channel: 'beta' }]) {
    const query = { ...target, ...other }
    const missing = await get(query)
    expect(missing.status).toBe(404)
    expect(await missing.json()).toMatchObject({ code: 'HUA_CLIENT_NOT_FOUND', retryable: false })
    const posted = await publish('other-' + Object.keys(other)[0], { ...other, mandatory: false })
    expect(posted.status).toBe(200)
    expect(await (await get(query)).json()).toEqual(await posted.json())
  }
  const latest = await get()
  expect(latest.headers.get('Cache-Control')).toBe('no-store')
  expect(await latest.json()).toEqual(release)
}))

it.skipIf(!hasPostgres)('publishes a version once and replays the original even after a later release', () => withDatabase(async db => {
  const { publish, get, storage } = await setup(db)
  const responses = await Promise.all([publish('a'), publish('b')])
  expect(responses.map(r => r.status).sort()).toEqual([200, 409])
  const winner = responses[0]?.ok ? 'a' : 'b'
  const original = await (await get()).json()
  const next = await publish('next', { version: '1.10', minimum_version: '1.9', notes: 'next' })
  expect(next.status).toBe(200)
  storage.staged.clear()
  expect(await (await publish(winner)).json()).toEqual(original)
  expect((await publish(winner, { mandatory: false })).status).toBe(409)
  expect(await (await get()).json()).toEqual(await next.json())
}))

it.skipIf(!hasPostgres)('keeps failed releases invisible and permits retry with the same key', () => withDatabase(async db => {
  const { publish, get, storage, state } = await setup(db)
  storage.staged.set('client/empty', Buffer.alloc(0))
  storage.staged.set('client/large', Buffer.alloc(4))
  for (const artifact_ref of ['../build', 'missing', 'empty', 'large']) {
    expect((await publish('retry', { artifact_ref })).status).toBe(400)
  }
  state.available = false
  const failure = await publish('retry')
  expect(failure.status).toBe(503)
  expect(await failure.json()).toEqual({ code: 'HUA_CATALOG_UNAVAILABLE', message: 'Request rejected', retryable: true })
  expect((await get()).status).toBe(404)
  state.available = true
  expect((await publish('retry')).status).toBe(200)
}))
