import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { uuidv7 } from '@hua/ids'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import type { PriceSpec } from '../src/contracts/billing.ts'
import { idempotencyKey, type Plan } from '../src/contracts/commerce.ts'
import {
  catalogQuery, clientQuery, platformSchemas as schemas,
  type CatalogManifest, type ClientRelease, type DomainEvent, type PromptResolver,
} from '../src/contracts/platform.ts'
import type { FakePricing } from './fake-pricing.ts'

export function failure(status: number, code = 'HUA_API_BAD_REQUEST') {
  return Response.json({ code, message: 'Request rejected', retryable: false }, { status })
}

type Payment = z.infer<typeof schemas.PaymentSync>
type Audit = { actor: string; operation: string; status: number; version?: string; fields?: string[] }
type AdminEnv = { Variables: { actorId: string } }
type Role = 'publisher' | 'finance' | 'operator'

export function createFakePlatform(now: Date, plans: Plan[], pricing: FakePricing) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const admin = new Hono<AdminEnv>()
  const audit: Audit[] = []
  const events: DomainEvent[] = []
  const payments = new Map<string, Payment>()
  const manifests = new Map<string, CatalogManifest>()
  const clients = new Map<string, ClientRelease>()
  const clientVersions = new Set<string>()
  const versions = new Map(plans.map(plan => ['products/' + plan.product_id, BigInt(plan.version)]))
  const operations = new Map<string, { request: string; result: object }>()
  const operators = new Map<string, { id: string; role: Role }>()
  const artifacts = new Map<string, { kind: CatalogManifest['kind'] | 'client'; bytes: Uint8Array }>()
  const prompts = new Map<string, { version: bigint; body: string; entitled: Set<string> }>()
  const resolver: PromptResolver = {
    async resolvePrompt(accountId, packKey, version) {
      const pack = prompts.get(packKey)
      if (pack?.version !== version || !pack.entitled.has(accountId)) throw new Error('Prompt unavailable')
      return pack.body
    },
  }
  let serial = 0n

  admin.use('*', async (c, next) => {
    const token = c.req.header('Authorization')?.match(/^Bearer (.+)$/)?.[1]
    const actor = token && operators.get(token)
    if (!actor) return failure(401, 'HUA_AUTH_TOKEN_INVALID')
    const operation = c.req.path
    const publish = operation === '/v1/admin/catalog/releases' || operation === '/v1/admin/client/releases'
    const required = publish ? 'publisher' : 'finance'
    if (actor.role !== 'operator' && actor.role !== required) {
      audit.push({ actor: actor.id, operation, status: 403 })
      return failure(403, 'HUA_ADMIN_FORBIDDEN')
    }
    c.set('actorId', actor.id)
    await next()
    const entry: Audit = { actor: actor.id, operation, status: c.res.status }
    if (c.res.ok) {
      const { version } = await c.res.clone().json() as { version?: string }
      if (version) entry.version = version
      if (c.req.method === 'PUT') entry.fields = Object.keys(await c.req.json())
    }
    audit.push(entry)
  })

  function configure<T extends { expected_version: string }>(
    resource: string, schema: z.ZodType<T>, apply: (id: string, data: T, version: string) => object,
  ) {
    admin.put('/' + resource + '/:id', async c => {
      const parsed = schema.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) return failure(400)
      const id = c.req.param('id')
      if (!id) return failure(400)
      const key = resource + '/' + id
      const current = versions.get(key) ?? 0n
      if (String(current) !== parsed.data.expected_version || current === 9223372036854775807n) {
        return failure(409, 'HUA_ADMIN_VERSION_CONFLICT')
      }
      const version = current + 1n
      const result = apply(id, parsed.data, String(version))
      if (result instanceof Response) return result
      versions.set(key, version)
      return Response.json(result)
    })
  }

  configure('products', schemas.PutProduct, (product_id, { product, enabled }, version) => {
    const index = plans.findIndex(plan => plan.product_id === product_id)
    if (index !== -1) plans.splice(index, 1)
    if (enabled) plans.push({ ...product, product_id, version })
    return { version }
  })
  configure('pricing-rules', schemas.PutPricingRule, (id, { rule }, version) => {
    const params = (spec: PriceSpec = {}) => Object.keys(spec).sort()
    const overlap = [...pricing.rules].some(([otherId, other]) =>
      otherId !== id && other.model === rule.model && other.provider === rule.provider &&
      other.task_kind === rule.task_kind && other.tier === rule.tier && other.metric === rule.metric &&
      (isDeepStrictEqual(other.spec, rule.spec) ||
        (other.spec && rule.spec && !isDeepStrictEqual(params(other.spec), params(rule.spec)))) &&
      (!other.ends_at || Date.parse(rule.starts_at) < Date.parse(other.ends_at)) &&
      (!rule.ends_at || Date.parse(other.starts_at) < Date.parse(rule.ends_at)))
    if (overlap) return failure(409, 'HUA_PRICING_CONFLICT')
    pricing.setRule(id, rule)
    return { version }
  })
  configure('payment-methods', schemas.PutPaymentMethod, (_id, { enabled, provider }, version) =>
    ({ version, enabled, provider }))

  function replay(c: Context<AdminEnv>, operation: string, data: object, execute: () => object | Response) {
    const key = idempotencyKey.safeParse(c.req.header('Idempotency-Key'))
    if (!key.success) return failure(400)
    const scope = JSON.stringify([c.var.actorId, operation, key.data])
    const request = JSON.stringify(data)
    const prior = operations.get(scope)
    if (prior) return prior.request === request ? Response.json(prior.result) : failure(409, 'HUA_ADMIN_KEY_CONFLICT')
    const result = execute()
    if (result instanceof Response) return result
    operations.set(scope, { request, result: structuredClone(result) })
    return Response.json(result)
  }

  admin.post('/payments/:id/sync', c => {
    const id = c.req.param('id')
    if (!z.uuid().safeParse(id).success) return failure(400)
    return replay(c, 'sync', { id }, () => payments.get(id) ?? failure(404, 'HUA_PAYMENT_NOT_FOUND'))
  })

  admin.post('/catalog/releases', async c => {
    const parsed = schemas.PublishCatalog.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return failure(400)
    return replay(c, 'catalog', parsed.data, () => {
      const { kind, artifact_ref } = parsed.data
      const artifact = artifacts.get(artifact_ref)
      if (artifact?.kind !== kind || !artifact.bytes.length) return failure(400)
      const version = String(++serial)
      const unsigned = {
        kind, version, url: 'https://cdn.example.test/catalog/' + version, length: String(artifact.bytes.length),
        sha256: createHash('sha256').update(artifact.bytes).digest('hex'), published_at: now.toISOString(), kid: 'fake-catalog',
      }
      const signature = sign(null, Buffer.from(JSON.stringify(unsigned)), privateKey).toString('base64url')
      const manifest = { ...unsigned, signature }
      manifests.set(kind, manifest)
      events.push({ type: 'catalog.published', event_id: uuidv7(), occurred_at: now.toISOString(), kind, version })
      return manifest
    })
  })

  function clientKey({ platform, arch, channel }: z.infer<typeof clientQuery>) {
    return JSON.stringify([platform, arch, channel])
  }

  admin.post('/client/releases', async c => {
    const parsed = schemas.PublishClient.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return failure(400)
    return replay(c, 'client', parsed.data, () => {
      const { artifact_ref, ...release } = parsed.data
      const artifact = artifacts.get(artifact_ref)
      if (artifact?.kind !== 'client' || !artifact.bytes.length) return failure(400)
      const key = clientKey(release)
      const identity = JSON.stringify([key, release.version])
      if (clientVersions.has(identity)) return failure(409, 'HUA_ADMIN_VERSION_CONFLICT')
      const unsigned = {
        ...release, url: 'https://cdn.example.test/client/' + uuidv7(), length: String(artifact.bytes.length),
        sha256: createHash('sha256').update(artifact.bytes).digest('hex'), published_at: now.toISOString(), kid: 'fake-catalog',
      }
      const signature = sign(null, Buffer.from(JSON.stringify(unsigned)), privateKey).toString('base64url')
      const result = { ...unsigned, signature }
      clientVersions.add(identity)
      clients.set(key, result)
      return result
    })
  })

  const catalog = new Hono()
  catalog.get('/catalog/latest', c => {
    const input = c.req.query()
    const parsed = catalogQuery.safeParse({ ...input, kinds: input.kinds?.split(',') })
    if (!parsed.success) return failure(400)
    const { kinds, since } = parsed.data
    const items = [...manifests.values()].filter(row => kinds.includes(row.kind) && BigInt(row.version) > BigInt(since))
    return c.json({ items })
  })
  catalog.get('/client/latest', c => {
    const parsed = clientQuery.safeParse(c.req.query())
    if (!parsed.success) return failure(400)
    const client = clients.get(clientKey(parsed.data))
    return client ? c.json(client) : failure(404, 'HUA_CLIENT_NOT_FOUND')
  })

  return { admin, catalog, operators, audit, events, artifacts, publicKey, payments, prompts, resolver }
}
