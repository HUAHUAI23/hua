import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import * as connections from '@hua/connections'
import { HuaDatabase, openTestDatabase, type HuaDb } from '@hua/db'
import { uuidv7 } from '@hua/ids'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as entitlement from '../src/index.ts'
import type { CatalogKind } from '../src/catalog.ts'
import { createFakeAccount } from './account-fixture.ts'

const API_BASE_URL = 'https://api.example.test'
const CDN_ORIGIN = 'https://cdn.example.test'
const DEVICE_ID = uuidv7()
const CLIENT_VERSION = '0.2.3-alpha.4'
const PUBLISHED_AT = '2026-12-20T00:00:00.000Z'

async function makeKeyPair(kid = 'catalog-k1') {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'spki',
    publicKey.export({ type: 'spki', format: 'der' }),
    'Ed25519',
    false,
    ['verify'],
  )
  return {
    kid,
    privateKey,
    publicKey: cryptoKey,
    keys: new Map<string, CryptoKey>([[kid, cryptoKey]]),
  }
}

/** Matches the manifest signing format in cloud/api/test/fake-platform.ts. */
function signManifest(
  kind: CatalogKind,
  version: string,
  content: string,
  signer: { kid: string; privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'] },
  overrides: Record<string, unknown> = {},
): { manifest: Record<string, unknown>; bytes: Uint8Array<ArrayBuffer> } {
  const bytes = new TextEncoder().encode(content)
  const unsigned: Record<string, unknown> = {
    kind,
    version,
    url: `${CDN_ORIGIN}/catalog/${kind}-${version}.json`,
    length: String(bytes.byteLength),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    published_at: PUBLISHED_AT,
    kid: signer.kid,
    ...overrides,
  }
  const signature = sign(null, Buffer.from(JSON.stringify(unsigned), 'utf8'), signer.privateKey).toString('base64url')
  return { manifest: { ...unsigned, signature }, bytes }
}

async function setup(options: {
  kinds?: readonly CatalogKind[]
  maxArtifactBytes?: number
  pollIntervalMs?: number
  now?: () => number
  validateArtifact?: (kind: CatalogKind, data: unknown) => boolean
  fetchHandler?: (url: string, init?: RequestInit) => Promise<Response>
} = {}) {
  const primary = await makeKeyPair('k1')
  const rotated = await makeKeyPair('k2')
  const keys = new Map<string, CryptoKey>([
    [primary.kid, primary.publicKey],
    [rotated.kid, rotated.publicKey],
  ])
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  await ctx.plugin(entitlement)
  let now = 1_800_000_000_000
  const calls: Array<{ url: string; headers: Headers; redirect?: RequestRedirect }> = []
  const fetchImpl: typeof fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    calls.push({
      url,
      headers: new Headers(init?.headers),
      ...(init?.redirect !== undefined ? { redirect: init.redirect } : {}),
    })
    if (options.fetchHandler) return options.fetchHandler(url, init)
    return Response.json({ items: [] })
  })

  function createCache(db: HuaDb = database, kinds: readonly CatalogKind[] = options.kinds ?? ['models', 'pricing']) {
    return new entitlement.CatalogCache({
      db,
      apiBaseUrl: API_BASE_URL,
      allowedArtifactOrigins: [CDN_ORIGIN],
      kinds,
      deviceId: DEVICE_ID,
      clientVersion: CLIENT_VERSION,
      clientPlatform: 'linux',
      keysFor: env => env === API_BASE_URL ? keys : new Map(),
      fetchImpl,
      now: options.now ?? (() => now),
      ...(options.maxArtifactBytes !== undefined ? { maxArtifactBytes: options.maxArtifactBytes } : {}),
      ...(options.pollIntervalMs !== undefined ? { pollIntervalMs: options.pollIntervalMs } : {}),
      ...(options.validateArtifact !== undefined ? { validateArtifact: options.validateArtifact } : {}),
    })
  }

  const rows = () => database.read(tx => tx.all('SELECT * FROM cloud_cache'))
  const cache = createCache()
  return {
    ctx,
    database,
    path,
    primary,
    rotated,
    keys,
    calls,
    fetchImpl,
    cache,
    createCache,
    rows,
    setTime: (ms: number) => { now = ms },
  }
}

