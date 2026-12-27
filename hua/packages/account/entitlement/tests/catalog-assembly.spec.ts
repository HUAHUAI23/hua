/** End-to-end desktop profile assembly tests for hua-account and hua-entitlement catalog wiring. */
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { interpolate } from '@deepseek-ai/cordis-plugin-loader'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import * as connections from '@hua/connections'
import { ModelKeySchema } from '@hua/contracts'
import * as generation from '@hua/generation'
import * as generationCloud from '@hua/generation-cloud'
import * as routes from '@hua/generation-route'
import * as llmCloud from '@hua/llm-cloud'
import * as account from '@hua/account'
import { createFakeCloudAccess, type AccountPlatform } from '@hua/account'
import { HuaDatabase, openTestDatabase, type HuaDb } from '@hua/db'
import { newGenTaskId, uuidv7 } from '@hua/ids'
import { afterEach, expect, it, vi } from 'vitest'
import { CLOUD_RESOURCE, CloudKeyReuseError, packagedCloudEnvironment } from '../../../../../apps/desktop/src/cloud-environment.ts'
import * as entitlement from '../src/index.ts'
import type { CatalogKind } from '../src/catalog.ts'
import type { EntitlementView } from '../src/types.ts'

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
    if (reqUrl.pathname === '/v1/auth/refresh' || reqUrl.pathname === '/v1/me' || reqUrl.pathname === '/v1/auth/logout') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        '/v1/auth/refresh': { token_type: 'Bearer', access_token: 'a'.repeat(48), expires_in: 3600,
          refresh_token: 'r'.repeat(48), refresh_expires_in: 7_776_000 },
        '/v1/me': { user: { id: 'user', display_name: 'Hua', avatar_url: null }, account: { id: 'account' }, membership: { tier: 'free' } },
        '/v1/auth/logout': {},
      }[reqUrl.pathname]))
      return
    }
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
    close: () => new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) reject(err)
        else resolve()
      })
    }),
  }
}

function fakePlatform(): AccountPlatform {
  return {
    readRefreshToken: async () => null,
    writeRefreshToken: async () => {},
    deleteRefreshToken: async () => {},
    openExternal: async () => {},
    waitForAuthorization: async () => { throw new Error('Unexpected authorization flow') },
  }
}

function loadHuaBaseCloudConfigs(env: Record<string, string | undefined>): {
  readonly accountConfig: account.Config
  readonly entitlementConfig: NonNullable<entitlement.Config>
} {
  const patches = loadOverlayPatches('hua-catalog-assembly', HUA_BASE_PATCH)
  const entries = composeEntries([patches])
  const rawAccount: unknown = entries.find(entry => entry.id === 'hua-account')?.config
  const rawEntitlement: unknown = entries.find(entry => entry.id === 'hua-entitlement')?.config
  if (!rawAccount || !rawEntitlement) throw new Error('hua-account or hua-entitlement missing from hua-base')
  return {
    accountConfig: account.Config(interpolate({ process: { env } }, rawAccount) as Partial<account.Config>),
    entitlementConfig: interpolate({ process: { env } }, rawEntitlement) as NonNullable<entitlement.Config>,
  }
}

