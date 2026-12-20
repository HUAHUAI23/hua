import { verify } from 'node:crypto'
import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { accountSchemas } from '../src/contracts/account.ts'
import { billingSchemas } from '../src/contracts/billing.ts'
import { domainEvent, platformSchemas } from '../src/contracts/platform.ts'
import { clientHeaders, signIn } from './auth-contract.ts'
import { createFakeCloud } from './fake.ts'
import { image, media } from './ledger-contract.ts'

function setup() {
  const cloud = createFakeCloud()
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

it('exposes read-only estimates and filters transactions on the authenticated ledger', async () => {
  const { app, ledger, admin } = setup()
  const headers = { ...clientHeaders, Authorization: 'Bearer ' + (await signIn(app)).access_token }
  const get = async (path: string) => (await app.request('/v1/' + path, { headers })).json()
  const { account } = accountSchemas.CurrentAccount.parse(await get('me'))
  const source = { kind: 'top_up', orderId: uuidv7() } as const
  ledger.seedGrant(account.id, source, 100n)
  await ledger.grant(undefined, account.id, source)
  const estimate = () => app.request('/v1/pricing/estimate', {
    method: 'POST', headers, body: JSON.stringify({
      model: 'sample', task_kind: 'image', usage: [{ metric: 'images', quantity: '70' }],
    }),
  })
  const first = billingSchemas.Estimate.parse(await (await estimate()).json())
  expect(first.total).toBe('70')
  expect(await get('billing/overview')).toMatchObject({ balance: '100', held: '0' })
  const { holdId } = await ledger.reserve(undefined, account.id, media(), 1n, image, { images: 70n })
  const update = { expected_version: '0', rule: { ...ledger.pricing.rules.get('images'), model: 'sample', unit_price: '3' } }
  expect((await admin('pricing-rules/custom', update)).status).toBe(200)
  expect((await admin('pricing-rules/custom', update)).status).toBe(409)
  expect((await admin('pricing-rules/duplicate', update)).status).toBe(409)
  expect(billingSchemas.Estimate.parse(await (await estimate()).json()).total).toBe('210')
  await expect(ledger.reserve(undefined, account.id, media(), 1n, image, { images: 1n })).rejects.toThrow()
  await ledger.settle(undefined, holdId, { images: 45n }, 'receipt')
  expect(billingSchemas.BillingOverview.parse(await get('billing/overview')).available).toBe('55')
  const rows = billingSchemas.BillingTransactions.parse(await get('billing/transactions?model=sample&type=settle'))
  expect(rows.items).toHaveLength(1)
  expect(rows.items[0]?.delta).toBe('-45')
  expect((await app.request('/v1/billing/overview', { headers: clientHeaders })).status).toBe(401)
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
  const product = { kind: 'credit_top_up', credits: '10', price_minor: '5', currency: 'CNY', method_ids: ['demo'] }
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