it('verifies manifests using the Cloud API Ed25519 signing format and rejects tampered fields or untrusted origins', async () => {
  const primary = await makeKeyPair('k1')
  const other = await makeKeyPair('k2')
  const origins = new Set([CDN_ORIGIN])
  const signed = signManifest('models', '1', '{"models":["m1"]}', primary)
  const verified = await entitlement.verifyCatalogManifest(signed.manifest, primary.keys, origins)
  expect(verified).toMatchObject({ kind: 'models', version: '1', kid: 'k1' })

  // Extra signed optional field still passes verification.
  const withExtra = signManifest('models', '2', '{"models":[]}', primary, { format_version: 2 })
  expect(await entitlement.verifyCatalogManifest(withExtra.manifest, primary.keys, origins)).not.toBeNull()

  // Tampered field, unknown kid, wrong signer, untrusted origin, http non-loopback, unsigned extra field all fail.
  expect(await entitlement.verifyCatalogManifest({ ...signed.manifest, version: '99' }, primary.keys, origins)).toBeNull()
  expect(await entitlement.verifyCatalogManifest({ ...signed.manifest, extra: true }, primary.keys, origins)).toBeNull()
  expect(await entitlement.verifyCatalogManifest(signed.manifest, other.keys, origins)).toBeNull()
  expect(await entitlement.verifyCatalogManifest(signed.manifest, primary.keys, new Set(['https://other.example.test']))).toBeNull()
  const insecure = signManifest('models', '3', '{}', primary, { url: 'http://cdn.example.test/m.json' })
  expect(await entitlement.verifyCatalogManifest(insecure.manifest, primary.keys, new Set(['http://cdn.example.test']))).toBeNull()
  const badKey = signManifest('models', '4', '{}', primary, { sha256: 'not-a-hash' })
  expect(await entitlement.verifyCatalogManifest(badKey.manifest, primary.keys, origins)).toBeNull()
})

it('verifies the release sample that Cloud API publishes byte for byte', async () => {
  const text = await readFile(new URL('../../../../../cloud/openapi/samples/catalog-release.json', import.meta.url), 'utf8')
  const sample = JSON.parse(text) as { public_key: JsonWebKey; artifact: string; manifest: Record<string, unknown> }
  const key = await globalThis.crypto.subtle.importKey('jwk', sample.public_key, 'Ed25519', false, ['verify'])
  const keys = new Map([[String(sample.manifest.kid), key]])
  const manifest = await entitlement.verifyCatalogManifest(sample.manifest, keys, new Set([CDN_ORIGIN]))
  if (!manifest) throw new Error('Expected a trusted manifest')
  expect(entitlement.verifyCatalogArtifactText(sample.artifact, manifest, 1024)?.data).toEqual({
    models: [{ id: 'sample', name: '示例模型' }],
  })
  expect(entitlement.verifyCatalogArtifactText(sample.artifact + ' ', manifest, 1024)).toBeNull()
})

it('notifies watchers at the freshness deadline even when the next sync is unavailable', async () => {
  const env = await setup({ pollIntervalMs: 1000 })
  const controller = new AbortController()
  vi.useFakeTimers()
  try {
    await env.cache.sync(controller.signal)
    const stream = env.cache.watch(controller.signal)[Symbol.asyncIterator]()
    expect((await stream.next()).value).toMatchObject({ current: true })
    const expired = stream.next()
    env.setTime(1_800_000_002_000)
    await vi.advanceTimersByTimeAsync(2000)
    expect((await expired).value).toMatchObject({ current: false })
    controller.abort()
    await stream.return?.()
  } finally {
    env.cache.stop()
    vi.useRealTimers()
  }
})

it('keeps the catalog current through a failed six-hour poll and retries when the network returns', async () => {
  let online = true
  const env = await setup({
    now: () => Date.now(),
    fetchHandler: async () => {
      if (!online) throw new Error('offline')
      return Response.json({ items: [] })
    },
  })
  vi.useFakeTimers()
  try {
    env.cache.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(env.cache.getState().current).toBe(true)
    online = false
    await vi.advanceTimersByTimeAsync(6 * 60 * 60 * 1000)
    expect(env.calls).toHaveLength(2)
    expect(env.cache.getState()).toMatchObject({ current: true, error: 'HUA_CATALOG_UNAVAILABLE' })
    online = true
    await vi.advanceTimersByTimeAsync(60_000)
    expect(env.calls).toHaveLength(3)
    expect(env.cache.getState()).toMatchObject({ current: true, error: null })
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(env.calls).toHaveLength(3)
    expect(env.cache.getState().current).toBe(true)
  } finally {
    env.cache.stop()
    vi.useRealTimers()
  }
})

