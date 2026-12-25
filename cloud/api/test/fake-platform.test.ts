import { verify } from 'node:crypto'
import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { accountSchemas } from '../src/contracts/account.ts'
import { billingSchemas } from '../src/contracts/billing.ts'
import { domainEvent, platformSchemas } from '../src/contracts/platform.ts'
import { clientHeaders, signIn } from './auth-contract.ts'
import { createFakeCloud } from './fake.ts'
import { image, media } from './ledger-contract.ts'

function setup(now?: Date) {
  const cloud = createFakeCloud(now)
  cloud.platform.operators.set('test', { id: 'operator-id', role: 'operator' })
  cloud.platform.operators.set('publisher', { id: 'publisher-id', role: 'publisher' })
  function admin(path: string, body?: object, key?: string, token = 'test') {
    return cloud.app.request('/v1/admin/' + path, {
      method: path === 'catalog/releases' || path === 'client/releases' || path.endsWith('/sync') ? 'POST' : 'PUT',
      headers: {
        Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
        ...(key && { 'Idempotency-Key': key }),
      },
      ...(body && { body: JSON.stringify(body) }),
    })
  }
  return { ...cloud, admin }
}

async function fundedAccount(now?: Date) {
  const { app, ledger, admin } = setup(now)
  const headers = { ...clientHeaders, Authorization: 'Bearer ' + (await signIn(app)).access_token }
  const get = async (path: string) => (await app.request('/v1/' + path, { headers })).json()
  const { account } = accountSchemas.CurrentAccount.parse(await get('me'))
  const source = { kind: 'top_up', orderId: uuidv7() } as const
  ledger.seedGrant(account.id, source, 100n)
  await ledger.grant(undefined, account.id, source)
  async function estimate(quantity: string) {
    const response = await app.request('/v1/pricing/estimate', {
      method: 'POST', headers, body: JSON.stringify({
        model: 'sample', task_kind: 'image', usage: [{ metric: 'images', quantity }],
      }),
    })
    return billingSchemas.Estimate.parse(await response.json())
  }
  return { app, ledger, admin, account, headers, get, estimate }
}

it('exposes read-only estimates and filters transactions on the authenticated ledger', async () => {
  const { app, ledger, admin, account, get, estimate } = await fundedAccount()
  const first = await estimate('70')
  expect(first.total).toBe('70')
  expect(await get('billing/overview')).toMatchObject({ balance: '100', held: '0' })
  const { holdId } = await ledger.reserve(undefined, account.id, media(), 1n, image, { images: 70n })
  const update = { expected_version: '0', rule: { ...ledger.pricing.rules.get('images'), model: 'sample', unit_price: '3' } }
  expect((await admin('pricing-rules/custom', update)).status).toBe(200)
  expect((await admin('pricing-rules/custom', update)).status).toBe(409)
  expect((await admin('pricing-rules/duplicate', update)).status).toBe(409)
  expect((await estimate('70')).total).toBe('210')
  await expect(ledger.reserve(undefined, account.id, media(), 1n, { ...image, priceVersion: 1n }, { images: 1n })).rejects.toThrow()
  await ledger.settle(undefined, holdId, { images: 45n }, 'receipt')
  expect(billingSchemas.BillingOverview.parse(await get('billing/overview')).available).toBe('55')
  const rows = billingSchemas.BillingTransactions.parse(await get('billing/transactions?model=sample&type=settle'))
  expect(rows.items).toHaveLength(1)
  expect(rows.items[0]?.delta).toBe('-45')
  expect((await app.request('/v1/billing/overview', { headers: clientHeaders })).status).toBe(401)
})

