import { expect, it } from 'bun:test'
import { accountSchemas } from './account.ts'
import { commerceSchemas, orderQuery, summarizeOrderProduct, type Plan } from './commerce.ts'

it('restricts order filters and each response status to its own vocabulary', () => {
  const { status, payment_status, grant_status } = commerceSchemas.Order.shape
  for (const value of ['pending', 'cancel_requested', 'paid', 'cancelled', 'closed'] as const) {
    expect(status.parse(value)).toBe(value)
    expect(orderQuery.parse({ status: value }).status).toBe(value)
  }
  for (const value of ['unpaid', 'paid', 'closed'] as const) expect(payment_status.parse(value)).toBe(value)
  for (const value of ['pending', 'granted', 'failed'] as const) expect(grant_status.parse(value)).toBe(value)
  expect(status.safeParse('unpaid').success).toBe(false)
  expect(orderQuery.safeParse({ status: 'unpaid' }).success).toBe(false)
  expect(payment_status.safeParse('granted').success).toBe(false)
  expect(grant_status.safeParse('paid').success).toBe(false)
})

it('keeps bigint versions and prices exact across JSON and rejects client-supplied prices', () => {
  const request = { product_id: 'yearly', method_id: 'alipay', product_version: '9007199254740993' }
  const plan: Plan = {
    product_id: request.product_id, version: request.product_version, method_ids: ['alipay'],
    price_minor: '9223372036854775807', currency: 'CNY', kind: 'membership', period_months: 12,
    tier: 'studio', features: [], quotas: { monthly_credits: '0', concurrency: 2, space_quota_bytes: '9007199254740995' },
  }
  const page = { items: [plan], next_cursor: null }
  expect(commerceSchemas.Plans.parse(JSON.parse(JSON.stringify(page)))).toEqual(page)
  for (const value of [1, '9223372036854775808', '0', '01', '-1', '1.5', '1e3']) {
    expect(commerceSchemas.CreateOrder.safeParse({ ...request, product_version: value }).success).toBe(false)
    expect(commerceSchemas.Plans.safeParse({ ...page, items: [{ ...plan, price_minor: value }] }).success).toBe(false)
  }
  for (const extra of [{ amount_minor: '1' }, { account_id: 'another' }]) {
    expect(commerceSchemas.CreateOrder.safeParse({ ...request, ...extra }).success).toBe(false)
  }
})

it('reads a new membership tier and ignores additional response fields', () => {
  const account = {
    user: { id: crypto.randomUUID(), display_name: 'Test' },
    account: { id: crypto.randomUUID() }, membership: { tier: 'future' },
  }
  expect(accountSchemas.CurrentAccount.parse({ ...account, extra: true })).toEqual(account)
})

it('requires QR content and expiry and rejects unsupported payment methods', () => {
  const { checkout } = commerceSchemas.Order.shape
  const qr = { kind: 'qr' as const, content: 'weixin://wxpay/bizpayurl?pr=test', expires_at: '2026-12-21T04:00:00Z' }
  expect(checkout.parse(qr)).toEqual(qr)
  for (const invalid of [
    { url: 'https://example.test' }, { ...qr, kind: 'redirect' }, { ...qr, content: ' ' },
    { ...qr, expires_at: undefined }, { ...qr, expires_at: 'invalid' },
  ]) expect(checkout.safeParse(invalid).success).toBe(false)
  expect(commerceSchemas.CreateOrder.shape.method_id.safeParse('other').success).toBe(false)
})

it('summarizes each plan variant into its buyer-visible order snapshot fields', () => {
  const base = { product_id: 'p', version: '1', price_minor: '100', currency: 'CNY' as const, method_ids: ['alipay' as const] }
  expect(summarizeOrderProduct({
    ...base, kind: 'membership', tier: 'pro', period_months: 12, features: ['f'],
    quotas: { monthly_credits: '1000', concurrency: 2, space_quota_bytes: '1024' },
  })).toEqual({ kind: 'membership', tier: 'pro', period_months: 12 })
  expect(summarizeOrderProduct({ ...base, kind: 'space_addon', space_quota_bytes: '2048', period_months: 3 }))
    .toEqual({ kind: 'space_addon', space_quota_bytes: '2048', period_months: 3 })
  expect(summarizeOrderProduct({ ...base, kind: 'credit_top_up', credits: '9007199254740993' }))
    .toEqual({ kind: 'credit_top_up', credits: '9007199254740993' })
})
