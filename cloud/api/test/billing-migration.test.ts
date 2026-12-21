import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { lockBillingAccount } from '../src/billing/account.ts'
import { createAccount } from './billing-fixture.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

it.skipIf(!hasPostgres)('locks only the requested account and preserves its balance across upgrades', () => withDatabase(async db => {
  await upgrade(db)
  const account = await createAccount(db)
  const other = await createAccount(db)
  await expect(db.transaction(tx => lockBillingAccount(tx, uuidv7()))).rejects.toThrow()
  await db.transaction(async tx => {
    expect(await lockBillingAccount(tx, account)).toEqual({ accountId: account, balance: 0n, version: 0n })
    await lockBillingAccount(tx, other)
  })
  await db.transaction(async tx => {
    await lockBillingAccount(tx, account)
    const unlocked = await db.execute(sql`SELECT account_id FROM billing.credit_balances FOR UPDATE SKIP LOCKED`)
    expect([...unlocked]).toEqual([{ account_id: other }])
    await tx.execute(sql`UPDATE billing.credit_balances SET balance = 9007199254740993 WHERE account_id = ${account}`)
  })
  await upgrade(db)
  expect(await db.transaction(tx => lockBillingAccount(tx, account))).toMatchObject({ balance: 9007199254740993n })
  await expect(db.execute(sql`UPDATE billing.credit_balances SET balance = -1`).execute()).rejects.toThrow()
}))

it.skipIf(!hasPostgres)('enforces immutable entries and unique business references, calls and monthly metrics', () => withDatabase(async db => {
  await upgrade(db)
  const account = await createAccount(db)
  await db.transaction(tx => lockBillingAccount(tx, account))
  const ref = uuidv7()
  const append = async () => db.execute(sql`
    INSERT INTO billing.billing_transactions (id, account_id, type, ref_kind, ref_id, delta, balance_after)
    VALUES (${uuidv7()}, ${account}, 'grant', 'top_up', ${ref}, 1, 1)`)
  await append()
  await expect(append()).rejects.toThrow()
  await expect(db.execute(sql`UPDATE billing.billing_transactions SET delta = 2`).execute()).rejects.toThrow()
  await expect(db.execute(sql`DELETE FROM billing.billing_transactions`).execute()).rejects.toThrow()
  const hold = async () => db.execute(sql`
    INSERT INTO billing.billing_holds (id, account_id, call_kind, call_id, amount, request, rules_snapshot, expires_at)
    VALUES (${uuidv7()}, ${account}, 'llm', ${ref}, 1, '{}', '[]', now())`)
  await hold()
  await expect(hold()).rejects.toThrow()
  const usage = async () => db.execute(sql`
    INSERT INTO billing.account_quota_usage (account_id, month_start, metric, quantity, credits)
    VALUES (${account}, '2026-12-01', 'calls', 1, 1)`)
  await usage()
  await expect(usage()).rejects.toThrow()
}))
