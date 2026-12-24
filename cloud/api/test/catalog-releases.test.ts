import { verify } from 'node:crypto'
import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { createApiApp } from '../src/app.ts'
import { latestCatalog } from '../src/catalog/latest.ts'
import { CatalogReleases } from '../src/catalog/releases.ts'
import { platformSchemas, type CatalogManifest } from '../src/contracts/platform.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { createAdminApp } from '../src/ops/admin.ts'
import { clientHeaders } from './auth-contract.ts'
import { createAuthFixture } from './auth-fixture.ts'
import { MemoryStorage, sample, sampleKey } from './catalog-fixture.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

type Kind = CatalogManifest['kind']
type SigningKey = Awaited<ReturnType<typeof sampleKey>>

async function setup(db: CloudDatabase) {
  await upgrade(db)
  const storage = new MemoryStorage()
  const signer: { key: SigningKey | undefined } = { key: await sampleKey() }
  const releases = new CatalogReleases({
    storage,
    publicBaseUrl: 'https://cdn.example.test/releases/',
    signingKey: async () => {
      if (!signer.key) throw new Error('private-key-detail')
      return signer.key
    },
    now: () => new Date(sample.manifest.published_at),
  })
  const actor = { id: uuidv7(), role: 'publisher' } as const
  const admin = createAdminApp(db, async () => actor, { publishCatalog: releases.publish })
  function publish(key: string | undefined, kind: Kind = 'models', artifact_ref = 'first') {
    return admin.request('/v1/admin/catalog/releases', {
      method: 'POST',
      headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json', ...(key && { 'Idempotency-Key': key }) },
      body: JSON.stringify({ kind, artifact_ref }),
    }, { internal: true })
  }
  const latest = (since: string, kinds: Kind[] = ['models', 'pricing']) => latestCatalog(db, { kinds, since })
  const count = async (table: 'catalog.catalog_releases' | 'ops.domain_events' | 'ops.idempotency_keys') =>
    (await db.execute(sql`SELECT 1 FROM ${sql.raw(table)}`)).length
  storage.staged.set('models/first', Buffer.from(sample.artifact))
  storage.staged.set('pricing/first', Buffer.from('{"rules":[]}'))
  return { storage, signer, publish, latest, count }
}

it.skipIf(!hasPostgres)('publishes the manifest the desktop client verifies, byte for byte, and serves it without login', () => withDatabase(async db => {
  const { storage, publish } = await setup(db)
  const expected = JSON.stringify(sample.manifest)
  const response = await publish('a')
  expect(response.status).toBe(200)
  expect(await response.text()).toBe(expected)
  const path = new URL(sample.manifest.url).pathname.replace('/releases/', '')
  expect(Buffer.from(storage.released.get(path) ?? []).toString()).toBe(sample.artifact)

  const { auth, rateLimiter } = createAuthFixture()
  const app = createApiApp({
    auth, rateLimiter, publicBaseUrl: 'https://cloud.example.test', secureCookies: true, clientIp: () => '192.0.2.1',
    catalog: query => latestCatalog(db, query),
  })
  const get = (query: string, headers: Record<string, string> = clientHeaders) => app.request('/v1/catalog/latest?' + query, { headers })
  const latest = await get('kinds=models,pricing&since=0')
  expect(latest.headers.get('Cache-Control')).toBe('no-store')
  expect(await latest.text()).toBe(`{"items":[${expected}]}`)
  expect(await (await get('kinds=models,pricing&since=1')).json()).toEqual({ items: [] })
  expect(await (await get('kinds=pricing&since=0')).json()).toEqual({ items: [] })
  for (const query of ['kinds=models', 'since=0', 'kinds=other&since=0', 'kinds=models&since=-1', 'kinds=models&since=0&extra=1']) {
    expect((await get(query)).status).toBe(400)
  }
  expect((await get('kinds=models&since=0', {})).status).toBe(400)
  for (let i = 0; i < 51; i++) await get('kinds=models&since=1')
  const limited = await get('kinds=models&since=1')
  expect(limited.status).toBe(429)
  expect(limited.headers.get('Retry-After')).toBeTruthy()
}))

