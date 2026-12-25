import { uuidv7 } from '@hua/ids'
import { describe, expect, it } from 'vitest'
import { emptyEntitlements, FakeEntitlements, type Entitlements } from '../src/index.ts'

describe('FakeEntitlements commerce and pricing contract', () => {
  it('serves public offers without sign-in and enriches offers once signed in', async () => {
    let now = 1_700_000_000_000
    const fake = new FakeEntitlements({ now: () => now })
    const service: Entitlements = fake
    const signal = new AbortController().signal

    const anonymous = await service.offers(signal, { limit: 2 })
    expect(anonymous.membership).toBeNull()
    expect(anonymous.currentTier).toBeNull()
    expect(anonymous.renewableProductIds).toEqual([])
    expect(anonymous.items).toHaveLength(2)
    expect(anonymous.nextCursor).toBe('2')

    const secondPage = await service.offers(signal, { cursor: anonymous.nextCursor ?? undefined, limit: 2 })
    expect(secondPage.items).toHaveLength(1)
    expect(secondPage.nextCursor).toBeNull()

    await expect(service.order({
      kind: 'create',
      idempotencyKey: uuidv7(now),
      productId: 'pro-monthly',
      productVersion: '1',
      currency: 'CNY',
      expectedAmountMinor: '3900',
      methodId: 'alipay',
    }, signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_NOT_SIGNED_IN' })

    fake.setMembership({
      tier: 'pro',
      startsAt: now - 10_000,
      endsAt: now + 86_400_000,
      nextGrantAt: now + 86_400_000,
      addons: [],
    })
    const signedInOffers = await service.offers(signal)
    expect(signedInOffers.membership?.tier).toBe('pro')
    expect(signedInOffers.currentTier).toBe('pro')
    expect(signedInOffers.renewableProductIds).toEqual(['pro-monthly'])

    now += 1_000
    fake.publish({ ...fake.getState(), offline: true })
    await expect(service.offers(signal)).rejects.toMatchObject({ code: 'HUA_ACCOUNT_UNAVAILABLE' })
  })

  it('enforces UUIDv7 idempotent order replay, pricing version match, QR memory isolation and server grant refresh', async () => {
    const now = 1_700_000_000_000
    const fake = new FakeEntitlements({ now: () => now, signedIn: true })
    const signal = new AbortController().signal

    const key = uuidv7(now)
    const intent = {
      kind: 'create' as const,
      idempotencyKey: key,
      productId: 'pro-monthly',
      productVersion: '1',
      currency: 'CNY' as const,
      expectedAmountMinor: '3900',
      methodId: 'wechat' as const,
    }
    const created = await fake.order(intent, signal)
    const replayed = await fake.order(intent, signal)
    expect(replayed).toEqual(created)
    expect(created.status).toBe('pending')
    expect(created.paymentStatus).toBe('unpaid')
    expect(created.grantStatus).toBe('pending')
    expect(JSON.stringify(created)).not.toContain('weixin://')

    // Reusing the same idempotency key with different parameters fails with KEY_CONFLICT.
    await expect(fake.order({ ...intent, methodId: 'alipay' }, signal))
      .rejects.toMatchObject({ code: 'HUA_ORDER_KEY_CONFLICT', status: 409 })

    // Stale productVersion or amount mismatch requires user reconfirmation.
    await expect(fake.order({
      ...intent,
      idempotencyKey: uuidv7(now + 1),
      productVersion: '2',
    }, signal)).rejects.toMatchObject({ code: 'HUA_PRICING_CHANGED', status: 409 })

    // Opening QR checkout twice reuses the same order and never grants entitlements by itself.
    const firstQr = await fake.checkout(created.orderId, signal)
    const secondQr = await fake.checkout(created.orderId, signal)
    expect(firstQr.qr?.kind).toBe('qr')
    expect(firstQr.qr?.content).toContain('weixin://wxpay/bizpayurl')
    expect(secondQr).toEqual(firstQr)
    expect(fake.getState()).toEqual(emptyEntitlements)

    // Expired QR returns null so the caller must re-fetch or re-order, while order remains queryable.
    fake.expireOrderQr(created.orderId)
    const expiredQr = await fake.checkout(created.orderId, signal)
    expect(expiredQr.qr).toBeNull()
    expect(expiredQr.order.checkoutAvailable).toBe(false)

    // Server grant updates order, transactions and entitlement view.
    const granted = fake.grantOrder(created.orderId, '100000')
    expect(granted).toMatchObject({
      orderId: created.orderId,
      status: 'paid',
      paymentStatus: 'paid',
      grantStatus: 'granted',
    })
    expect(fake.getState()).toMatchObject({
      state: 'valid',
      plan: 'pro',
      balance: { total: '100000', available: '100000' },
    })

    // 已付款的订单原样返回，取消不退款。
    expect(await fake.order({ kind: 'cancel', idempotencyKey: uuidv7(now + 2), orderId: created.orderId }, signal))
      .toEqual(granted)
  })

  it('supports unpaid order cancellation, filtered cursor pagination, pricing quotes and clear() account isolation', async () => {
    const now = 1_700_000_000_000
    const fake = new FakeEntitlements({ now: () => now, signedIn: true })
    const signal = new AbortController().signal

    const topUp = await fake.order({
      kind: 'create',
      idempotencyKey: uuidv7(now),
      productId: 'credits-50k',
      productVersion: '1',
      currency: 'CNY',
      expectedAmountMinor: '1000',
      methodId: 'alipay',
    }, signal)
    expect(topUp.product).toEqual({ kind: 'credit_top_up', credits: '50000' })
    // Changing the catalog later does not alter the snapshot returned with an existing order.
    fake.setPlans([{
      kind: 'credit_top_up', productId: 'credits-50k', version: '2', priceMinor: '1000', currency: 'CNY',
      methodIds: ['alipay'], credits: '80000',
    }])
    expect((await fake.orders({ orderId: topUp.orderId }, signal)).items[0]?.product)
      .toEqual({ kind: 'credit_top_up', credits: '50000' })

    const cancelKey = uuidv7(now + 1)
    const cancelled = await fake.order({
      kind: 'cancel',
      idempotencyKey: cancelKey,
      orderId: topUp.orderId,
    }, signal)
    expect(cancelled).toMatchObject({ status: 'cancel_requested', paymentStatus: 'unpaid', checkoutAvailable: false })
    expect(await fake.order({ kind: 'cancel', idempotencyKey: cancelKey, orderId: topUp.orderId }, signal))
      .toEqual(cancelled)
    expect((await fake.checkout(topUp.orderId, signal)).qr).toBeNull()

    expect(fake.confirmCancel(topUp.orderId)).toMatchObject({ status: 'cancelled', paymentStatus: 'closed' })
    const listCancelled = await fake.orders({ status: 'cancelled' }, signal)
    expect(listCancelled.items.map(item => item.orderId)).toEqual([topUp.orderId])
    expect((await fake.orders({ status: 'paid' }, signal)).items).toEqual([])

    fake.seedTransactions([
      {
        transactionId: uuidv7(now + 10),
        occurredAt: now + 100,
        type: 'grant',
        refId: uuidv7(now + 11),
        usage: [],
        delta: '9007199254740995',
        balanceAfter: '9007199254740995',
      },
      {
        transactionId: uuidv7(now + 12),
        occurredAt: now + 200,
        type: 'settle',
        refId: uuidv7(now + 13),
        model: 'image/openai/gpt-image-1',
        provider: 'hua-cloud',
        usage: [{ metric: 'images', quantity: '2' }],
        delta: '-1000',
        balanceAfter: '9007199254740995',
      },
    ])

    const page1 = await fake.transactions({ limit: 1 }, signal)
    expect(page1.items).toHaveLength(1)
    expect(page1.items[0]?.type).toBe('settle')
    const page2 = await fake.transactions({ cursor: page1.nextCursor ?? undefined, limit: 1 }, signal)
    expect(page2.items[0]?.type).toBe('grant')
    expect(page2.nextCursor).toBeNull()

    const filtered = await fake.transactions({
      from: now + 100,
      to: now + 200,
      type: 'grant',
    }, signal)
    expect(filtered.items).toHaveLength(1)

    fake.setPriceRule({ priceVersion: '7', unitPrice: 25n })
    const quote = await fake.estimate({
      model: 'video/google/veo-2',
      taskKind: 'video',
      usage: [{ metric: 'milliseconds', quantity: '5000' }],
    }, signal)
    expect(quote).toEqual({
      items: [{ metric: 'milliseconds', quantity: '5000', amount: '125000' }],
      total: '125000',
      priceVersion: '7',
      expiresAt: now + 60_000,
    })

    fake.setPriceRule({ priceVersion: '8', unitPrice: 25n, specPrices: [
      { spec: { resolution: '720p' }, unitPrice: 2n },
      { spec: { resolution: '1080p' }, unitPrice: 5n },
    ] })
    const priced = (spec?: Record<string, string>) => fake.estimate({
      model: 'video/google/veo-2', taskKind: 'video', usage: [{ metric: 'milliseconds', quantity: '1000' }], ...(spec && { spec }),
    }, signal)
    expect(await priced({ resolution: '720p' })).toMatchObject({ total: '2000', spec: { resolution: '720p' } })
    expect(await priced({ resolution: '1080p', seed: '7' })).toMatchObject({ total: '5000', spec: { resolution: '1080p' } })
    for (const spec of [{ resolution: '4k' }, undefined]) {
      await expect(priced(spec)).rejects.toMatchObject({ code: 'HUA_PRICING_MISSING', status: 422 })
    }

    // Sign-out / account switch wipes orders, idempotency cache and private ledger rows.
    fake.clear()
    fake.setSignedIn(true)
    expect((await fake.orders({}, signal)).items).toEqual([])
    expect((await fake.transactions({}, signal)).items).toEqual([])
    await expect(fake.checkout(topUp.orderId, signal)).rejects.toMatchObject({ code: 'HUA_ORDER_NOT_FOUND', status: 404 })
  })
})