async function mountHuaBaseCloud(database: HuaDb, env: Record<string, string | undefined>, platform = fakePlatform()): Promise<{
  readonly ctx: Context
  readonly configs: ReturnType<typeof loadHuaBaseCloudConfigs>
}> {
  const configs = loadHuaBaseCloudConfigs(env)
  const ctx = new Context()
  ctx.provide('huaDb', database)
  ctx.provide('huaAccountPlatform', platform)
  await ctx.plugin(account, configs.accountConfig)
  await ctx.plugin(entitlement, configs.entitlementConfig)
  await vi.waitFor(() => { expect(ctx.get('huaEntitlements')).toBeDefined() })
  return { ctx, configs }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it('boots the real hua-base cloud entries with a signed catalog, then revokes new calls on sign-out', async () => {
  const key = makeKeyPair('catalog')
  const image = ModelKeySchema.parse('image/openai/gpt-image-1')
  const video = ModelKeySchema.parse('video/google/veo-2')
  const models = [
    { id: 'chat', name: 'Chat', kind: 'llm' },
    { id: image, name: 'Image', kind: 'image' },
    { id: video, name: 'Video', kind: 'video' },
  ]
  const server = await startCatalogServer({ getReleases: origin => [makeRelease(origin, 'models', '1', { models }, key)] })
  const { database, cleanup } = openTestDatabase()
  const env = {
    HUA_MODEL_MODE: 'real', HUA_CLOUD_ENVIRONMENT: 'development',
    HUA_ACCOUNT_API_BASE_URL: server.origin, HUA_AI_GATEWAY_BASE_URL: server.origin,
    HUA_CATALOG_PUBLIC_KEYS: JSON.stringify({ [server.origin]: [{ kid: key.kid, x: key.x }] }),
    HUA_MEDIA_ORIGINS: '["http://127.0.0.1:9000"]',
  }
  vi.stubEnv('HUA_MODEL_MODE', 'real')
  const { ctx } = await mountHuaBaseCloud(database, env, { ...fakePlatform(), readRefreshToken: async () => 'r'.repeat(48) })
  try {
    const entries = composeEntries([loadOverlayPatches('hua-cloud', HUA_BASE_PATCH)])
    const config = (name: string): unknown => {
      const entry = entries.find(item => item.name === name)
      if (!entry) throw new Error('Missing product plugin ' + name)
      expect(interpolate({ process: { env } }, entry.disabled ?? false)).toBe(false)
      if (name === '@hua/llm-cloud' || name === '@hua/generation-cloud') {
        expect(interpolate({ process: { env: { ...env, HUA_CLOUD_ENVIRONMENT: 'none' } } }, entry.disabled)).toBe(true)
      }
      return interpolate({ process: { env } }, entry.config ?? {})
    }
    ctx.provide('credentials', { resolve: async () => { throw new Error('Unexpected BYOK lookup') } })
    await ctx.plugin(LlmRuntime)
    config('@hua/generation')
    await ctx.plugin(generation)
    await ctx.plugin(connections, config('@hua/connections') as connections.Config)
    await ctx.plugin(llmCloud, config('@hua/llm-cloud') as llmCloud.Config)
    const registerQuote = vi.spyOn(ctx.generation, 'registerCloudQuoter')
    config('@hua/generation-cloud')
    await ctx.plugin(generationCloud)
    await ctx.plugin(routes, config('@hua/generation-route') as routes.Config)
    const registry = ctx.connections
    await vi.waitFor(() => {
      for (const kind of ['llm', 'image', 'video'] as const) {
        expect(registry.list(kind)).toMatchObject([{ source: 'cloud', models: models.filter(m => m.kind === kind).map(m => m.id) }])
      }
    })
    expect(await ctx.llm.listModels('hua-cloud')).toEqual([])
    for (const kind of ['llm', 'image', 'video'] as const) registry.setSourceFor(kind, 'cloud')
    expect(await ctx.llm.listModels('hua-cloud')).toMatchObject([{ id: 'chat' }])
    await ctx.llm.prepareCall({ provider: 'hua-cloud', model: 'chat' })
    for (const model of [image, video]) {
      expect(ctx.generation.callers.resolve('hua-cloud', model)).toBeInstanceOf(generationCloud.CloudGatewayMediaCaller)
    }
    const pin = { accountId: 'account', environment: server.origin }
    const quote = registerQuote.mock.calls[0]?.[0]
    if (!quote) throw new Error('Missing cloud media quoter')
    const signal = new AbortController().signal
    await expect(quote({ kind: 'video', model: video, metrics: {}, direct: true }, signal))
      .resolves.toMatchObject({ direct: true, cloud: pin })
    const connection = registry.select({ kind: 'image', model: image, source: 'cloud' })
    const route = await ctx.generationRouteResolver.resolve(connection, newGenTaskId(), uuidv7(), new AbortController().signal, pin)
    expect(route.acceptsDownload?.('http://127.0.0.1:9000/output')).toBe(true)
    expect(route.acceptsDownload?.('http://127.0.0.1:9001/output')).toBe(false)
    await ctx.huaAccount.signOut()
    await vi.waitFor(() => { expect(registry.list().flatMap(item => item.models)).toEqual([]) })
    expect(await ctx.llm.listModels('hua-cloud')).toEqual([])
    expect(registry.sourceFor('image')).toBe('cloud')
    expect(() => registry.select({ kind: 'image', model: image, source: 'cloud' })).toThrow()
    expect(server.requests.some(path => path.includes('/pricing/'))).toBe(false)
  } finally {
    await ctx.fiber.dispose()
    await server.close()
    cleanup()
  }
})

it('syncs initial catalog, updates incrementally, surfaces offline error in huaEntitlements, and survives restart', async () => {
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
    HUA_AI_GATEWAY_BASE_URL: server.origin,
    HUA_ENTITLEMENT_PUBLIC_KEYS: JSON.stringify({ [server.origin]: [{ kid: entitlementKey.kid, x: entitlementKey.x }] }),
    HUA_CATALOG_PUBLIC_KEYS: JSON.stringify({ [server.origin]: [{ kid: catalogKey.kid, x: catalogKey.x }] }),
  }

  let closed = false
  try {
    // 1. First pull via full hua-base account + entitlement assembly.
    const { ctx: ctx1 } = await mountHuaBaseCloud(database, env)
    const catalog1 = ctx1.get('huaCatalog')!
    const remote1 = ctx1.get('huaEntitlements')!
    await vi.waitFor(() => { expect(catalog1.getState().cursor).toBe('4') })
    expect(catalog1.getEntry('models')?.data).toEqual({ models: [{ id: 'm1', name: 'M1', kind: 'llm' }] })
    expect(catalog1.getEntry('pricing')?.data).toEqual({ rules: [{ id: 'p1' }] })
    expect(catalog1.getEntry('prompts')?.data).toEqual({ packs: [{ key: 'base' }] })
    expect(catalog1.getEntry('templates')?.data).toEqual({ templates: [{ id: 't1' }] })
    expect(remote1.state().catalogStatus).toBeUndefined()
    expect(server.requests).toContain('GET /v1/catalog/latest?kinds=models%2Cpricing%2Cprompts%2Ctemplates&since=0')

    // 2. Incremental update: only models moves to version 5.
    server.requests.length = 0
    releases = [
      ...releases,
      makeRelease(server.origin, 'models', '5', { models: [{ id: 'm1', name: 'M1', kind: 'llm' }, { id: 'm2', name: 'M2', kind: 'image' }] }, catalogKey),
    ]
    const updated = await catalog1.sync(new AbortController().signal)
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
    const accountA = createFakeCloudAccess(async () => { throw new Error('Unexpected network request') })
    accountA.bind({ userId: 'user-a', accountId: 'acct-a', environment: server.origin })
    const cacheA = new entitlement.EntitlementCache({ db: database, account: accountA, keysFor: () => new Map() })
    cacheA.clear()
    const accountB = createFakeCloudAccess(async () => { throw new Error('Unexpected network request') })
    accountB.bind({ userId: 'user-b', accountId: 'acct-b', environment: server.origin })
    const cacheB = new entitlement.EntitlementCache({ db: database, account: accountB, keysFor: () => new Map() })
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
    const { ctx: ctx2 } = await mountHuaBaseCloud(reopened, env)
    try {
      const catalog2 = ctx2.get('huaCatalog')!
      const remote2 = ctx2.get('huaEntitlements')!
      await vi.waitFor(() => {
        expect(remote2.state().catalogStatus).toEqual({
          error: 'HUA_CATALOG_UNAVAILABLE',
          hasCachedContent: true,
        })
      })
      expect(catalog2.getState().cursor).toBe('5')
      expect(catalog2.getEntry('models')?.data).toEqual({ models: [{ id: 'm1', name: 'M1', kind: 'llm' }, { id: 'm2', name: 'M2', kind: 'image' }] })
      expect(catalog2.getEntry('pricing')?.data).toEqual({ rules: [{ id: 'p1' }] })
    } finally {
      await ctx2.fiber.dispose()
      reopened.close()
    }
  } finally {
    if (!closed) await server.close()
    cleanup()
  }
})