it.skipIf(!hasPostgres)('returns only the newest release of each kind and rolls back by publishing a higher version', () => withDatabase(async db => {
  const { storage, publish, latest, count } = await setup(db)
  storage.staged.set('models/second', Buffer.from('{"models":[]}'))
  const read = async (response: Response) => platformSchemas.CatalogManifest.parse(await response.json())
  const first = await read(await publish('a'))
  const pricing = await read(await publish('b', 'pricing'))
  const second = await read(await publish('c', 'models', 'second'))
  expect([first.version, pricing.version, second.version]).toEqual(['1', '2', '3'])
  expect(await latest('0')).toEqual([second, pricing])
  expect(await latest('2')).toEqual([second])
  const rollback = await read(await publish('d'))
  expect(rollback).toMatchObject({ version: '4', url: first.url, sha256: first.sha256 })
  expect(await latest('3')).toEqual([rollback])
  const events = await db.execute<{ payload: object }>(sql`SELECT payload FROM ops.domain_events ORDER BY version`)
  expect(events.map(row => row.payload)).toMatchObject([
    { type: 'catalog.published', kind: 'models', version: '1' }, { kind: 'pricing', version: '2' },
    { kind: 'models', version: '3' }, { kind: 'models', version: '4' },
  ])
  await upgrade(db)
  expect(await count('catalog.catalog_releases')).toBe(4)
}))

it.skipIf(!hasPostgres)('replays a key without storing again and rejects a missing or reused key', () => withDatabase(async db => {
  const { storage, publish, count } = await setup(db)
  expect((await publish(undefined)).status).toBe(400)
  expect(storage.uploads).toBe(0)
  const [first, concurrent] = await Promise.all([publish('a'), publish('a')])
  const body = await first.text()
  expect(await concurrent.text()).toBe(body)
  const { uploads } = storage
  storage.staged.clear()
  expect(await (await publish('a')).text()).toBe(body)
  const conflict = await publish('a', 'pricing')
  expect(conflict.status).toBe(409)
  expect(await conflict.json()).toMatchObject({ code: 'HUA_ADMIN_KEY_CONFLICT' })
  expect(storage.uploads).toBe(uploads)
  expect(await count('catalog.catalog_releases')).toBe(1)
  expect(await count('ops.domain_events')).toBe(1)
}))

it.skipIf(!hasPostgres)('keeps the previous release visible when validation, upload, signing or recording fails', () => withDatabase(async db => {
  const { storage, signer, publish, latest, count } = await setup(db)
  const current = platformSchemas.CatalogManifest.parse(await (await publish('current')).json())
  const invalid = {
    empty: Buffer.alloc(0),
    broken: Buffer.from('{"private-body":'),
    'invalid-utf8': Buffer.from([0x22, 0xff, 0x22]),
    'byte-order-mark': Buffer.from('\uFEFF{}'),
    oversized: Buffer.from('"' + 'a'.repeat(10 * 1024 * 1024) + '"'),
  }
  for (const [name, bytes] of Object.entries(invalid)) storage.staged.set('models/' + name, bytes)
  storage.staged.set('prompts/only-prompts', Buffer.from('{}'))
  const { uploads } = storage
  for (const name of [...Object.keys(invalid), 'missing', 'only-prompts', '../prompts/only-prompts', '..']) {
    const response = await publish('retry', 'models', name)
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      code: 'HUA_API_BAD_REQUEST', message: 'Request rejected', retryable: false, details: { field: 'artifact_ref' },
    })
  }
  expect(storage.uploads).toBe(uploads)

  storage.beforePublish = async () => { throw new Error('private-storage-detail') }
  const upload = await publish('retry', 'pricing')
  storage.beforePublish = async () => {}
  const { key } = signer
  signer.key = undefined
  const signing = await publish('retry', 'pricing')
  signer.key = key
  for (const response of [upload, signing]) {
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ code: 'HUA_CATALOG_UNAVAILABLE', message: 'Request rejected', retryable: true })
  }
  await db.execute(sql`ALTER TABLE ops.domain_events ADD CONSTRAINT injected CHECK (false) NOT VALID`)
  expect((await publish('retry', 'pricing')).status).toBe(500)
  await db.execute(sql`ALTER TABLE ops.domain_events DROP CONSTRAINT injected`)

  expect(await latest('0')).toEqual([current])
  for (const table of ['catalog.catalog_releases', 'ops.domain_events', 'ops.idempotency_keys'] as const) {
    expect(await count(table)).toBe(1)
  }
  const audit = await db.execute(sql`SELECT * FROM ops.admin_audit_events`)
  expect(JSON.stringify(audit)).not.toContain('private-')
  expect((await (await publish('retry', 'pricing')).json())).toMatchObject({ kind: 'pricing', version: '2' })
}))

