import { Context } from '@deepseek-ai/cordis'
import { OrderIdSchema } from '@hua/contracts'
import { openTestDatabase } from '@hua/db'
import { newOrderId, uuidv7 } from '@hua/ids'
import { createFakeRestartGuard } from '@hua/restart-guard'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as entitlement from '../src/index.ts'
import { EntitlementsRemoteController } from '../src/controller.ts'
import { createFakeAccount, jsonResponse } from './account-fixture.ts'
import { createCommerceServer, failure, ORDER_TTL_MS, QR_CONTENT, wirePlan } from './commerce-server.ts'
import { iat, identity, keys } from './tokens.ts'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

async function setup(options: { orderPollIntervalMs?: number; orderPollTailMs?: number; maxRetryBackoffMs?: number } = {}) {
  const { database, cleanup } = openTestDatabase()
  const ctx = new Context()
  ctx.provide('huaDb', database)
  ctx.provide('restartGuard', createFakeRestartGuard())
  await ctx.plugin(entitlement)
  const clock = { now: iat * 1000 }
  const server = createCommerceServer(() => clock.now)
  const fake = createFakeAccount(op => server.respond(op))
  const service = new entitlement.CloudEntitlements(ctx, {
    db: database,
    account: fake.account,
    keysFor: () => keys,
    now: () => clock.now,
    orderPollIntervalMs: options.orderPollIntervalMs ?? 5,
    ...(options.maxRetryBackoffMs === undefined ? {} : { maxRetryBackoffMs: options.maxRetryBackoffMs }),
    ...(options.orderPollTailMs === undefined ? {} : { orderPollTailMs: options.orderPollTailMs }),
  })
  const billing: entitlement.CloudBillingChangedEvent[] = []
  ctx.on('hua/cloud/billing-changed', event => { billing.push(event) })
  const published: entitlement.EntitlementView[] = []
  ctx.on('hua/entitlement/changed', view => { published.push(view) })
  let disposed = false
  const dispose = async () => {
    if (disposed) return
    disposed = true
    await ctx.fiber.dispose()
    cleanup()
  }
  cleanups.push(dispose)
  return { ctx, clock, server, fake, service, database, billing, published, dispose }
}

/** 登录并等首次权益与余额刷新结束。 */
async function signedIn(options: Parameters<typeof setup>[0] = {}) {
  const env = await setup(options)
  env.fake.signIn()
  await vi.waitFor(() => {
    expect(env.service.getState()).toMatchObject({ state: 'valid', refreshing: false, balanceStale: false })
  })
  return env
}

const signal = new AbortController().signal

async function placePreviousOrder(server: ReturnType<typeof createCommerceServer>) {
  const response = await server.respond({
    name: 'createOrder', idempotencyKey: uuidv7(), body: { product_id: 'pro-monthly', product_version: '1', method_id: 'alipay' },
  })
  return OrderIdSchema.parse((await response.json() as { order_id: string }).order_id)
}

function createIntent(overrides: Partial<Extract<Parameters<entitlement.Entitlements['order']>[0], { kind: 'create' }>> = {}) {
  return {
    kind: 'create' as const,
    idempotencyKey: uuidv7(),
    productId: 'pro-monthly',
    productVersion: '1',
    currency: 'CNY' as const,
    expectedAmountMinor: '3900',
    methodId: 'wechat' as const,
    ...overrides,
  }
}

const contractSubjects: [string, () => Promise<entitlement.Entitlements>][] = [
  ['FakeEntitlements', async () => new entitlement.FakeEntitlements({ signedIn: true })],
  ['CloudEntitlements', async () => (await signedIn({ orderPollIntervalMs: 60_000 })).service],
]