it('surfaces verification failures to huaEntitlements watch and clears the status after recovery', async () => {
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
  const { ctx } = await mountHuaBaseCloud(database, {
    HUA_CLOUD_ENVIRONMENT: 'development',
    HUA_ACCOUNT_API_BASE_URL: server.origin,
    HUA_AI_GATEWAY_BASE_URL: server.origin,
    HUA_ENTITLEMENT_PUBLIC_KEYS: '{}',
    HUA_CATALOG_PUBLIC_KEYS: JSON.stringify({ [server.origin]: [{ kid: catalogKey.kid, x: catalogKey.x }] }),
  })
  const watcher = new AbortController()
  const seen: Array<EntitlementView['catalogStatus']> = []
  const watchTask = (async () => {
    for await (const view of ctx.get('huaEntitlements')!.watch(watcher.signal)) {
      seen.push(view.catalogStatus)
    }
  })()

  try {
    const catalog = ctx.get('huaCatalog')!
    const remote = ctx.get('huaEntitlements')!
    await vi.waitFor(() => { expect(catalog.getState().cursor).toBe('1') })

    // Tampered artifact rejected, prior entry preserved, alert published to Client snapshot.
    tamper = true
    releases = [
      ...releases,
      makeRelease(server.origin, 'models', '2', { models: [{ id: 'good', name: 'Tampered', kind: 'llm' }] }, catalogKey),
    ]
    const afterTamper = await catalog.sync(new AbortController().signal)
    expect(afterTamper.error).toBe('HUA_CATALOG_INVALID')
    expect(afterTamper.cursor).toBe('1')
    expect(afterTamper.entries.models?.data).toEqual({ models: [{ id: 'good', name: 'Good', kind: 'llm' }] })
    await vi.waitFor(() => {
      expect(remote.state().catalogStatus).toEqual({ error: 'HUA_CATALOG_INVALID', hasCachedContent: true })
    })

    // Wrong signing key keeps the visible error and prior entry.
    tamper = false
    releases = [
      ...releases,
      makeRelease(server.origin, 'models', '3', { models: [{ id: 'wrong', name: 'Wrong', kind: 'llm' }] }, wrongKey),
    ]
    const afterWrongKey = await catalog.sync(new AbortController().signal)
    expect(afterWrongKey.error).toBe('HUA_CATALOG_INVALID')
    expect(afterWrongKey.cursor).toBe('1')

    // Valid release recovers and clears the visible alert.
    releases = [
      ...releases,
      makeRelease(server.origin, 'models', '4', { models: [{ id: 'recovered', name: 'OK', kind: 'llm' }] }, catalogKey),
    ]
    const recovered = await catalog.sync(new AbortController().signal)
    expect(recovered.error).toBeNull()
    expect(recovered.cursor).toBe('4')
    await vi.waitFor(() => { expect(remote.state().catalogStatus).toBeUndefined() })
    expect(seen).toContainEqual({ error: 'HUA_CATALOG_INVALID', hasCachedContent: true })
    expect(seen.at(-1)).toBeUndefined()
  } finally {
    watcher.abort()
    await watchTask.catch(() => {})
    await ctx.fiber.dispose()
    await server.close()
    cleanup()
  }
})