it('requires a fresh estimate at scheduled price changes and preserves existing holds', async () => {
  const now = new Date('2026-12-20T00:00:00.000Z')
  const { ledger, admin, account, estimate } = await fundedAccount(now)
  const starts_at = '2026-12-20T00:00:10.000Z'
  const ends_at = '2026-12-20T00:00:20.000Z'
  const rule = { ...ledger.pricing.rules.get('images'), model: 'sample', unit_price: '3', starts_at, ends_at }
  expect((await admin('pricing-rules/scheduled', { expected_version: '0', rule })).status).toBe(200)
  const reserve = (ref: ReturnType<typeof media>, version: string) =>
    ledger.reserve(undefined, account.id, ref, 1n, { ...image, priceVersion: BigInt(version) }, { images: 10n })
  const first = await estimate('10')
  expect(first.total).toBe('10')
  const original = media()
  const hold = await reserve(original, first.price_version)
  expect(hold.H).toBe(10n)
  const before = ledger.overview(account.id)
  const events = structuredClone(ledger.events)

  now.setTime(Date.parse(starts_at))
  const next = media()
  await expect(reserve(next, first.price_version)).rejects.toThrow('Stale price')
  expect(first.expires_at).toBe(starts_at)
  expect(await ledger.lookup(account.id, next)).toBeNull()
  expect(await reserve(original, first.price_version)).toEqual(hold)
  expect(ledger.overview(account.id)).toEqual(before)
  expect(ledger.events).toEqual(events)

  const updated = await estimate('10')
  expect(updated).toMatchObject({ total: '30', expires_at: ends_at })
  expect(updated.price_version).not.toBe(first.price_version)
  expect((await reserve(next, updated.price_version)).H).toBe(30n)
  expect(await ledger.settle(undefined, hold.holdId, { images: 10n }, 'receipt')).toMatchObject({ C: 10n })
  expect(ledger.overview(account.id)).toMatchObject({ balance: '90', held: '30', available: '60' })

  now.setTime(Date.parse(ends_at))
  await expect(reserve(media(), updated.price_version)).rejects.toThrow('Stale price')
  const fallback = await estimate('10')
  expect(fallback.total).toBe('10')
  expect(fallback.price_version).not.toBe(first.price_version)
})

it('scopes retries by operation and actor, publishes signed latest versions and excludes private prompts', async () => {
  const { app, platform, admin } = setup()
  const { artifacts, prompts, resolver, events, publicKey } = platform
  artifacts.set('basic', { kind: 'prompts', bytes: Buffer.from('abc') })
  artifacts.set('prices', { kind: 'pricing', bytes: Buffer.from('123') })
  const publish = (key?: string, artifact_ref = 'basic', kind = 'prompts', actor = 'test') =>
    admin('catalog/releases', { kind, artifact_ref }, key, actor)
  const latest = async (since: string) => {
    const response = await app.request('/v1/catalog/latest?kinds=prompts,pricing&since=' + since, { headers: clientHeaders })
    return platformSchemas.Catalog.parse(await response.json()).items
  }
  prompts.set('private', { version: 1n, body: 'restricted', entitled: new Set(['subscriber']) })
  expect(await resolver.resolvePrompt('subscriber', 'private', 1n)).toBe('restricted')
  prompts.get('private')!.entitled.clear()
  await expect(resolver.resolvePrompt('subscriber', 'private', 1n)).rejects.toThrow()
  const rejected = await publish('a', 'private')
  expect(rejected.status).toBe(400)
  expect(await rejected.text()).not.toContain('restricted')
  expect((await publish()).status).toBe(400)
  const first = platformSchemas.CatalogManifest.parse(await (await publish('a')).json())
  const { signature, ...unsigned } = first
  expect(first.sha256).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
  expect(verify(null, Buffer.from(JSON.stringify(unsigned)), publicKey, Buffer.from(signature, 'base64url'))).toBe(true)
  expect((await publish('a', 'prices', 'pricing')).status).toBe(409)
  expect((await publish('a', 'prices', 'pricing', 'publisher')).status).toBe(200)
  const next = platformSchemas.CatalogManifest.parse(await (await publish('b')).json())
  expect(next.version).toBe('3')
  expect(await (await publish('a')).json()).toEqual(first)
  expect(await latest('2')).toEqual([next])
  expect(await latest('3')).toEqual([])
  expect(events.map(event => domainEvent.parse(event))).toHaveLength(3)
  expect(JSON.stringify(platform.audit)).not.toContain('restricted')

  artifacts.set('build', { kind: 'client', bytes: Buffer.from('binary') })
  const client = {
    artifact_ref: 'build', version: '1.2', minimum_version: '1.1', notes: 'Update',
    platform: 'linux', arch: 'x64', channel: 'stable', mandatory: true,
  }
  const release = platformSchemas.ClientRelease.parse(await (await admin('client/releases', client, 'a')).json())
  const { signature: clientSignature, ...policy } = release
  expect(verify(null, Buffer.from(JSON.stringify(policy)), publicKey, Buffer.from(clientSignature, 'base64url'))).toBe(true)
  expect(await (await admin('client/releases', client, 'a')).json()).toEqual(release)
  expect((await admin('client/releases', client, 'b')).status).toBe(409)
  const response = await app.request('/v1/client/latest?platform=linux&arch=x64&channel=stable', { headers: clientHeaders })
  expect(await response.json()).toEqual(release)
})

