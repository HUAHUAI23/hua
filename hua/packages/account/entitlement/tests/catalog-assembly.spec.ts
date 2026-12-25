/** End-to-end assembly tests for the hua-base catalog cache configuration against a local HTTP double. */
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { interpolate } from '@deepseek-ai/cordis-plugin-loader'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { HuaDatabase, openTestDatabase } from '@hua/db'
import { uuidv7 } from '@hua/ids'
import { afterEach, expect, it, vi } from 'vitest'
import * as entitlement from '../src/index.ts'
import type { CatalogKind } from '../src/catalog.ts'

const HUA_BASE_PATCH = fileURLToPath(new URL('../../../../bundle/hua-base/cordis.patch.yml', import.meta.url))
const PUBLISHED_AT = '2026-12-25T00:00:00.000Z'

interface KeyPair {
  readonly kid: string
  readonly x: string
  readonly privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']
}

function makeKeyPair(kid: string): KeyPair {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const jwk = publicKey.export({ format: 'jwk' })
  if (typeof jwk.x !== 'string') throw new Error('Expected Ed25519 JWK with x')
  return { kid, x: jwk.x, privateKey }
}

interface CatalogRelease {
  readonly manifest: Record<string, unknown>
  readonly path: string
  readonly content: string
}

function makeRelease(
  origin: string,
  kind: CatalogKind,
  version: string,
  data: unknown,
  signer: KeyPair,
): CatalogRelease {
  const content = JSON.stringify(data)
  const bytes = Buffer.from(content, 'utf8')
  const path = `/catalog/${kind}-${version}.json`
  const unsigned = {
    kind,
    version,
    url: `${origin}${path}`,
    length: String(bytes.byteLength),
    sha256: createHash('sha256').update(bytes).digest('hex'),
    published_at: PUBLISHED_AT,
    kid: signer.kid,
  }
  const signature = sign(null, Buffer.from(JSON.stringify(unsigned), 'utf8'), signer.privateKey).toString('base64url')
  return { manifest: { ...unsigned, signature }, path, content }
}