it('checks an expired catalog within a minute after sleep even if timers were suspended', async () => {
  const env = await setup({ now: () => Date.now() })
  vi.useFakeTimers()
  try {
    env.cache.start()
    await vi.advanceTimersByTimeAsync(0)
    vi.setSystemTime(Date.now() + 8 * 60 * 60 * 1000)
    expect(env.cache.getState().current).toBe(false)
    expect(env.calls).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(env.calls).toHaveLength(2)
    expect(env.cache.getState().current).toBe(true)
  } finally {
    env.cache.stop()
    vi.useRealTimers()
  }
})

it('expires during an outage, retries at the deadline and stops retrying on disposal', async () => {
  let online = true
  const env = await setup({
    now: () => Date.now(),
    pollIntervalMs: 90_000,
    fetchHandler: async () => new Response('{"items":[]}', { status: online ? 200 : 503 }),
  })
  vi.useFakeTimers()
  try {
    env.cache.start()
    await vi.advanceTimersByTimeAsync(0)
    online = false
    await vi.advanceTimersByTimeAsync(179_999)
    expect(env.cache.getState().current).toBe(true)
    expect(env.calls).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(env.cache.getState().current).toBe(false)
    expect(env.calls).toHaveLength(4)
    online = true
    await vi.advanceTimersByTimeAsync(60_000)
    expect(env.cache.getState().current).toBe(true)
    env.cache.stop()
    await vi.advanceTimersByTimeAsync(180_000)
    expect(env.calls).toHaveLength(5)
  } finally {
    env.cache.stop()
    vi.useRealTimers()
  }
})

it('checks the public catalog on sign-in and reconnect without waiting for a retry timer', async () => {
  let online = false
  const env = await setup({
    fetchHandler: async () => new Response('{"items":[]}', { status: online ? 200 : 503 }),
  })
  const fake = createFakeAccount(async () => new Response(null, { status: 403 }))
  const service = new entitlement.CloudEntitlements(env.ctx, {
    db: env.database, account: fake.account, keysFor: () => new Map(), catalog: env.cache,
  })
  try {
    env.cache.start()
    await vi.waitFor(() => { expect(env.cache.getState().error).toBe('HUA_CATALOG_UNAVAILABLE') })
    online = true
    fake.signIn()
    await vi.waitFor(() => { expect(env.cache.getState().current).toBe(true) })
    fake.goOffline()
    await vi.waitFor(() => { expect(service.getState().offline).toBe(true) })
    expect(env.calls).toHaveLength(2)
    fake.signIn()
    await vi.waitFor(() => { expect(env.calls).toHaveLength(3) })
  } finally {
    env.cache.stop()
  }
})