it('checks roles and configuration versions, redacts key references and replays the original payment status', async () => {
  const { admin, platform } = setup()
  const body = { enabled: true, expected_version: '0', key_ref: 'secret-ref', merchant_id: 'merchant', provider: 'alipay' }
  const path = 'payment-methods/demo'
  expect((await admin(path, body, undefined, 'invalid')).status).toBe(401)
  expect((await admin(path, body, undefined, 'publisher')).status).toBe(403)
  const result = await admin(path, body)
  expect(await result.json()).toEqual({ enabled: true, provider: 'alipay', version: '1' })
  expect((await admin(path, body)).status).toBe(409)
  expect((await admin('payment-methods/releases', body, undefined, 'publisher')).status).toBe(403)
  expect(JSON.stringify(platform.audit)).not.toContain('secret-ref')
  expect(platform.audit.map(entry => entry.status)).toEqual([403, 200, 409, 403])
  const product = { kind: 'credit_top_up', credits: '10', price_minor: '5', currency: 'CNY', method_ids: ['alipay'] }
  const put = () => admin('products/demo', { expected_version: '0', product, enabled: true })
  expect((await put()).status).toBe(200)
  expect((await put()).status).toBe(409)
  const payment_id = uuidv7()
  const payment = { payment_id, order_id: uuidv7(), status: 'unpaid' } as const
  platform.payments.set(payment_id, payment)
  const sync = (id: string) => admin('payments/' + id + '/sync', undefined, 'retry')
  expect(await (await sync(payment_id)).json()).toEqual(payment)
  platform.payments.set(payment_id, { ...payment, status: 'paid' })
  expect(await (await sync(payment_id)).json()).toEqual(payment)
  expect((await sync(uuidv7())).status).toBe(409)
})

it('configures and estimates one price per specification over HTTP', async () => {
  const { ledger, admin, app, headers } = await fundedAccount()
  const rule = { ...ledger.pricing.rules.get('images'), model: 'sample' }
  const put = (id: string, spec: object, unit_price: string) =>
    admin('pricing-rules/' + id, { expected_version: '0', rule: { ...rule, spec, unit_price } })
  expect((await put('low', { quality: 'low' }, '2')).status).toBe(200)
  expect((await put('high', { quality: 'high' }, '7')).status).toBe(200)
  expect((await put('same', { quality: 'high' }, '8')).status).toBe(409)
  expect((await put('mixed', { size: '4K' }, '8')).status).toBe(409)
  expect((await put('empty', {}, '8')).status).toBe(400)
  const estimate = (spec?: object) => app.request('/v1/pricing/estimate', {
    method: 'POST', headers,
    body: JSON.stringify({ model: 'sample', task_kind: 'image', usage: [{ metric: 'images', quantity: '10' }], spec }),
  })
  expect(await (await estimate({ quality: 'low' })).json()).toMatchObject({ total: '20', spec: { quality: 'low' } })
  expect(await (await estimate({ quality: 'high' })).json()).toMatchObject({ total: '70', spec: { quality: 'high' } })
  for (const spec of [undefined, { quality: 'medium' }]) {
    const response = await estimate(spec)
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({ code: 'HUA_PRICING_MISSING' })
  }
})
