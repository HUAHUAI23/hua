import { newOrderId, uuidv7 } from '@hua/ids'
import { describe, expect, it } from 'vitest'
import {
  CloudAmountSchema,
  CloudErrorPayloadSchema,
  CloudSignedDeltaSchema,
  OrderIdSchema,
  OrderIntentSchema,
  parseCloudPriceEstimateFromWire,
  parseMembershipAndPlansFromWire,
  parseOrderCheckoutFromWire,
  parseOrderPageFromWire,
  parseOrderViewFromWire,
  parseTransactionPageFromWire,
  UsageQuerySchema,
} from '../src/index.ts'

describe('cloud shared contracts', () => {
  it('preserves full int64 decimal precision and rejects overflow', () => {
    expect(CloudAmountSchema.parse('0')).toBe('0')
    expect(CloudAmountSchema.parse('9007199254740993')).toBe('9007199254740993')
    expect(CloudAmountSchema.parse('9223372036854775807')).toBe('9223372036854775807')
    expect(CloudAmountSchema.safeParse('9223372036854775808').success).toBe(false)
    expect(CloudAmountSchema.safeParse('-1').success).toBe(false)

    expect(CloudSignedDeltaSchema.parse('-9223372036854775808')).toBe('-9223372036854775808')
    expect(CloudSignedDeltaSchema.parse('9223372036854775807')).toBe('9223372036854775807')
    expect(CloudSignedDeltaSchema.safeParse('-9223372036854775809').success).toBe(false)
  })

  it('strips payment QR URLs from OrderView and exposes QR only in memory checkout before expiry', () => {
    const orderId = newOrderId()
    expect(OrderIdSchema.parse(orderId)).toBe(orderId)
    const qrContent = 'weixin://wxpay/bizpayurl?pr=secret-qr-token'
    const wire = {
      order_id: orderId,
      product_id: 'pro-monthly',
      product_version: '3',
      method_id: 'wechat',
      amount_minor: '3900',
      currency: 'CNY',
      status: 'pending',
      payment_status: 'unpaid',
      grant_status: 'pending',
      expires_at: '2026-12-23T19:00:00.000Z',
      checkout: {
        kind: 'qr',
        content: qrContent,
        expires_at: '2026-12-23T18:55:00.000Z',
      },
    }

    const view = parseOrderViewFromWire(wire)
    expect(JSON.stringify(view)).not.toContain(qrContent)
    expect(view.checkoutAvailable).toBe(true)
    expect(view.checkoutExpiresAt).toBe(Date.parse('2026-12-23T18:55:00.000Z'))

    const active = parseOrderCheckoutFromWire(wire, Date.parse('2026-12-23T18:50:00.000Z'))
    expect(active.qr).toEqual({
      kind: 'qr',
      content: qrContent,
      expiresAt: Date.parse('2026-12-23T18:55:00.000Z'),
    })

    const expired = parseOrderCheckoutFromWire(wire, Date.parse('2026-12-23T18:55:00.000Z'))
    expect(expired.qr).toBeNull()
  })

  it('maps unknown future server order statuses to unknown without failing order polling', () => {
    const orderId = newOrderId()
    const view = parseOrderViewFromWire({
      order_id: orderId,
      product_id: 'pro-monthly',
      product_version: '1',
      method_id: 'alipay',
      amount_minor: '3900',
      currency: 'CNY',
      status: 'refund_reviewing_v2',
      payment_status: 'partially_refunded_v2',
      grant_status: 'revoking_v2',
      expires_at: '2026-12-23T19:00:00.000Z',
    })
    expect(view.status).toBe('unknown')
    expect(view.paymentStatus).toBe('unknown')
    expect(view.grantStatus).toBe('unknown')
  })

  it('keeps the rest of an order page when one order uses an unknown payment method, checkout kind or status', () => {
    const wire = {
      order_id: newOrderId(), product_id: 'pro-monthly', product_version: '1', method_id: 'alipay', amount_minor: '3900',
      currency: 'CNY', status: 'pending', payment_status: 'unpaid', grant_status: 'pending', expires_at: '2026-12-23T19:00:00.000Z',
    }
    const checkout = { kind: 'qr', content: 'https://pay.example.test/x', expires_at: wire.expires_at }
    const unionpay = { ...wire, order_id: newOrderId(), method_id: 'unionpay', checkout }
    const page = parseOrderPageFromWire({
      items: [
        wire,
        unionpay,
        { ...wire, order_id: newOrderId(), method_id: 'card', checkout: { kind: 'redirect', url: 'https://pay.example.test/y' } },
        { ...wire, order_id: newOrderId(), status: 'disputed' },
      ],
      next_cursor: null,
    })
    expect(page.items.map(item => [item.methodId, item.status, item.checkoutAvailable])).toEqual([
      ['alipay', 'pending', false], ['unknown', 'pending', true], ['unknown', 'pending', false], ['alipay', 'unknown', false],
    ])
    // 不知道该用哪个应用扫码时不给二维码。
    expect(parseOrderCheckoutFromWire(unionpay, 0).qr).toBeNull()
    expect(() => parseOrderPageFromWire({ items: [{ ...wire, checkout: { kind: 'qr' } }], next_cursor: null })).toThrow()
  })

  it('keeps the rest of a transaction page when one entry uses an unknown type', () => {
    const base = {
      transaction_id: uuidv7(), occurred_at: '2026-12-23T18:00:00.000Z', type: 'grant', ref_id: uuidv7(),
      usage: [], delta: '100', balance_after: '100',
    }
    const page = parseTransactionPageFromWire({
      items: [
        base,
        { ...base, transaction_id: uuidv7(), type: 'refund_v2', delta: '50', balance_after: '150' },
        { ...base, transaction_id: uuidv7(), type: 'settle', delta: '-20', balance_after: '130' },
      ],
      next_cursor: null,
    })
    expect(page.items.map(item => item.type)).toEqual(['grant', 'unknown', 'settle'])
    expect(() => parseTransactionPageFromWire({ items: [{ ...base, type: '' }], next_cursor: null })).toThrow()
  })

  it('decodes order product snapshots and degrades only unknown product kinds', () => {
    const base = {
      order_id: newOrderId(), product_id: 'credits', product_version: '1', method_id: 'alipay', amount_minor: '1000',
      currency: 'CNY', status: 'pending', payment_status: 'unpaid', grant_status: 'pending', expires_at: '2026-12-23T19:00:00.000Z',
    }
    const page = parseOrderPageFromWire({
      items: [
        base,
        { ...base, order_id: newOrderId(), product: { kind: 'membership', tier: 'pro', period_months: 12 } },
        { ...base, order_id: newOrderId(), product: { kind: 'space_addon', space_quota_bytes: '9007199254740993', period_months: 3 } },
        { ...base, order_id: newOrderId(), product: { kind: 'credit_top_up', credits: '30000' } },
        { ...base, order_id: newOrderId(), product: { kind: 'gift_card', face_value: '100' } },
      ],
      next_cursor: null,
    })
    expect(page.items.map(item => item.product)).toEqual([
      undefined,
      { kind: 'membership', tier: 'pro', periodMonths: 12 },
      { kind: 'space_addon', spaceQuotaBytes: '9007199254740993', periodMonths: 3 },
      { kind: 'credit_top_up', credits: '30000' },
      { kind: 'unknown' },
    ])
    for (const broken of [
      { kind: 'credit_top_up' },
      { kind: 'membership', tier: 'pro' },
      { kind: 'space_addon', space_quota_bytes: '0', period_months: 1 },
      { kind: 123 },
      null,
    ]) {
      expect(() => parseOrderViewFromWire({ ...base, product: broken })).toThrow()
    }
  })

  it('decodes public and authenticated offers, transactions, estimates and strict order intents', () => {
    const plansWire = {
      items: [
        {
          kind: 'membership',
          product_id: 'pro-monthly',
          version: '2',
          price_minor: '3900',
          currency: 'CNY',
          method_ids: ['alipay', 'wechat'],
          period_months: 1,
          tier: 'pro',
          features: ['advanced-chains'],
          quotas: {
            monthly_credits: '9007199254740995',
            concurrency: 4,
            space_quota_bytes: '107374182400',
          },
        },
        {
          kind: 'credit_top_up',
          product_id: 'credits-1000',
          version: '1',
          price_minor: '1000',
          currency: 'CNY',
          method_ids: ['alipay'],
          credits: '100000',
        },
      ],
      next_cursor: null,
    }
    const publicOffers = parseMembershipAndPlansFromWire(plansWire, null)
    expect(publicOffers.membership).toBeNull()
    expect(publicOffers.items).toHaveLength(2)

    const signedInOffers = parseMembershipAndPlansFromWire(
      { ...plansWire, current_tier: 'pro', renewable_product_ids: ['pro-monthly'] },
      {
        tier: 'pro',
        starts_at: '2026-12-01T00:00:00.000Z',
        ends_at: '2027-01-01T00:00:00.000Z',
        next_grant_at: '2027-01-01T00:00:00.000Z',
        addons: [{
          product_id: 'space-100g',
          starts_at: '2026-12-01T00:00:00.000Z',
          ends_at: '2027-01-01T00:00:00.000Z',
          space_quota_bytes: '107374182400',
        }],
      },
    )
    expect(signedInOffers.membership?.tier).toBe('pro')
    expect(signedInOffers.renewableProductIds).toEqual(['pro-monthly'])

    const txPage = parseTransactionPageFromWire({
      items: [{
        transaction_id: uuidv7(),
        occurred_at: '2026-12-23T18:00:00.000Z',
        type: 'settle',
        ref_id: uuidv7(),
        model: 'image/openai/gpt-image-1',
        provider: 'hua-cloud',
        usage: [{ metric: 'images', quantity: '1' }],
        delta: '-500',
        balance_after: '9007199254740495',
      }],
      next_cursor: 'cursor-2',
    })
    expect(txPage.items[0]?.delta).toBe('-500')
    expect(txPage.nextCursor).toBe('cursor-2')

    const estimate = parseCloudPriceEstimateFromWire({
      items: [{ metric: 'milliseconds', quantity: '5000', amount: '2500' }],
      total: '2500',
      price_version: '4',
      expires_at: '2026-12-23T18:45:00.000Z',
    })
    expect(estimate.priceVersion).toBe('4')
    expect(estimate).not.toHaveProperty('spec')
    expect(parseCloudPriceEstimateFromWire({
      items: [{ metric: 'milliseconds', quantity: '5000', amount: '2500' }],
      total: '2500',
      price_version: '4',
      expires_at: '2026-12-23T18:45:00.000Z',
      spec: { resolution: '1080p' },
    }).spec).toEqual({ resolution: '1080p' })

    expect(OrderIntentSchema.safeParse({
      kind: 'create',
      idempotencyKey: 'not-a-uuidv7',
      productId: 'pro-monthly',
      productVersion: '2',
      currency: 'CNY',
      expectedAmountMinor: '3900',
      methodId: 'alipay',
    }).success).toBe(false)

    expect(UsageQuerySchema.safeParse({ from: 200, to: 100 }).success).toBe(false)
    expect(CloudErrorPayloadSchema.parse({ code: 'HUA_GW_INSUFFICIENT_CREDITS', retryable: false }).code)
      .toBe('HUA_GW_INSUFFICIENT_CREDITS')
  })

  it('skips unknown product types and payment methods without failing the page', () => {
    const plan = { kind: 'credit_top_up', product_id: 'a', version: '1', price_minor: '1', currency: 'CNY', method_ids: ['alipay'], credits: '1' }
    const page = parseMembershipAndPlansFromWire({
      items: [
        plan,
        { kind: 'gift_card', product_id: 'b' },
        { ...plan, product_id: 'c', method_ids: ['unionpay'] },
        { ...plan, product_id: 'd', method_ids: ['unionpay', 'wechat'] },
      ],
      next_cursor: 'next',
      current_tier: 'free',
      renewable_product_ids: ['b', 'd'],
    })
    expect(page.items.map(item => [item.productId, item.methodIds])).toEqual([['a', ['alipay']], ['d', ['wechat']]])
    expect(page).toMatchObject({ nextCursor: 'next', renewableProductIds: ['d'] })
    for (const broken of [{ ...plan, credits: undefined }, { ...plan, method_ids: [] }, { product_id: 'e' }]) {
      expect(() => parseMembershipAndPlansFromWire({ items: [broken], next_cursor: null })).toThrow()
    }
  })
})