async function startCatalogServer(options: {
  readonly getReleases: (origin: string) => readonly CatalogRelease[]
  readonly tamper?: (path: string, content: string) => string
}): Promise<{
  readonly origin: string
  readonly requests: string[]
  readonly close: () => Promise<void>
}> {
  const requests: string[] = []
  let origin = ''
  const server: Server = createServer((req, res) => {
    const reqUrl = new URL(req.url ?? '/', origin)
    requests.push(`${req.method ?? 'GET'} ${reqUrl.pathname}${reqUrl.search}`)
    const releases = options.getReleases(origin)
    if (reqUrl.pathname === '/v1/catalog/latest') {
      const kinds = new Set((reqUrl.searchParams.get('kinds') ?? '').split(',').filter(Boolean))
      const since = BigInt(reqUrl.searchParams.get('since') ?? '0')
      const latest = new Map<string, CatalogRelease>()
      for (const release of releases) {
        const kind = String(release.manifest.kind)
        const version = BigInt(String(release.manifest.version))
        if (!kinds.has(kind) || version <= since) continue
        const prev = latest.get(kind)
        if (!prev || version > BigInt(String(prev.manifest.version))) latest.set(kind, release)
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ items: [...latest.values()].map(item => item.manifest) }))
      return
    }
    const artifact = releases.find(item => item.path === reqUrl.pathname)
    if (artifact) {
      const body = options.tamper ? options.tamper(artifact.path, artifact.content) : artifact.content
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(body)
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected TCP address')
  origin = `http://127.0.0.1:${address.port}`
  return {
    origin,
    requests,
    close: () => new Promise<void>((resolve, reject) => { server.close(err => err ? reject(err) : resolve()) }),
  }
}

function loadHuaBaseEntitlementConfig(env: Record<string, string | undefined>): entitlement.Config {
  const patches = loadOverlayPatches('hua-catalog-assembly', HUA_BASE_PATCH)
  const raw: unknown = composeEntries([patches]).find(entry => entry.id === 'hua-entitlement')?.config
  if (!raw) throw new Error('hua-entitlement entry missing from hua-base')
  return interpolate({ process: { env } }, raw) as entitlement.Config
}

function captureWarnings(ctx: Context): string[] {
  const warnings: string[] = []
  ctx.logger.exporter({
    colors: false,
    export: (message) => {
      if (message.name === 'hua-entitlement' && message.type === 'warn') {
        warnings.push(JSON.stringify(message.args))
      }
    },
  })
  return warnings
}

afterEach(() => {
  vi.restoreAllMocks()
})

it('syncs initial catalog, applies incremental updates, and survives offline restart from hua-base config', async () => {
  const catalogKey = makeKeyPair('catalog-k1')
  const entitlementKey = makeKeyPair('ent-k1')
  let releases: CatalogRelease[] = []
  const server = await startCatalogServer({ getReleases: () => releases })
  const { database, path, cleanup } = openTestDatabase()
  releases = [
    makeRelease(server.origin, 'models', '1', { models: [{ id: 'm1', name: 'M1', kind: 'llm' }] }, catalogKey),
    makeRelease(server.origin, 'pricing', '2', { rules: [{ id: 'p1' }] }, catalogKey),
    makeRelease(server.origin, 'prompts', '3', { packs: [{ key: 'base' }] }, catalogKey),
    makeRelease(server.origin, 'templates', '4', { templates: [{ id: 't1' }] }, catalogKey),
  ]

  const env = {
    HUA_CLOUD_ENVIRONMENT: 'development',
    HUA_ACCOUNT_API_BASE_URL: server.origin,
    HUA_ENTITLEMENT_PUBLIC_KEYS: JSON.stringify({ [server.origin]: [{ kid: entitlementKey.kid, x: entitlementKey.x }] }),
    HUA_CATALOG_PUBLIC_KEYS: JSON.stringify({ [server.origin]: [{ kid: catalogKey.kid, x: catalogKey.x }] }),
  }

  let closed = false
  try {
    // 1. First pull via hua-base configuration.
    const ctx1 = new Context()
    const warnings1 = captureWarnings(ctx1)
    ctx1.provide('huaDb', database)
    await ctx1.plugin(entitlement, loadHuaBaseEntitlementConfig(env))
    const catalog1 = ctx1.get('huaCatalog')
    expect(catalog1).toBeDefined()
    await vi.waitFor(() => { expect(catalog1!.getState().cursor).toBe('4') })
    expect(catalog1!.getEntry('models')?.data).toEqual({ models: [{ id: 'm1', name: 'M1', kind: 'llm' }] })
    expect(catalog1!.getEntry('pricing')?.data).toEqual({ rules: [{ id: 'p1' }] })
    expect(catalog1!.getEntry('prompts')?.data).toEqual({ packs: [{ key: 'base' }] })
    expect(catalog1!.getEntry('templates')?.data).toEqual({ templates: [{ id: 't1' }] })
    expect(warnings1).toEqual([])
    expect(server.requests).toContain('GET /v1/catalog/latest?kinds=models%2Cpricing%2Cprompts%2Ctemplates&since=0')

    // 2. Incremental update: only models moves to version 5.
    server.requests.length = 0
    releases = [
      ...releases,
      makeRelease(server.origin, 'models', '5', { models: [{ id: 'm1', name: 'M1', kind: 'llm' }, { id: 'm2', name: 'M2', kind: 'image' }] }, catalogKey),
    ]
    const updated = await catalog1!.sync(new AbortController().signal)
    expect(updated.cursor).toBe('5')
    expect(updated.error).toBeNull()
    expect(updated.entries.models?.data).toEqual({ models: [{ id: 'm1', name: 'M1', kind: 'llm' }, { id: 'm2', name: 'M2', kind: 'image' }] })
    expect(updated.entries.pricing?.data).toEqual({ rules: [{ id: 'p1' }] })
    expect(server.requests).toContain('GET /v1/catalog/latest?kinds=models%2Cpricing%2Cprompts%2Ctemplates&since=4')
    expect(server.requests).toContain('GET /catalog/models-5.json')
    expect(server.requests.some(req => req.includes('/catalog/pricing-'))).toBe(false)

    // Verify private account rows stay isolated from the public catalog row.
    database.transaction(tx => {
      tx.run(`INSERT INTO cloud_cache (id, environment, subject, account_id, kind, payload, created_at, updated_at)
        VALUES (?, ?, 'user-a', 'acct-a', 'balance', '{}', 1, 1)`, [uuidv7(), server.origin])
      tx.run(`INSERT INTO cloud_cache (id, environment, subject, account_id, kind, payload, created_at, updated_at)
        VALUES (?, ?, 'user-b', 'acct-b', 'balance', '{}', 1, 1)`, [uuidv7(), server.origin])
    })
    const cacheA = new entitlement.EntitlementCache({
      db: database,
      account: { userId: 'user-a', accountId: 'acct-a', environment: server.origin },
      keysFor: () => new Map(),
    })
    cacheA.clear()
    const cacheB = new entitlement.EntitlementCache({
      db: database,
      account: { userId: 'user-b', accountId: 'acct-b', environment: server.origin },
      keysFor: () => new Map(),
    })
    cacheB.clearAll()
    const remaining = database.read(tx => tx.all('SELECT environment, subject, account_id, kind FROM cloud_cache'))
    expect(remaining).toEqual([{ environment: server.origin, subject: '', account_id: '', kind: 'catalog' }])

    // 3. Offline restart: close server, dispose ctx1, reopen same SQLite file.
    await ctx1.fiber.dispose()
    await server.close()
    closed = true
    database.close()

    const reopened = HuaDatabase.open({
      path,
      backupDirectory: join(dirname(path), 'backups'),
      backupRetention: 1,
      busyTimeoutMs: 5000,
      backupCheckIntervalMs: 60_000,
    })
    const ctx2 = new Context()
    try {
      const warnings2 = captureWarnings(ctx2)
      ctx2.provide('huaDb', reopened)
      await ctx2.plugin(entitlement, loadHuaBaseEntitlementConfig(env))
      const catalog2 = ctx2.get('huaCatalog')!
      await vi.waitFor(() => { expect(catalog2.getState().error).toBe('HUA_CATALOG_UNAVAILABLE') })
      expect(catalog2.getState().cursor).toBe('5')
      expect(catalog2.getEntry('models')?.data).toEqual({ models: [{ id: 'm1', name: 'M1', kind: 'llm' }, { id: 'm2', name: 'M2', kind: 'image' }] })
      expect(catalog2.getEntry('pricing')?.data).toEqual({ rules: [{ id: 'p1' }] })
      expect(warnings2.some(line => line.includes('HUA_CATALOG_UNAVAILABLE'))).toBe(true)
    } finally {
      await ctx2.fiber.dispose()
      reopened.close()
    }
  } finally {
    if (!closed) await server.close()
    cleanup()
  }
})

it('preserves previously verified content and warns when signature or digest verification fails', async () => {
  const catalogKey = makeKeyPair('catalog-k1')
  const wrongKey = makeKeyPair('catalog-k1')
  let tamper = false
  let releases: CatalogRelease[] = []
  const server = await startCatalogServer({
    getReleases: () => releases,
    tamper: (_path, content) => tamper ? content.replace('good', 'bad') : content,
  })
  const { database, cleanup } = openTestDatabase()
  releases = [
    makeRelease(server.origin, 'models', '1', { models: [{ id: 'good', name: 'Good', kind: 'llm' }] }, catalogKey),
  ]
  const ctx = new Context()
  try {
    const warnings = captureWarnings(ctx)
    ctx.provide('huaDb', database)
    await ctx.plugin(entitlement, loadHuaBaseEntitlementConfig({
      HUA_CLOUD_ENVIRONMENT: 'development',
      HUA_ACCOUNT_API_BASE_URL: server.origin,
      HUA_ENTITLEMENT_PUBLIC_KEYS: '{}',
      HUA_CATALOG_PUBLIC_KEYS: JSON.stringify({ [server.origin]: [{ kid: catalogKey.kid, x: catalogKey.x }] }),
    }))
    const catalog = ctx.get('huaCatalog')!
    await vi.waitFor(() => { expect(catalog.getState().cursor).toBe('1') })

    // Tampered artifact rejected, prior entry preserved.
    tamper = true
    releases = [
      ...releases,
      makeRelease(server.origin, 'models', '2', { models: [{ id: 'good', name: 'Tampered', kind: 'llm' }] }, catalogKey),
    ]
    const afterTamper = await catalog.sync(new AbortController().signal)
    expect(afterTamper.error).toBe('HUA_CATALOG_INVALID')
    expect(afterTamper.cursor).toBe('1')
    expect(afterTamper.entries.models?.data).toEqual({ models: [{ id: 'good', name: 'Good', kind: 'llm' }] })
    await vi.waitFor(() => { expect(warnings.some(line => line.includes('HUA_CATALOG_INVALID'))).toBe(true) })

    // Wrong signing key rejected too.
    tamper = false
    releases = [
      ...releases,
      makeRelease(server.origin, 'models', '3', { models: [{ id: 'wrong', name: 'Wrong', kind: 'llm' }] }, wrongKey),
    ]
    const afterWrongKey = await catalog.sync(new AbortController().signal)
    expect(afterWrongKey.error).toBe('HUA_CATALOG_INVALID')
    expect(afterWrongKey.cursor).toBe('1')
  } finally {
    await ctx.fiber.dispose()
    await server.close()
    cleanup()
  }
})

it('does not mix cached catalog or trusted keys across cloud environments', async () => {
  const keyA = makeKeyPair('k1')
  const keyB = makeKeyPair('k1')
  let releasesA: CatalogRelease[] = []
  let releasesB: CatalogRelease[] = []
  const serverA = await startCatalogServer({ getReleases: () => releasesA })
  const serverB = await startCatalogServer({ getReleases: () => releasesB })
  const { database, cleanup } = openTestDatabase()
  releasesA = [makeRelease(serverA.origin, 'models', '1', { models: [{ id: 'env-a', name: 'A', kind: 'llm' }] }, keyA)]
  releasesB = [makeRelease(serverB.origin, 'models', '1', { models: [{ id: 'env-b', name: 'B', kind: 'llm' }] }, keyA)]

  const ctxA = new Context()
  const ctxB = new Context()
  try {
    ctxA.provide('huaDb', database)
    await ctxA.plugin(entitlement, loadHuaBaseEntitlementConfig({
      HUA_CLOUD_ENVIRONMENT: 'development',
      HUA_ACCOUNT_API_BASE_URL: serverA.origin,
      HUA_ENTITLEMENT_PUBLIC_KEYS: '{}',
      HUA_CATALOG_PUBLIC_KEYS: JSON.stringify({ [serverA.origin]: [{ kid: keyA.kid, x: keyA.x }] }),
    }))
    await vi.waitFor(() => { expect(ctxA.get('huaCatalog')!.getState().cursor).toBe('1') })
    await ctxA.fiber.dispose()

    // Environment B only trusts keyB and must not see environment A's cache or trust keyA.
    ctxB.provide('huaDb', database)
    const warningsB = captureWarnings(ctxB)
    await ctxB.plugin(entitlement, loadHuaBaseEntitlementConfig({
      HUA_CLOUD_ENVIRONMENT: 'development',
      HUA_ACCOUNT_API_BASE_URL: serverB.origin,
      HUA_ENTITLEMENT_PUBLIC_KEYS: '{}',
      HUA_CATALOG_PUBLIC_KEYS: JSON.stringify({ [serverB.origin]: [{ kid: keyB.kid, x: keyB.x }] }),
    }))
    const catalogB = ctxB.get('huaCatalog')!
    await vi.waitFor(() => { expect(catalogB.getState().error).toBe('HUA_CATALOG_INVALID') })
    expect(catalogB.getState().cursor).toBe('0')
    expect(catalogB.getEntry('models')).toBeNull()
    expect(warningsB.some(line => line.includes('HUA_CATALOG_INVALID'))).toBe(true)
  } finally {
    await ctxB.fiber.dispose()
    await serverA.close()
    await serverB.close()
    cleanup()
  }
})

it('disables catalog sync under HUA_CLOUD_ENVIRONMENT=none and rejects shared keys in hua-base config', async () => {
  const { database, cleanup } = openTestDatabase()
  const ctx = new Context()
  const fetchSpy = vi.spyOn(globalThis, 'fetch')
  try {
    const warnings = captureWarnings(ctx)
    ctx.provide('huaDb', database)
    const noneConfig = loadHuaBaseEntitlementConfig({
      HUA_CLOUD_ENVIRONMENT: 'none',
      HUA_ACCOUNT_API_BASE_URL: 'http://127.0.0.1:9999',
      HUA_ENTITLEMENT_PUBLIC_KEYS: '{}',
      HUA_CATALOG_PUBLIC_KEYS: '{}',
    })
    expect(noneConfig.catalogApiBaseUrl).toBe('')
    await ctx.plugin(entitlement, noneConfig)
    expect(ctx.get('huaCatalog')).toBeUndefined()
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(warnings.some(line => line.includes('disabled'))).toBe(true)

    const shared = makeKeyPair('s1')
    const badConfig = loadHuaBaseEntitlementConfig({
      HUA_CLOUD_ENVIRONMENT: 'development',
      HUA_ACCOUNT_API_BASE_URL: 'http://127.0.0.1:3110',
      HUA_ENTITLEMENT_PUBLIC_KEYS: JSON.stringify({ 'http://127.0.0.1:3110': [{ kid: 'e1', x: shared.x }] }),
      HUA_CATALOG_PUBLIC_KEYS: JSON.stringify({ 'http://127.0.0.1:3110': [{ kid: 'c1', x: shared.x }] }),
    })
    await expect(ctx.plugin(entitlement, badConfig)).rejects.toThrow(/must differ/)
  } finally {
    await ctx.fiber.dispose()
    cleanup()
  }
})