it('syncs models and pricing incrementally, omits Bearer auth, persists in cloud_cache, and reloads offline', async () => {
  const artifacts = new Map<string, Uint8Array<ArrayBuffer>>()
  let nextItems: Record<string, unknown>[] = []
  const env = await setup({
    fetchHandler: async url => {
      if (url.includes('/v1/catalog/latest')) return Response.json({ items: nextItems })
      const bytes = artifacts.get(url)
      return bytes ? new Response(bytes) : new Response('not found', { status: 404 })
    },
  })

  const modelsV1 = signManifest('models', '1', '{"models":["gpt"]}', env.primary, { format_version: 1 })
  const pricingV2 = signManifest('pricing', '2', '{"rules":[{"id":"r1"}]}', env.rotated)
  artifacts.set(String(modelsV1.manifest.url), modelsV1.bytes)
  artifacts.set(String(pricingV2.manifest.url), pricingV2.bytes)
  nextItems = [modelsV1.manifest, pricingV2.manifest]

  const first = await env.cache.sync(new AbortController().signal)
  expect(first.error).toBeNull()
  expect(first.cursor).toBe('2')
  expect(first.entries.models?.data).toEqual({ models: ['gpt'] })
  expect(first.entries.pricing?.data).toEqual({ rules: [{ id: 'r1' }] })
  expect(first.updatedAt).toBe(1_800_000_000_000)

  // Request carries the three desktop headers, no Bearer token, and redirect: 'error'.
  const latestCall = env.calls[0]
  expect(latestCall?.url).toBe(`${API_BASE_URL}/v1/catalog/latest?kinds=models%2Cpricing&since=0`)
  expect(latestCall?.headers.get('Authorization')).toBeNull()
  expect(latestCall?.headers.get('X-Hua-Device-Id')).toBe(DEVICE_ID)
  expect(latestCall?.headers.get('X-Client-Platform')).toBe('linux')
  expect(latestCall?.headers.get('X-Client-Version')).toBe(CLIENT_VERSION)
  expect(latestCall?.redirect).toBe('error')

  // Public artifact CDN downloads omit desktop identity headers and Bearer auth.
  const artifactCall = env.calls.find(call => call.url.startsWith(CDN_ORIGIN))
  expect(artifactCall?.headers.get('Authorization')).toBeNull()
  expect(artifactCall?.headers.get('X-Hua-Device-Id')).toBeNull()
  expect(artifactCall?.headers.get('X-Client-Platform')).toBeNull()
  expect(artifactCall?.headers.get('X-Client-Version')).toBeNull()
  expect(artifactCall?.redirect).toBe('error')

  // Stored as a single public catalog row with empty subject/account_id and nothing in cloud_outbox.
  const storedRows = env.rows()
  expect(storedRows).toHaveLength(1)
  expect(storedRows[0]).toMatchObject({ environment: API_BASE_URL, subject: '', account_id: '', kind: 'catalog' })
  expect(env.database.read(tx => tx.all('SELECT * FROM cloud_outbox'))).toEqual([])

  // Incremental update: only models v5 changes; pricing v2 is retained.
  env.setTime(1_800_000_005_000)
  const modelsV5 = signManifest('models', '5', '{"models":["gpt","seedream"]}', env.rotated)
  artifacts.set(String(modelsV5.manifest.url), modelsV5.bytes)
  nextItems = [modelsV5.manifest]
  const second = await env.cache.sync(new AbortController().signal)
  expect(second.cursor).toBe('5')
  expect(second.entries.models?.data).toEqual({ models: ['gpt', 'seedream'] })
  expect(second.entries.pricing?.data).toEqual({ rules: [{ id: 'r1' }] })
  expect(env.calls.find(c => c.url.includes('since=2'))).toBeDefined()

  // An unchanged cursor also renews freshness without rewriting the artifact.
  env.setTime(1_800_000_005_000 + 7 * 60 * 60 * 1000)
  expect(env.cache.getState().current).toBe(false)
  nextItems = []
  const unchanged = await env.cache.sync(new AbortController().signal)
  expect(unchanged.current).toBe(true)
  expect(unchanged.updatedAt).toBe(second.updatedAt)
  expect(unchanged.cursor).toBe('5')
  expect(unchanged.error).toBeNull()

  // Reopen SQLite and re-verify stored manifests (including signed extra field on models if present).
  env.database.close()
  const reopened = HuaDatabase.open({
    path: env.path, backupDirectory: join(dirname(env.path), 'backups'), backupRetention: 1,
    busyTimeoutMs: 5000, backupCheckIntervalMs: 60_000,
  })
  onTestFinished(() => { reopened.close() })
  const restored = env.createCache(reopened)
  const loaded = await restored.load()
  expect(loaded.error).toBeNull()
  expect(loaded.cursor).toBe('5')
  expect(loaded.entries.models?.data).toEqual({ models: ['gpt', 'seedream'] })
  expect(loaded.entries.pricing?.data).toEqual({ rules: [{ id: 'r1' }] })

  // Tampering with persisted content on disk is detected on reload.
  reopened.transaction(tx => tx.run(
    `UPDATE cloud_cache SET payload = replace(payload, 'seedream', 'tampered') WHERE kind = 'catalog'`,
  ))
  const corrupted = env.createCache(reopened)
  const failedLoad = await corrupted.load()
  expect(failedLoad.error).toBe('HUA_CATALOG_INVALID')
  expect(failedLoad.cursor).toBe('0')
  expect(failedLoad.entries).toEqual({})
})