describe.each(contractSubjects)('order contract: %s', (_name, subject) => {
  it('replays the same key, rejects changed parameters and keeps the QR out of order views', async () => {
    const service = await subject()
    const intent = createIntent()
    const created = await service.order(intent, signal)
    expect(created.product).toEqual({ kind: 'membership', tier: 'pro', periodMonths: 1 })
    expect(await service.order(intent, signal)).toEqual(created)
    await expect(service.order({ ...intent, methodId: 'alipay' }, signal))
      .rejects.toMatchObject({ code: 'HUA_ORDER_KEY_CONFLICT', status: 409 })

    const checkout = await service.checkout(created.orderId, signal)
    expect(checkout.qr?.kind).toBe('qr')
    expect(await service.checkout(created.orderId, signal)).toEqual(checkout)
    const listed = await service.orders({}, signal)
    expect(listed.items.map(item => item.orderId)).toEqual([created.orderId])
    expect(JSON.stringify([created, listed, checkout.order])).not.toContain(checkout.qr?.content)

    expect((await service.orders({ orderId: created.orderId }, signal)).items).toEqual([checkout.order])
    expect((await service.orders({ orderId: created.orderId, status: 'paid' }, signal)).items).toEqual([])
    expect((await service.orders({ orderId: newOrderId() }, signal)).items).toEqual([])

    const cancelled = await service.order({ kind: 'cancel', idempotencyKey: uuidv7(), orderId: created.orderId }, signal)
    expect(cancelled).toMatchObject({ status: 'cancel_requested', checkoutAvailable: false })
    expect((await service.checkout(created.orderId, signal)).qr).toBeNull()

    const stream = service.watchOrders(signal)[Symbol.asyncIterator]()
    expect((await stream.next()).value).toEqual([cancelled])
    await stream.return?.()
  })
})

