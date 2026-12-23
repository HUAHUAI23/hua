import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { lockBillingAccount, type BillingTransaction } from '../src/billing/account.ts'
import { BillingGrants, type GrantServices, UnverifiedGrant } from '../src/billing/grant.ts'
import type { GrantSource } from '../src/contracts/ledger.ts'
import { domainEvent } from '../src/contracts/platform.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { createAccount } from './billing-fixture.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

const product = { product_id: 'pack', version: '1', price_minor: '50', currency: 'CNY', method_ids: ['alipay'] } as const

async function setup(db: CloudDatabase) {
  await upgrade(db)
  const account = await createAccount(db)
  const periodId = uuidv7()
  await db.execute(sql`CREATE TABLE test_events (payload jsonb NOT NULL)`)
  const services: GrantServices = {
    async dueMembership(_tx, id, source) {
      if (id !== account || source.periodId !== periodId || source.month > 2) return null
      return {
        ...product, kind: 'membership', method_ids: ['alipay'], tier: 'studio', features: [], period_months: 12,
        quotas: { monthly_credits: '30', concurrency: 1, space_quota_bytes: '0' },
      }
    },
    async enqueueEvent(tx, event) {
      await tx.execute(sql`INSERT INTO test_events VALUES (${JSON.stringify(domainEvent.parse(event))}::jsonb)`)
    },
  }
  const ledger = new BillingGrants(services)
  const grant = (source: GrantSource, id = account) => db.transaction(tx => ledger.grant(tx, id, source))
  const state = () => db.transaction(tx => lockBillingAccount(tx, account))
  const events = async () => (await db.execute(sql`
    SELECT payload FROM test_events ORDER BY (payload->>'version')::bigint`)).map(row => row.payload)
  const topUp = async (credits: string, status = 'paid', price = '50') => {
    const orderId = uuidv7()
    const snapshot = JSON.stringify({ ...product, kind: 'credit_top_up', credits })
    await db.execute(sql`
      INSERT INTO billing.billing_top_ups
        (id, account_id, product_id, snapshot, amount_minor, status, idempotency_key, request_digest, expires_at)
      VALUES (${orderId}, ${account}, 'pack', ${snapshot}::jsonb, ${price}, ${status}, ${orderId}, 'digest', now())`)
    return { kind: 'top_up', orderId } as const
  }
  return { account, periodId, services, ledger, grant, state, events, topUp }
}

it.skipIf(!hasPostgres)('concurrent retries credit once and replay the original bigint receipt after restart', () => withDatabase(async db => {
  const { account, services, grant, state, events, topUp } = await setup(db)
  const source = await topUp('9007199254740993')
  const [first, second] = await Promise.all([grant(source), grant(source)])
  expect(second).toEqual(first)
  expect(first.balance).toBe(9007199254740994n)
  const orders = await Promise.all([topUp('2'), topUp('4')])
  await Promise.all(orders.map(order => grant(order)))
  const replay = await db.transaction(tx => new BillingGrants(services).grant(tx, account, source))
  expect(replay).toEqual(first)
  expect(await state()).toMatchObject({ balance: 9007199254740999n, version: 3n })
  const [sum] = await db.execute(sql`SELECT sum(delta)::text AS total FROM billing.billing_transactions`)
  expect(sum?.total).toBe('9007199254740999')
  expect(await events()).toMatchObject([
    { account_id: account, change: 'grant', ref_id: source.orderId, version: '1' },
    { version: '2' }, { version: '3' },
  ])
}))

it.skipIf(!hasPostgres)('distinguishes each due month and refuses another account or unverified order', () => withDatabase(async db => {
  const { periodId, grant, state, topUp, events, services } = await setup(db)
  const other = await createAccount(db)
  const first = { kind: 'monthly', periodId, month: 1 } as const
  const order = await topUp('100')
  await expect(grant(order, other)).rejects.toThrow(UnverifiedGrant)
  await expect(grant(first, other)).rejects.toThrow(UnverifiedGrant)
  await expect(grant(await topUp('1', 'pending'))).rejects.toThrow(UnverifiedGrant)
  await expect(grant(await topUp('1', 'paid', '51'))).rejects.toThrow(UnverifiedGrant)
  await expect(grant(await topUp('1.5'))).rejects.toThrow(UnverifiedGrant)
  for (const month of [0, 1.5, 3]) await expect(grant({ ...first, month })).rejects.toThrow(UnverifiedGrant)
  const [receipt, retry] = await Promise.all([grant(first), grant(first)])
  expect(retry).toEqual(receipt)
  expect(receipt.balance).toBe(30n)
  expect((await grant({ ...first, month: 2 })).balance).toBe(60n)
  services.dueMembership = async () => null
  expect(await grant(first)).toEqual(receipt)
  expect(await state()).toMatchObject({ balance: 60n, version: 2n })
  expect(await events()).toHaveLength(2)
}))

it.skipIf(!hasPostgres)('rolls back paid status, balance, entry and event together and never wraps int64', () => withDatabase(async db => {
  const { account, ledger, grant, state, topUp, events } = await setup(db)
  const source = await topUp('9223372036854775807', 'pending')
  const pay = async (tx: BillingTransaction) => {
    await lockBillingAccount(tx, account)
    await tx.execute(sql`UPDATE billing.billing_top_ups SET status = 'paid' WHERE id = ${source.orderId}`)
    return ledger.grant(tx, account, source)
  }
  await expect(db.transaction(async tx => {
    await pay(tx)
    throw new Error('interrupted')
  })).rejects.toThrow('interrupted')
  const [order] = await db.execute(sql`SELECT status, grant_status FROM billing.billing_top_ups`)
  expect(order).toEqual({ status: 'pending', grant_status: 'pending' })
  expect(await events()).toHaveLength(0)
  expect(await db.execute(sql`SELECT * FROM billing.billing_transactions`)).toHaveLength(0)
  expect(await state()).toMatchObject({ balance: 0n, version: 0n })

  expect((await db.transaction(pay)).balance).toBe(9223372036854775807n)
  const [paid] = await db.execute(sql`SELECT grant_status FROM billing.billing_top_ups`)
  expect(paid?.grant_status).toBe('granted')
  await expect(grant(await topUp('1'))).rejects.toThrow()
  expect(await state()).toMatchObject({ balance: 9223372036854775807n, version: 1n })
  expect(await events()).toHaveLength(1)
  expect(await db.execute(sql`SELECT * FROM billing.billing_transactions`)).toHaveLength(1)
}))
