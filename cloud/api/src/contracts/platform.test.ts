import { expect, it } from 'bun:test'
import { billingSchemas } from './billing.ts'
import { generateOpenApi } from './openapi.ts'
import { domainEvent, platformSchemas } from './platform.ts'

const id = '019b0000-0000-7000-8000-000000000001'
const time = '2026-12-20T00:00:00.000Z'

it('keeps internal operations off the wire and separates public, desktop and operator access', async () => {
  const { paths } = JSON.parse(await generateOpenApi())
  expect(paths['/v1/catalog/latest'].get.security).toEqual([])
  expect(paths['/v1/client/latest'].get.security).toEqual([])
  expect(paths['/v1/pricing/estimate'].post.security).toEqual([{ bearerAuth: [] }])
  expect(paths['/v1/billing/reserve']).toBeUndefined()
  for (const path of ['catalog/releases', 'client/releases', 'payments/{id}/sync']) {
    const post = paths['/v1/admin/' + path].post
    expect(post.security).toEqual([{ adminAuth: [] }])
    expect(post.parameters).toContainEqual(expect.objectContaining({ name: 'Idempotency-Key', required: true }))
  }
})

it('accepts decimal int64 deltas and rejects client prices and private release content', () => {
  const entry = {
    transaction_id: id, ref_id: id, type: 'settle', occurred_at: time, usage: [], balance_after: '9007199254740993',
  }
  const accepts = (delta: unknown) => billingSchemas.BillingTransactions.safeParse({
    items: [{ ...entry, delta }], next_cursor: null,
  }).success
  for (const delta of ['-9223372036854775808', '9223372036854775807', '0']) expect(accepts(delta)).toBe(true)
  for (const delta of ['-9223372036854775809', '9223372036854775808', '1.2', '-0', 42]) expect(accepts(delta)).toBe(false)
  const request = { model: 'm', task_kind: 'image', usage: [{ metric: 'images', quantity: '1' }] }
  expect(billingSchemas.EstimateRequest.safeParse({ ...request, amount: '1' }).success).toBe(false)
  expect(platformSchemas.PublishCatalog.safeParse({ kind: 'prompts', artifact_ref: 'ref', body: 'private' }).success).toBe(false)
})

it('requires account versions on state changes and validates all five cloud event payloads', () => {
  const state = { account_id: id, version: '9007199254740993' }
  for (const payload of [
    { type: 'identity.device_revoked', user_id: id, device_id: id },
    { type: 'payments.changed', payment_id: id, order_id: id, status: 'paid' },
    { type: 'growth.entitlements_changed', ...state, space_quota_bytes: '0', next_change_at: null },
    { type: 'billing.changed', ...state, ref_id: id, change: 'reserve' },
    { type: 'catalog.published', kind: 'pricing', version: '1' },
  ] as const) {
    const event = { event_id: id, occurred_at: time, ...payload }
    expect(domainEvent.parse(event)).toEqual(event)
    if ('account_id' in payload) expect(domainEvent.safeParse({ ...event, version: undefined }).success).toBe(false)
  }
})