it('preserves previous trusted cache and cursor on older versions, duplicate kinds, bad signatures, bad digests, redirects, or partial batch failures', async () => {
  const artifacts = new Map<string, Uint8Array<ArrayBuffer> | Response>()
  let nextItems: Record<string, unknown>[] = []
  const env = await setup({
    maxArtifactBytes: 64,
    fetchHandler: async url => {
      if (url.includes('/v1/catalog/latest')) return Response.json({ items: nextItems })
      const value = artifacts.get(url)
      if (!value) return new Response('missing', { status: 404 })
      return value instanceof Response ? value : new Response(value)
    },
  })

  // Seed trusted v10 (models) and v11 (pricing).
  const m10 = signManifest('models', '10', '{"v":10}', env.primary)
  const p11 = signManifest('pricing', '11', '{"v":11}', env.primary)
  artifacts.set(String(m10.manifest.url), m10.bytes)
  artifacts.set(String(p11.manifest.url), p11.bytes)
  nextItems = [m10.manifest, p11.manifest]
  const baseline = await env.cache.sync(new AbortController().signal)
  expect(baseline.cursor).toBe('11')
  const baselineRows = env.rows()

  const assertRejectedUnchanged = async (items: Record<string, unknown>[]) => {
    nextItems = items
    const result = await env.cache.sync(new AbortController().signal)
    expect(result.error).toBe('HUA_CATALOG_INVALID')
    expect(result.cursor).toBe('11')
    expect(result.entries.models?.data).toEqual({ v: 10 })
    expect(result.entries.pricing?.data).toEqual({ v: 11 })
    expect(env.rows()).toEqual(baselineRows)
  }

  // Older version and equal version.
  const m9 = signManifest('models', '9', '{"v":9}', env.primary)
  artifacts.set(String(m9.manifest.url), m9.bytes)
  await assertRejectedUnchanged([m9.manifest])
  await assertRejectedUnchanged([m10.manifest])

  // Unexpected kind and duplicate kind.
  const pr12 = signManifest('prompts', '12', '{"v":12}', env.primary)
  artifacts.set(String(pr12.manifest.url), pr12.bytes)
  await assertRejectedUnchanged([pr12.manifest])
  const m12 = signManifest('models', '12', '{"v":12}', env.primary)
  artifacts.set(String(m12.manifest.url), m12.bytes)
  await assertRejectedUnchanged([m12.manifest, m12.manifest])

  // Partial batch: models v12 is valid, pricing v13 has a corrupted SHA-256 -> neither is committed!
  const p13BadHash = signManifest('pricing', '13', '{"v":13}', env.primary)
  artifacts.set(String(p13BadHash.manifest.url), new TextEncoder().encode('{"v":99}'))
  await assertRejectedUnchanged([m12.manifest, p13BadHash.manifest])

  // Invalid signature.
  const m13BadSig = signManifest('models', '13', '{"v":13}', env.primary)
  artifacts.set(String(m13BadSig.manifest.url), m13BadSig.bytes)
  await assertRejectedUnchanged([{ ...m13BadSig.manifest, signature: 'A'.repeat(86) }])

  // Length mismatch (oversized body streamed past declared length).
  const m14Short = signManifest('models', '14', '{"v":14}', env.primary)
  artifacts.set(String(m14Short.manifest.url), new TextEncoder().encode('{"v":14}EXTRA'))
  await assertRejectedUnchanged([m14Short.manifest])

  // Artifact exceeding maxArtifactBytes.
  const m15Big = signManifest('models', '15', JSON.stringify({ data: 'x'.repeat(80) }), env.primary)
  artifacts.set(String(m15Big.manifest.url), m15Big.bytes)
  await assertRejectedUnchanged([m15Big.manifest])

  // Corrupt JSON with valid signature and matching hash.
  const m16BadJson = signManifest('models', '16', '{not-json', env.primary)
  artifacts.set(String(m16BadJson.manifest.url), m16BadJson.bytes)
  await assertRejectedUnchanged([m16BadJson.manifest])

  // Signed artifact with leading UTF-8 BOM must be rejected before commit so reload stays valid.
  const m17Bom = signManifest('models', '17', '\uFEFF{"v":17}', env.primary)
  artifacts.set(String(m17Bom.manifest.url), m17Bom.bytes)
  await assertRejectedUnchanged([m17Bom.manifest])
  const reloadedAfterBom = await env.createCache().load()
  expect(reloadedAfterBom.error).toBeNull()
  expect(reloadedAfterBom.entries.models?.data).toEqual({ v: 10 })
  expect(reloadedAfterBom.entries.pricing?.data).toEqual({ v: 11 })

  // Redirect on artifact download.
  const m18Redirect = signManifest('models', '18', '{"v":18}', env.primary)
  artifacts.set(String(m18Redirect.manifest.url), new Response(null, { status: 302, headers: { Location: 'https://evil.example.test/x' } }))
  await assertRejectedUnchanged([m18Redirect.manifest])
})