it.skipIf(!hasPostgres)('numbers releases when they become visible, so a slow upload is not skipped by a client cursor', () => withDatabase(async db => {
  const { storage, publish, latest } = await setup(db)
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  storage.beforePublish = async key => {
    if (!key.startsWith('catalog/models/')) return
    started.resolve()
    await finish.promise
  }
  const slow = publish('slow')
  await started.promise
  expect(await (await publish('fast', 'pricing')).json()).toMatchObject({ version: '1' })
  expect((await latest('0')).map(row => row.kind)).toEqual(['pricing'])
  finish.resolve()
  expect(await (await slow).json()).toMatchObject({ version: '2' })
  expect((await latest('1')).map(row => row.kind)).toEqual(['models'])

  const batch = await Promise.all(Array.from({ length: 8 }, (_, i) => publish('batch-' + i, i % 2 ? 'models' : 'pricing')))
  const versions = await Promise.all(batch.map(async r => platformSchemas.CatalogManifest.parse(await r.json()).version))
  expect(versions.map(Number).sort((a, b) => a - b)).toEqual([3, 4, 5, 6, 7, 8, 9, 10])
}))

it.skipIf(!hasPostgres)('signs with the current key after rotation and leaves earlier manifests unchanged', () => withDatabase(async db => {
  const { signer, publish, latest } = await setup(db)
  await publish('a')
  const pair = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
  if (!('privateKey' in pair)) throw new Error('Expected a key pair')
  signer.key = { kid: 'next', privateKey: pair.privateKey }
  await publish('b', 'pricing')
  const [models, pricing] = await latest('0')
  expect(models).toEqual(platformSchemas.CatalogManifest.parse(sample.manifest))
  if (!pricing) throw new Error('Expected a pricing release')
  const { signature, ...unsigned } = pricing
  expect(unsigned.kid).toBe('next')
  const raw = Buffer.from(await crypto.subtle.exportKey('spki', pair.publicKey))
  expect(verify(null, Buffer.from(JSON.stringify(unsigned)), { key: raw, format: 'der', type: 'spki' }, Buffer.from(signature, 'base64url'))).toBe(true)
}))

it('reports an unreadable store as retryable and rejects an insecure public address', async () => {
  const { auth, rateLimiter } = createAuthFixture()
  const app = createApiApp({
    auth, rateLimiter, publicBaseUrl: 'https://cloud.example.test', secureCookies: true, clientIp: () => '192.0.2.1',
    catalog: query => latestCatalog({ execute: () => { throw new Error('private-database-detail') } }, query),
  })
  const response = await app.request('/v1/catalog/latest?kinds=models&since=0', { headers: clientHeaders })
  expect(response.status).toBe(503)
  expect(await response.json()).toEqual({ code: 'HUA_CATALOG_UNAVAILABLE', message: 'Request rejected', retryable: true })
  const create = (publicBaseUrl: string) => () => new CatalogReleases({ storage: new MemoryStorage(), publicBaseUrl, signingKey: sampleKey })
  for (const url of ['http://cdn.example.test', 'https://user:pass@cdn.example.test', 'https://cdn.example.test/?token=1']) {
    expect(create(url)).toThrow('HTTPS')
  }
  expect(create('http://localhost:9000/releases')).not.toThrow()
})