it('reports HUA_CATALOG_INVALID with built-in content when catalog public keys are missing', async () => {
  const { database, cleanup } = openTestDatabase()
  const fetchSpy = vi.spyOn(globalThis, 'fetch')
  const { ctx } = await mountHuaBaseCloud(database, {
    HUA_CLOUD_ENVIRONMENT: 'development',
    HUA_ACCOUNT_API_BASE_URL: 'http://127.0.0.1:3999',
    HUA_AI_GATEWAY_BASE_URL: 'http://127.0.0.1:3998',
    HUA_ENTITLEMENT_PUBLIC_KEYS: '{}',
    HUA_CATALOG_PUBLIC_KEYS: '{}',
  })
  try {
    await vi.waitFor(() => {
      expect(ctx.get('huaEntitlements')!.state().catalogStatus).toEqual({
        error: 'HUA_CATALOG_INVALID',
        hasCachedContent: false,
      })
    })
    expect(fetchSpy).not.toHaveBeenCalled()
  } finally {
    await ctx.fiber.dispose()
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

  const { ctx: ctxA } = await mountHuaBaseCloud(database, {
    HUA_CLOUD_ENVIRONMENT: 'development',
    HUA_ACCOUNT_API_BASE_URL: serverA.origin,
    HUA_AI_GATEWAY_BASE_URL: serverA.origin,
    HUA_ENTITLEMENT_PUBLIC_KEYS: '{}',
    HUA_CATALOG_PUBLIC_KEYS: JSON.stringify({ [serverA.origin]: [{ kid: keyA.kid, x: keyA.x }] }),
  })
  try {
    await vi.waitFor(() => { expect(ctxA.get('huaCatalog')!.getState().cursor).toBe('1') })
    await ctxA.fiber.dispose()

    const { ctx: ctxB } = await mountHuaBaseCloud(database, {
      HUA_CLOUD_ENVIRONMENT: 'development',
      HUA_ACCOUNT_API_BASE_URL: serverB.origin,
      HUA_AI_GATEWAY_BASE_URL: serverB.origin,
      HUA_ENTITLEMENT_PUBLIC_KEYS: '{}',
      HUA_CATALOG_PUBLIC_KEYS: JSON.stringify({ [serverB.origin]: [{ kid: keyB.kid, x: keyB.x }] }),
    })
    try {
      const catalogB = ctxB.get('huaCatalog')!
      await vi.waitFor(() => {
        expect(ctxB.get('huaEntitlements')!.state().catalogStatus).toEqual({
          error: 'HUA_CATALOG_INVALID',
          hasCachedContent: false,
        })
      })
      expect(catalogB.getState().cursor).toBe('0')
      expect(catalogB.getEntry('models')).toBeNull()
    } finally {
      await ctxB.fiber.dispose()
    }
  } finally {
    await serverA.close()
    await serverB.close()
    cleanup()
  }
})

it('handles packaged production env, inherited artifact origins, none, empty URL, defaults, and shared keys consistently', async () => {
  const { database, cleanup } = openTestDatabase()
  const resources = mkdtempSync(join(tmpdir(), 'hua-desktop-cloud-'))
  const entitlementKey = makeKeyPair('ent-1')
  const catalogKey = makeKeyPair('cat-1')
  const fetchSpy = vi.spyOn(globalThis, 'fetch')
  try {
    // 1. Packaged production ignores inherited dev and malformed HUA_CATALOG_ARTIFACT_ORIGINS.
    writeFileSync(join(resources, CLOUD_RESOURCE), JSON.stringify({
      schemaVersion: 1,
      environment: 'production',
      apiBaseUrl: 'https://api.example.test',
      gatewayBaseUrl: 'https://gw.example.test',
      downloadPageUrl: 'https://api.example.test/download',
      mediaOrigins: ['https://objects.example.test'],
      entitlementPublicKeys: [{ kid: entitlementKey.kid, x: entitlementKey.x }],
      catalogPublicKeys: [{ kid: catalogKey.kid, x: catalogKey.x }],
    }))
    const inheritedDevOrigins = { HUA_CATALOG_ARTIFACT_ORIGINS: '["https://dev.example.test"]' }
    const prodEnv = { ...inheritedDevOrigins, ...await packagedCloudEnvironment(resources) }
    expect(prodEnv.HUA_CATALOG_ARTIFACT_ORIGINS).toBe('[]')
    const prodConfigs = loadHuaBaseCloudConfigs(prodEnv)
    expect(prodConfigs.entitlementConfig.catalogArtifactOrigins).toEqual([])
    expect(prodConfigs.entitlementConfig.catalogApiBaseUrl).toBe('https://api.example.test')

    // Patch itself also skips parsing HUA_CATALOG_ARTIFACT_ORIGINS outside development.
    const directProdConfigs = loadHuaBaseCloudConfigs({
      HUA_CLOUD_ENVIRONMENT: 'production',
      HUA_ACCOUNT_API_BASE_URL: 'https://api.example.test',
      HUA_AI_GATEWAY_BASE_URL: 'https://gw.example.test',
      HUA_CATALOG_ARTIFACT_ORIGINS: '{invalid-json',
    })
    expect(directProdConfigs.entitlementConfig.catalogArtifactOrigins).toEqual([])

    // 2. HUA_CLOUD_ENVIRONMENT=none with invalid inherited artifact origins starts disconnected without SyntaxError.
    const noneMount = await mountHuaBaseCloud(database, {
      HUA_CLOUD_ENVIRONMENT: 'none',
      HUA_ACCOUNT_API_BASE_URL: 'http://127.0.0.1:9999',
      HUA_ENTITLEMENT_PUBLIC_KEYS: '{}',
      HUA_CATALOG_PUBLIC_KEYS: '{}',
      HUA_CATALOG_ARTIFACT_ORIGINS: '{invalid-json',
    })
    try {
      expect(noneMount.configs.entitlementConfig.catalogApiBaseUrl).toBe('')
      expect(noneMount.configs.entitlementConfig.catalogArtifactOrigins).toEqual([])
      expect(noneMount.ctx.get('huaAccount')!.state().phase).toBe('not-connected')
      expect(noneMount.ctx.get('huaCatalog')).toBeUndefined()
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      await noneMount.ctx.fiber.dispose()
    }

    // 3. Explicit empty HUA_ACCOUNT_API_BASE_URL with unset HUA_CLOUD_ENVIRONMENT puts both plugins in not-connected.
    const emptyUrlMount = await mountHuaBaseCloud(database, {
      HUA_ACCOUNT_API_BASE_URL: '',
      HUA_CATALOG_ARTIFACT_ORIGINS: '{invalid-json',
    })
    try {
      expect(emptyUrlMount.configs.accountConfig.cloudEnvironment).toBe('none')
      expect(emptyUrlMount.configs.entitlementConfig.catalogApiBaseUrl).toBe('')
      expect(emptyUrlMount.configs.entitlementConfig.catalogArtifactOrigins).toEqual([])
      expect(emptyUrlMount.ctx.get('huaAccount')!.state().phase).toBe('not-connected')
      expect(emptyUrlMount.ctx.get('huaCatalog')).toBeUndefined()
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      await emptyUrlMount.ctx.fiber.dispose()
    }

    // 4. Unset cloud env variables keep development defaults.
    const defaultConfigs = loadHuaBaseCloudConfigs({})
    expect(defaultConfigs.accountConfig.cloudEnvironment).toBe('development')
    expect(defaultConfigs.accountConfig.apiBaseUrl).toBe('http://127.0.0.1:3110')
    expect(defaultConfigs.accountConfig.gatewayBaseUrl).toBe('http://127.0.0.1:3120')
    expect(defaultConfigs.entitlementConfig.catalogApiBaseUrl).toBe('http://127.0.0.1:3110')
    expect(defaultConfigs.entitlementConfig.catalogArtifactOrigins).toEqual([])

    // 5. Shared public keys fail startup at both packaged main-process entry and plugin config entry.
    writeFileSync(join(resources, CLOUD_RESOURCE), JSON.stringify({
      schemaVersion: 1,
      environment: 'production',
      apiBaseUrl: 'https://api.example.test',
      gatewayBaseUrl: 'https://gw.example.test',
      downloadPageUrl: 'https://api.example.test/download',
      mediaOrigins: ['https://objects.example.test'],
      entitlementPublicKeys: [{ kid: 'e1', x: entitlementKey.x }],
      catalogPublicKeys: [{ kid: 'c1', x: entitlementKey.x }],
    }))
    await expect(packagedCloudEnvironment(resources)).rejects.toThrow(CloudKeyReuseError)

    const ctxShared = new Context()
    try {
      ctxShared.provide('huaDb', database)
      const sharedConfigs = loadHuaBaseCloudConfigs({
        HUA_CLOUD_ENVIRONMENT: 'development',
        HUA_ACCOUNT_API_BASE_URL: 'http://127.0.0.1:3110',
        HUA_ENTITLEMENT_PUBLIC_KEYS: JSON.stringify({ 'http://127.0.0.1:3110': [{ kid: 'e1', x: entitlementKey.x }] }),
        HUA_CATALOG_PUBLIC_KEYS: JSON.stringify({ 'http://127.0.0.1:3110': [{ kid: 'c1', x: entitlementKey.x }] }),
      })
      await expect(ctxShared.plugin(entitlement, sharedConfigs.entitlementConfig)).rejects.toThrow(/must differ/)
    } finally {
      await ctxShared.fiber.dispose()
    }
  } finally {
    rmSync(resources, { recursive: true, force: true })
    cleanup()
  }
})