it('keeps previous trusted cache when SQLite persistence fails and handles large int64 versions', async () => {
  const artifacts = new Map<string, Uint8Array<ArrayBuffer>>()
  let nextItems: Record<string, unknown>[] = []
  const env = await setup({
    fetchHandler: async url => {
      if (url.includes('/v1/catalog/latest')) return Response.json({ items: nextItems })
      return new Response(artifacts.get(url) ?? '')
    },
  })

  const v1 = signManifest('models', '9007199254740993', '{"ok":1}', env.primary)
  artifacts.set(String(v1.manifest.url), v1.bytes)
  nextItems = [v1.manifest]
  const synced = await env.cache.sync(new AbortController().signal)
  expect(synced.cursor).toBe('9007199254740993')

  env.database.transaction(tx => {
    tx.exec(`CREATE TRIGGER fail_catalog_update BEFORE UPDATE ON cloud_cache BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
  })
  const v2 = signManifest('models', '9007199254740994', '{"ok":2}', env.primary)
  artifacts.set(String(v2.manifest.url), v2.bytes)
  nextItems = [v2.manifest]
  const failed = await env.cache.sync(new AbortController().signal)
  expect(failed.error).toBe('HUA_CATALOG_CACHE_UNAVAILABLE')
  expect(failed.cursor).toBe('9007199254740993')
  expect(failed.entries.models?.data).toEqual({ ok: 1 })
})

it('resets cursor to 0 when configured kinds expand without losing already verified entries', async () => {
  const artifacts = new Map<string, Uint8Array<ArrayBuffer>>()
  let nextItems: Record<string, unknown>[] = []
  const env = await setup({
    kinds: ['models'],
    fetchHandler: async url => {
      if (url.includes('/v1/catalog/latest')) return Response.json({ items: nextItems })
      return new Response(artifacts.get(url) ?? '')
    },
  })

  const m3 = signManifest('models', '3', '{"m":3}', env.primary)
  artifacts.set(String(m3.manifest.url), m3.bytes)
  nextItems = [m3.manifest]
  expect((await env.cache.sync(new AbortController().signal)).cursor).toBe('3')

  const expanded = env.createCache(env.database, ['models', 'pricing'])
  const loaded = await expanded.load()
  expect(loaded.cursor).toBe('0')
  expect(loaded.entries.models?.data).toEqual({ m: 3 })

  // Same version with different content is rejected.
  const m3Evil = signManifest('models', '3', '{"m":999}', env.primary)
  artifacts.set(String(m3Evil.manifest.url), m3Evil.bytes)
  nextItems = [m3Evil.manifest]
  expect((await expanded.sync(new AbortController().signal)).error).toBe('HUA_CATALOG_INVALID')

  // Same version with identical content plus new pricing v4 commits cleanly.
  const p4 = signManifest('pricing', '4', '{"p":4}', env.primary)
  artifacts.set(String(m3.manifest.url), m3.bytes)
  artifacts.set(String(p4.manifest.url), p4.bytes)
  nextItems = [m3.manifest, p4.manifest]
  const done = await expanded.sync(new AbortController().signal)
  expect(done.error).toBeNull()
  expect(done.cursor).toBe('4')
  expect(done.entries.models?.data).toEqual({ m: 3 })
  expect(done.entries.pricing?.data).toEqual({ p: 4 })

  // Switching kinds drops removed entries on commit so restart load remains valid.
  const m10 = signManifest('models', '10', '{"m":10}', env.primary)
  artifacts.set(String(m10.manifest.url), m10.bytes)
  nextItems = [m10.manifest]
  const modelsOnly = env.createCache(env.database, ['models'])
  expect((await modelsOnly.load()).cursor).toBe('0')
  expect((await modelsOnly.sync(new AbortController().signal)).cursor).toBe('10')

  const pricingOnly = env.createCache(env.database, ['pricing'])
  expect((await pricingOnly.load()).cursor).toBe('0')
  const p4New = signManifest('pricing', '4', '{"p":4}', env.primary)
  artifacts.set(String(p4New.manifest.url), p4New.bytes)
  nextItems = [p4New.manifest]
  const switched = await pricingOnly.sync(new AbortController().signal)
  expect(switched.error).toBeNull()
  expect(switched.cursor).toBe('4')
  expect(switched.entries.models).toBeUndefined()
  expect(switched.entries.pricing?.data).toEqual({ p: 4 })

  const reloaded = await env.createCache(env.database, ['pricing']).load()
  expect(reloaded.error).toBeNull()
  expect(reloaded.cursor).toBe('4')
  expect(reloaded.entries.models).toBeUndefined()
  expect(reloaded.entries.pricing?.data).toEqual({ p: 4 })
})

it('does not let older signed versions overwrite disk when syncing before load or after a failed read', async () => {
  const artifacts = new Map<string, Uint8Array<ArrayBuffer>>()
  let nextItems: Record<string, unknown>[] = []
  const env = await setup({
    kinds: ['models'],
    fetchHandler: async url => {
      if (url.includes('/v1/catalog/latest')) return Response.json({ items: nextItems })
      return new Response(artifacts.get(url) ?? '')
    },
  })

  // Seed models v10 on disk.
  const m10 = signManifest('models', '10', '{"v":10}', env.primary)
  const m9 = signManifest('models', '9', '{"v":9}', env.primary)
  artifacts.set(String(m10.manifest.url), m10.bytes)
  artifacts.set(String(m9.manifest.url), m9.bytes)
  nextItems = [m10.manifest]
  expect((await env.cache.sync(new AbortController().signal)).cursor).toBe('10')
  const baselineRows = env.rows()

  // Case 1: New instance calls sync() without calling load() first.
  nextItems = [m9.manifest]
  const unloaded = env.createCache(env.database, ['models'])
  const rejectedUnloaded = await unloaded.sync(new AbortController().signal)
  expect(rejectedUnloaded.error).toBe('HUA_CATALOG_INVALID')
  expect(rejectedUnloaded.cursor).toBe('10')
  expect(rejectedUnloaded.entries.models?.data).toEqual({ v: 10 })
  expect(env.rows()).toEqual(baselineRows)

  // Case 2: start() encounters a transient disk read failure (e.g. SQLITE_BUSY).
  const originalRead = env.database.read.bind(env.database)
  let failOnce = true
  const readSpy = vi.spyOn(env.database, 'read').mockImplementation((...args) => {
    if (failOnce) {
      failOnce = false
      throw new Error('SQLITE_BUSY')
    }
    return originalRead(...args)
  })
  const callsBeforeStart = env.calls.length
  vi.useFakeTimers()
  try {
    const busyCache = env.createCache(env.database, ['models'])
    const dispose = busyCache.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(busyCache.getState().error).toBe('HUA_CATALOG_CACHE_UNAVAILABLE')
    expect(env.calls.length).toBe(callsBeforeStart)
    expect(env.rows()).toEqual(baselineRows)
    dispose()
  } finally {
    vi.useRealTimers()
    readSpy.mockRestore()
  }

  // Subsequent sync after the transient failure clears reloads v10 and rejects v9.
  const recovered = env.createCache(env.database, ['models'])
  const recoveredResult = await recovered.sync(new AbortController().signal)
  expect(recoveredResult.error).toBe('HUA_CATALOG_INVALID')
  expect(recoveredResult.cursor).toBe('10')
  expect(env.rows()).toEqual(baselineRows)

  // Case 3: Persistent manifest response over size limit is rejected before JSON parse.
  nextItems = [{ kind: 'models', padding: 'x'.repeat(1024 * 1024 + 10) }]
  const oversizedManifest = await env.createCache(env.database, ['models']).sync(new AbortController().signal)
  expect(oversizedManifest.error).toBe('HUA_CATALOG_INVALID')
  expect(env.rows()).toEqual(baselineRows)
})

it('coalesces concurrent syncs, isolates caller cancellation, validates custom artifact schemas, and polls periodically', async () => {
  const responseGate = Promise.withResolvers<Response>()
  let latestCalls = 0
  const env = await setup({
    pollIntervalMs: 1000,
    validateArtifact: (kind, data) => kind !== 'models' || (typeof data === 'object' && data !== null && 'models' in data),
    fetchHandler: async url => {
      if (url.includes('/v1/catalog/latest')) {
        latestCalls++
        if (latestCalls === 1) return responseGate.promise
        return Response.json({ items: [] })
      }
      return new Response('missing', { status: 404 })
    },
  })

  const c1 = new AbortController()
  const c2 = new AbortController()
  const p1 = env.cache.sync(c1.signal)
  const p2 = env.cache.sync(c2.signal)
  expect(env.cache.getState().syncing).toBe(true)
  c1.abort()
  await expect(p1).rejects.toMatchObject({ name: 'AbortError' })
  responseGate.resolve(Response.json({ items: [] }))
  const s2 = await p2
  expect(s2.syncing).toBe(false)
  expect(s2.error).toBeNull()
  expect(latestCalls).toBe(1)

  // Invalid model artifact schema is rejected during sync without advancing cursor.
  const artifacts = new Map<string, Uint8Array<ArrayBuffer>>()
  let latestItems: Record<string, unknown>[] = []
  const schemaEnv = await setup({
    validateArtifact: (kind, data) => kind !== 'models' || (typeof data === 'object' && data !== null && 'models' in data),
    fetchHandler: async url => {
      if (url.includes('/v1/catalog/latest')) return Response.json({ items: latestItems })
      return new Response(artifacts.get(url) ?? '')
    },
  })
  const invalidSchema = signManifest('models', '1', '{"wrong":true}', schemaEnv.primary)
  artifacts.set(String(invalidSchema.manifest.url), invalidSchema.bytes)
  latestItems = [invalidSchema.manifest]
  const rejected = await schemaEnv.cache.sync(new AbortController().signal)
  expect(rejected.error).toBe('HUA_CATALOG_INVALID')
  expect(rejected.cursor).toBe('0')
  expect(schemaEnv.cache.getEntry('models')).toBeNull()

  // Periodic polling triggers on start and on interval, and stops on dispose.
  vi.useFakeTimers()
  try {
    const dispose = env.cache.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(latestCalls).toBe(2)
    env.setTime(1_800_000_001_000)
    await vi.advanceTimersByTimeAsync(1000)
    expect(latestCalls).toBe(3)
    dispose()
    await vi.advanceTimersByTimeAsync(5000)
    expect(latestCalls).toBe(3)
  } finally {
    vi.useRealTimers()
  }
})

it('rejects a corrupt catalog artifact even when custom schema validation fails and keeps verifyCatalogArtifactText accurate', async () => {
  const primary = await makeKeyPair('k1')
  const content = '{"rules":[]}'
  const { manifest } = signManifest('pricing', '1', content, primary)
  const verified = await entitlement.verifyCatalogManifest(manifest, primary.keys, new Set([CDN_ORIGIN]))
  expect(verified).not.toBeNull()
  if (!verified) return
  expect(entitlement.verifyCatalogArtifactText(content, verified, 1024)?.data).toEqual({ rules: [] })
  expect(entitlement.verifyCatalogArtifactText(content, verified, 1024, () => false)).toBeNull()
  expect(entitlement.verifyCatalogArtifactText('{"rules":[1]}', verified, 1024)).toBeNull()
  expect(entitlement.verifyCatalogArtifactText(content, verified, 2)).toBeNull()
})

it('feeds only verified models to the read-only cloud connections, including an offline restart', async () => {
  const artifacts = new Map<string, Uint8Array<ArrayBuffer>>()
  let nextItems: Record<string, unknown>[] = []
  const env = await setup({
    kinds: ['models'],
    fetchHandler: async url => {
      if (url.includes('/v1/catalog/latest')) return Response.json({ items: nextItems })
      return new Response(artifacts.get(url))
    },
  })
  const publish = (version: string, id: string, content?: string) => {
    const release = signManifest('models', version, JSON.stringify({ models: [{ id, name: id, kind: 'image' }] }), env.primary)
    artifacts.set(String(release.manifest.url), content === undefined ? release.bytes : new TextEncoder().encode(content))
    nextItems = [release.manifest]
  }
  const mount = async (cache: entitlement.CatalogCache) => {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('huaDb', env.database)
    await ctx.plugin(connections)
    connections.provideCloudConnections(ctx, { catalog: cache, gatewayBaseUrl: 'https://gw.example.test' })
    return ctx
  }
  const signal = new AbortController().signal
  const online = await mount(env.cache)
  const image = () => online.connections.list('image')[0]
  expect(image()?.models).toEqual([])
  publish('1', 'image-a')
  await env.cache.sync(signal)
  await expect.poll(() => image()?.models).toEqual(['image-a'])

  publish('2', 'image-b', '{"models":[{"id":"tampered","name":"tampered","kind":"image"}]}')
  expect((await env.cache.sync(signal)).error).toBe('HUA_CATALOG_INVALID')
  expect(image()?.models).toEqual(['image-a'])
  const id = image()?.id
  await online.fiber.dispose()

  const offline = env.createCache()
  const restored = await mount(offline)
  await offline.load()
  await expect.poll(() => restored.connections.list('image')).toMatchObject([{ id, models: ['image-a'] }])
})
