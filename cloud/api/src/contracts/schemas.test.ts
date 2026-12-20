import { expect, it } from 'bun:test'
import { accountSchemas } from './account.ts'
import { commerceSchemas, type Plan } from './commerce.ts'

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