describe('CloudEntitlements orders', () => {
  it.each(['list', 'detail'])('blocks on first %s read of an unpaid order without polling', async source => {
    const { ctx, service, server, clock } = await signedIn()
    vi.useFakeTimers()
    const orderId = await placePreviousOrder(server)
    const row = server.orders.get(orderId)!
    const until = clock.now + 500
    if (source === 'list') row.expires_at = new Date(until).toISOString()
    else row.checkout!.expires_at = new Date(until).toISOString()

    await service.orders(source === 'list' ? {} : { orderId }, signal)
    clock.now = until - 1
    await vi.advanceTimersByTimeAsync(499)
    expect(server.count('getOrder')).toBe(source === 'list' ? 0 : 1)
    expect(ctx.restartGuard.inspect()).toEqual([{ kind: 'payment', count: 1, until }])
    clock.now = until
    expect(ctx.restartGuard.inspect()).toEqual([])
  })

  it('blocks during requests and cancellation, releasing at QR expiry or cancellation', async () => {
    const { ctx, service, server, clock } = await signedIn({ orderPollIntervalMs: 60_000 })
    const inspect = () => ctx.restartGuard.inspect()
    const pending = service.order(createIntent(), signal)
    expect(inspect()).toEqual([{ kind: 'payment', count: 1 }])
    const { orderId } = await pending
    const row = server.orders.get(orderId)!
    const until = clock.now + 500
    row.checkout!.expires_at = new Date(until).toISOString()
    await service.checkout(orderId, signal)
    expect(inspect()).toEqual([{ kind: 'payment', count: 1, until }])
    clock.now = until
    expect(inspect()).toEqual([])
    const cancel = service.order({ kind: 'cancel', idempotencyKey: uuidv7(), orderId }, signal)
    expect(inspect()).toEqual([{ kind: 'payment', count: 1 }])
    await cancel
    clock.now += 600_000
    expect(inspect()).toEqual([{ kind: 'payment', count: 1 }])
    row.status = 'cancelled'
    await service.orders({ orderId }, signal)
    expect(inspect()).toEqual([])
  })

  it.each(['grant', 'timeout'])('releases a paid order on %s without extending the deadline', async outcome => {
    const { ctx, service, server, clock } = await signedIn({ orderPollIntervalMs: 60_000 })
    const { orderId } = await service.order(createIntent(), signal)
    Object.assign(server.orders.get(orderId)!, { status: 'paid', payment_status: 'paid' })
    await service.orders({ orderId }, signal)
    const until = clock.now + 600_000
    clock.now = until - 1
    await service.orders({ orderId }, signal)
    expect(ctx.restartGuard.inspect()).toEqual([{ kind: 'payment', count: 1, until }])
    if (outcome === 'grant') {
      server.grant(orderId)
      await service.orders({ orderId }, signal)
    } else clock.now = until
    expect(ctx.restartGuard.inspect()).toEqual([])
  })

  it('resends the original key and body after a lost reply and creates one order', async () => {
    const env = await signedIn()
    const intent = createIntent()
    env.server.loseNextReply()
    await expect(env.service.order(intent, signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_UNAVAILABLE' })

    const order = await env.service.order(intent, signal)
    const sent = env.server.calls.filter(op => op.name === 'createOrder')
    expect(sent).toHaveLength(2)
    expect(sent[1]).toEqual(sent[0])
    expect([...env.server.orders.keys()]).toEqual([order.orderId])

    await expect(env.service.order({ ...intent, productId: 'other' }, signal))
      .rejects.toMatchObject({ code: 'HUA_ORDER_KEY_CONFLICT' })
    expect(env.server.count('createOrder')).toBe(2)
  })

  it('reads the order named by a 202 receipt', async () => {
    const env = await signedIn()
    env.server.setProcessing(true)
    const order = await env.service.order(createIntent(), signal)
    expect(order.status).toBe('pending')
    expect(env.server.calls.at(-1)).toMatchObject({ name: 'getOrder', orderId: order.orderId })
  })

  it('refuses an amount the user did not confirm, at order time and at checkout', async () => {
    const env = await signedIn()
    await expect(env.service.order(createIntent({ expectedAmountMinor: '100' }), signal))
      .rejects.toMatchObject({ code: 'HUA_PRICING_CHANGED' })
    const [orderId] = env.server.orders.keys()
    await expect(env.service.checkout(OrderIdSchema.parse(orderId), signal))
      .rejects.toMatchObject({ code: 'HUA_PRICING_CHANGED' })
  })

  it('polls the displayed order and refreshes entitlement and balance once it is granted', async () => {
    const env = await signedIn()
    const order = await env.service.order(createIntent(), signal)
    expect(env.server.count('getOrder')).toBe(0)
    const checkout = await env.service.checkout(order.orderId, signal)
    expect(checkout.qr?.content).toBe(QR_CONTENT)
    await vi.waitFor(() => { expect(env.server.count('getOrder')).toBeGreaterThan(2) })
    expect(env.server.count('getEntitlements')).toBe(1)
    expect(env.billing).toEqual([])

    env.server.grant(order.orderId)
    await vi.waitFor(() => {
      expect(env.server.count('getEntitlements')).toBe(2)
      expect(env.server.count('getBillingOverview')).toBe(2)
      expect(env.service.getState().refreshing).toBe(false)
    })
    expect(env.billing).toEqual([{ operation: 'order', reference: order.orderId, status: 'granted' }])

    const polls = env.server.count('getOrder')
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(env.server.count('getOrder')).toBe(polls)
    // 再次读到已发放的订单不重复刷新。
    await env.service.checkout(order.orderId, signal)
    expect(env.server.count('getEntitlements')).toBe(2)
    const stored = env.database.read(session => session.all('SELECT payload FROM cloud_cache'))
    expect(JSON.stringify([stored, env.published, env.billing])).not.toContain('weixin')
  })

  it('reads again when the grant lands while a refresh is already in flight', async () => {
    const env = await signedIn()
    const order = await env.service.order(createIntent(), signal)
    const held = Promise.withResolvers<Response>()
    let hold = true
    env.server.hooks.before = op => {
      if (op.name !== 'getEntitlements' || !hold) return undefined
      hold = false
      return held.promise
    }
    const refreshing = env.service.refresh(signal)
    env.server.grant(order.orderId)
    await env.service.orders({ orderId: order.orderId }, signal)
    expect(env.server.count('getEntitlements')).toBe(2)
    held.resolve(failure(400, 'HUA_API_BAD_REQUEST'))
    await refreshing
    await vi.waitFor(() => { expect(env.server.count('getEntitlements')).toBe(3) })
  })

  it('honors Retry-After while polling and stops on rejection, deadline, sign-out and unload', async () => {
    const env = await signedIn({ orderPollIntervalMs: 1_000, orderPollTailMs: 1_000 })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const advance = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms)
      await new Promise(resolve => { setImmediate(resolve) })
    }
    const display = async () => {
      const order = await env.service.order(createIntent(), signal)
      await env.service.checkout(order.orderId, signal)
      return env.server.count('getOrder')
    }

    let reads = await display()
    env.server.hooks.before = op => op.name === 'getOrder' ? failure(429, 'HUA_API_RATE_LIMITED', { 'retry-after': '5' }) : undefined
    await advance(1_000)
    expect(env.server.count('getOrder')).toBe(reads + 1)
    await advance(4_999)
    expect(env.server.count('getOrder')).toBe(reads + 1)
    env.server.hooks.before = op => op.name === 'getOrder' ? failure(404, 'HUA_ORDER_NOT_FOUND') : undefined
    await advance(1)
    await advance(10_000)
    expect(env.server.count('getOrder')).toBe(reads + 2)

    env.server.hooks.before = () => undefined
    reads = await display()
    env.clock.now += ORDER_TTL_MS + 1_000
    await advance(10_000)
    expect(env.server.count('getOrder')).toBe(reads)

    reads = await display()
    env.fake.signOut()
    await advance(10_000)
    expect(env.server.count('getOrder')).toBe(reads)

    // 账号快照处理到之前就建单扫码，查单不会被随后的快照清掉。
    env.fake.signIn()
    reads = await display()
    await advance(1_000)
    expect(env.server.count('getOrder')).toBe(reads + 1)
    await env.dispose()
    await advance(10_000)
    expect(env.server.count('getOrder')).toBe(reads + 1)
  })

  it.each(['cancelled', 'granted'] as const)('keeps asking after a cancellation until the order is %s', async outcome => {
    const env = await signedIn({ orderPollIntervalMs: 1_000, orderPollTailMs: 1_000, maxRetryBackoffMs: 60_000 })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const advance = async (ms: number) => {
      env.clock.now += ms
      await vi.advanceTimersByTimeAsync(ms)
      await new Promise(resolve => { setImmediate(resolve) })
    }
    const { orderId } = await env.service.order(createIntent(), signal)
    const stream = env.service.watchOrders(signal)[Symbol.asyncIterator]()
    expect((await stream.next()).value).toMatchObject([{ orderId, status: 'pending' }])
    await env.service.order({ kind: 'cancel', idempotencyKey: uuidv7(), orderId }, signal)
    expect((await stream.next()).value).toMatchObject([{ orderId, status: 'cancel_requested' }])

    for (let second = 0; second < 10; second++) await advance(1_000)
    expect(env.server.count('getOrder')).toBe(10)
    // 远超未付款订单的查单时限后仍在查，只是放慢。
    for (let minute = 0; minute < 60; minute++) await advance(60_000)
    const reads = env.server.count('getOrder')
    expect(reads).toBeGreaterThan(40)
    expect(reads).toBeLessThan(100)

    if (outcome === 'granted') env.server.grant(orderId)
    else env.server.confirmCancel(orderId)
    await advance(60_000)
    expect((await stream.next()).value).toMatchObject([
      outcome === 'granted' ? { orderId, status: 'paid', grantStatus: 'granted' } : { orderId, status: 'cancelled' },
    ])
    expect(env.billing).toHaveLength(outcome === 'granted' ? 1 : 0)
    const settled = env.server.count('getOrder')
    await advance(600_000)
    expect(env.server.count('getOrder')).toBe(settled)
    await stream.return?.()
  })

  it.each(['cancelled', 'granted'] as const)('ignores a late pending poll and finds %s after waking past the deadline', async outcome => {
    const env = await signedIn({ orderPollIntervalMs: 1_000, orderPollTailMs: 1_000 })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { orderId, expiresAt } = await env.service.order(createIntent(), signal)
    await env.service.checkout(orderId, signal)
    const pending = jsonResponse(env.server.orders.get(orderId))
    const held = Promise.withResolvers<Response>()
    env.server.hooks.before = op => op.name === 'getOrder' ? held.promise : undefined
    await vi.advanceTimersByTimeAsync(1_000)
    expect(env.server.count('getOrder')).toBe(2)
    const cancelling = await env.service.order({ kind: 'cancel', idempotencyKey: uuidv7(), orderId }, signal)
    env.server.hooks.before = () => undefined
    held.resolve(pending)
    await vi.advanceTimersByTimeAsync(0)
    const stream = env.service.watchOrders(signal)[Symbol.asyncIterator]()
    expect((await stream.next()).value).toEqual([cancelling])

    env.clock.now = expiresAt + 1_001
    if (outcome === 'granted') env.server.grant(orderId)
    else env.server.confirmCancel(orderId)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(env.server.count('getOrder')).toBe(3)
    expect((await stream.next()).value).toMatchObject([
      outcome === 'granted' ? { status: 'paid', grantStatus: 'granted' } : { status: 'cancelled' },
    ])
    await stream.return?.()
    expect(env.billing).toEqual(outcome === 'granted' ? [{ operation: 'order', reference: orderId, status: 'granted' }] : [])
    expect(env.server.count('getEntitlements')).toBe(outcome === 'granted' ? 2 : 1)
    expect(env.server.count('getBillingOverview')).toBe(outcome === 'granted' ? 2 : 1)
  })

  it('withholds a checkout code that arrives after cancellation', async () => {
    const env = await signedIn({ orderPollIntervalMs: 60_000 })
    const { orderId } = await env.service.order(createIntent(), signal)
    const pending = jsonResponse(env.server.orders.get(orderId))
    const held = Promise.withResolvers<Response>()
    env.server.hooks.before = op => op.name === 'getOrder' ? held.promise : undefined
    const checkout = env.service.checkout(orderId, signal)
    const cancelling = await env.service.order({ kind: 'cancel', idempotencyKey: uuidv7(), orderId }, signal)
    held.resolve(pending)
    expect(await checkout).toEqual({ order: cancelling, qr: null })
  })

  it('resumes unconfirmed orders found in the list and leaves the others alone', async () => {
    const env = await signedIn()
    // 上次运行时下的单：一单已付款待发放，一单待付，一单使用不认识的支付方式。
    const place = () => placePreviousOrder(env.server)
    const [paid, unpaid, foreign] = [await place(), await place(), await place()]
    Object.assign(env.server.orders.get(paid)!, { status: 'paid', payment_status: 'paid' })
    Object.assign(env.server.orders.get(foreign)!, { method_id: 'unionpay' })

    const page = await env.service.orders({}, signal)
    expect(page.items.map(item => item.methodId)).toEqual(['unknown', 'alipay', 'alipay'])
    await vi.waitFor(() => { expect(env.server.count('getOrder')).toBeGreaterThan(2) })
    expect(env.server.calls.filter(op => op.name === 'getOrder' && op.orderId !== paid)).toEqual([])
    env.server.grant(paid)
    await vi.waitFor(() => { expect(env.billing).toEqual([{ operation: 'order', reference: paid, status: 'granted' }]) })
    expect(env.server.orders.get(unpaid)?.status).toBe('pending')

    const stream = env.service.watchOrders(signal)[Symbol.asyncIterator]()
    expect((await stream.next()).value).toMatchObject([{ orderId: paid, grantStatus: 'granted' }])
    env.fake.signOut()
    expect((await stream.next()).value).toEqual([])
    await stream.return?.()
  })

  it('gives the Client a drawable QR code without the payment link, and every page of plans', async () => {
    const env = await signedIn()
    const controller = new EntitlementsRemoteController(env.ctx, env.service)
    const order = await controller.order(createIntent(), signal)
    const checkout = await controller.checkout({ orderId: order.orderId }, signal)
    expect(checkout.qr).toMatchObject({ expiresAt: env.clock.now + ORDER_TTL_MS })
    expect(checkout.qr?.size).toBeGreaterThan(20)
    expect(checkout.qr?.path).toMatch(/^(M\d+ \d+h1v1h-1z)+$/)
    expect(JSON.stringify([order, checkout, await controller.orders({}, signal)])).not.toContain('weixin')

    env.server.hooks.before = op => op.name === 'listPlans' && op.cursor === undefined
      ? jsonResponse({ items: [{ ...wirePlan, product_id: 'first' }], next_cursor: 'more', renewable_product_ids: ['first'] })
      : undefined
    const offers = await controller.offers(signal)
    expect(offers.items.map(item => item.productId)).toEqual(['first', 'pro-monthly'])
    expect(offers).toMatchObject({ nextCursor: null, membership: { tier: 'pro' }, renewableProductIds: ['first'] })
  })

  it('serves public prices without sign-in and membership once signed in', async () => {
    const env = await setup()
    env.server.plans.push({ ...wirePlan, kind: 'gift_card', product_id: 'gift' })
    env.server.plans.push({ ...wirePlan, product_id: 'unionpay-only', method_ids: ['unionpay'] })
    const anonymous = await env.service.offers(signal)
    expect(anonymous).toMatchObject({ membership: null, currentTier: null })
    expect(anonymous.items.map(item => item.productId)).toEqual(['pro-monthly'])
    expect(env.server.calls.map(op => op.name)).toEqual(['listPlans'])
    await expect(env.service.orders({}, signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN' })

    env.fake.signIn()
    expect(await env.service.offers(signal)).toMatchObject({ membership: { tier: 'pro' }, currentTier: 'pro' })
  })

  it('passes transaction filters as UTC and decodes amounts without losing precision', async () => {
    const env = await signedIn()
    env.server.transactions.push({
      transaction_id: uuidv7(), occurred_at: '2027-01-15T08:00:00.000Z', type: 'settle', ref_id: uuidv7(),
      model: 'm', usage: [{ metric: 'images', quantity: '1' }], delta: '-9007199254740993', balance_after: '0',
    })
    const page = await env.service.transactions({ from: 0, to: 1_000, model: 'm', type: 'settle', limit: 10 }, signal)
    expect(page.items[0]).toMatchObject({ delta: '-9007199254740993', occurredAt: Date.parse('2027-01-15T08:00:00Z') })
    expect(env.server.calls.at(-1)).toMatchObject({
      name: 'listTransactions', from: '1970-01-01T00:00:00.000Z', to: '1970-01-01T00:00:01.000Z', model: 'm', type: 'settle', limit: 10,
    })
  })

  it('does not hand a late response to another account and reports no response text', async () => {
    const env = await signedIn()
    // 响应头已返回、正文还没读完时换号。
    const body = new TransformStream<Uint8Array, Uint8Array>()
    env.server.hooks.before = op => op.name === 'listOrders' ? new Response(body.readable) : undefined
    const pending = env.service.orders({}, signal)
    const rejected = expect(pending).rejects.toMatchObject({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN' })
    await vi.waitFor(() => { expect(env.server.count('listOrders')).toBe(1) })
    await new Promise(resolve => { setImmediate(resolve) })
    env.fake.signIn({ ...identity, accountId: uuidv7() })
    const writer = body.writable.getWriter()
    void writer.write(new TextEncoder().encode('{"items":[],"next_cursor":null}'))
    await writer.close()
    await rejected

    env.server.hooks.before = op => op.name === 'listOrders' ? jsonResponse({ items: [{ checkout: QR_CONTENT }] }) : undefined
    const invalid = await env.service.orders({}, signal).catch((error: unknown) => error)
    expect(invalid).toMatchObject({ code: 'HUA_ACCOUNT_PROTOCOL_ERROR' })
    expect(invalid).not.toHaveProperty('cause')

    env.fake.goOffline()
    await expect(env.service.orders({}, signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_UNAVAILABLE' })
  })
})

describe('CloudEntitlements estimates', () => {
  const clip = {
    model: 'video/google/veo-2', taskKind: 'video' as const,
    usage: [{ metric: 'milliseconds' as const, quantity: '5000' }], spec: { resolution: '1080p' },
  }

  it('prices the submitted usage and specification without creating a charge', async () => {
    const env = await signedIn()
    expect(await env.service.estimate(clip, signal)).toEqual({
      items: [{ metric: 'milliseconds', quantity: '5000', amount: '5000' }], total: '5000',
      priceVersion: '3', expiresAt: env.clock.now + 60_000, spec: { resolution: '1080p' },
    })
    expect(env.server.calls.filter(op => op.name === 'estimatePricing')).toEqual([{
      name: 'estimatePricing',
      body: { model: clip.model, task_kind: 'video', usage: clip.usage, spec: clip.spec },
    }])
    expect(env.billing).toEqual([])
  })

  it.each([
    ['specification', { spec: { resolution: '720p' } }],
    ['usage', { items: [{ metric: 'milliseconds', quantity: '1000', amount: '1' }] }],
  ])('rejects a price for another %s', async (_label, change) => {
    const env = await signedIn()
    env.server.hooks.before = op => op.name === 'estimatePricing' ? jsonResponse({
      items: [{ metric: 'milliseconds', quantity: '5000', amount: '1' }], total: '1', price_version: '3',
      expires_at: new Date(env.clock.now + 60_000).toISOString(), ...change,
    }) : undefined
    await expect(env.service.estimate(clip, signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_PROTOCOL_ERROR' })
  })

  it('reports an unpriced specification and never returns a price to another account', async () => {
    const env = await signedIn()
    env.server.hooks.before = op => op.name === 'estimatePricing' ? failure(422, 'HUA_PRICING_MISSING') : undefined
    await expect(env.service.estimate(clip, signal)).rejects.toMatchObject({ code: 'HUA_PRICING_MISSING', status: 422 })

    env.server.hooks.before = op => {
      if (op.name === 'estimatePricing') env.fake.signIn({ ...identity, userId: 'user-2', accountId: 'account-2' })
      return undefined
    }
    // 换号会中止旧账号的在途请求。
    await expect(env.service.estimate(clip, signal)).rejects.toThrow()

    env.fake.signOut()
    await expect(env.service.estimate(clip, signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN' })
  })
})
