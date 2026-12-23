import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import {
  BillingError,
  BillingReserves,
  holdRequestSchema,
  holdRulesSnapshotSchema,
} from '../src/billing/reserve.ts'
import { FakeLedger } from './fake-ledger.ts'
import { reserveContract } from './reserve-contract.ts'

reserveContract<void>('Memory ledger reserve contract', async () => {
  const start = new Date('2026-12-31T23:59:45.000Z')
  const rollover = new Date('2027-01-01T00:00:00.000Z')
  const now = new Date(start)
  const account = uuidv7()
  const orderId = uuidv7()
  const ledger = new FakeLedger(now)
  ledger.entitlements.set(account, { tier: 'free', version: 1n })
  ledger.seedGrant(account, { kind: 'top_up', orderId }, 100n)
  ledger.pricing.setRule('rollover-image', {
    ...ledger.pricing.rules.get('images')!,
    model: 'sample',
    unit_price: '3',
    starts_at: rollover.toISOString(),
  })
  return {
    account,
    orderId,
    ledger,
    start,
    rollover,
    advanceTo: date => {
      now.setTime(date.getTime())
    },
    transact: run => run(undefined),
    state: async () => {
      const overview = ledger.overview(account)
      return {
        balance: BigInt(overview.balance),
        held: BigInt(overview.held),
        available: BigInt(overview.available),
      }
    },
    events: async () => structuredClone(ledger.events),
    bumpEntitlementVersion: async () => {
      const current = ledger.entitlements.get(account)
      if (current) current.version += 1n
    },
    revokeEntitlement: async () => {
      ledger.entitlements.delete(account)
    },
  }
})

it('validates hold configuration and int64 JSON schemas', () => {
  const noopServices = {
    entitlement: async () => ({ tier: 'free', version: 1n }),
    enqueueEvent: async () => {},
  }
  expect(() => new BillingReserves({ ...noopServices, holdTtlMs: 0 })).toThrow(RangeError)
  expect(() => new BillingReserves({ ...noopServices, holdTtlMs: -5 })).toThrow(RangeError)
  expect(() => new BillingReserves({ ...noopServices, holdTtlMs: 1.5 })).toThrow(RangeError)

  const maxInt64 = '9223372036854775807'
  const parsed = holdRequestSchema.parse({
    entitlement_version: maxInt64,
    model: { model: 'sample', provider: 'fake', task_kind: 'llm', price_version: '9007199254740993' },
    limits: { input_tokens: maxInt64, output_tokens: '0' },
    price_version: '9007199254740993',
    expires_at: '2026-12-31T23:59:59.000Z',
  })
  expect(parsed.entitlement_version).toBe(maxInt64)
  expect(() =>
    holdRequestSchema.parse({
      ...parsed,
      limits: { input_tokens: '9223372036854775808' },
    }),
  ).toThrow()
  expect(() => holdRulesSnapshotSchema.parse([])).toThrow()
  expect(new BillingError('HUA_BILLING_INSUFFICIENT', 'shortfall').code).toBe('HUA_BILLING_INSUFFICIENT')
})
