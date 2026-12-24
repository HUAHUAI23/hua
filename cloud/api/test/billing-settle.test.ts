import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import journal from '../drizzle/meta/_journal.json'
import { lockBillingAccount, type BillingTransaction } from '../src/billing/account.ts'
import { BillingGrants } from '../src/billing/grant.ts'
import { BillingReserves, heldCredits } from '../src/billing/reserve.ts'
import { BillingSettlements, monthlyCredits } from '../src/billing/settle.ts'
import type { Ledger, Model } from '../src/contracts/ledger.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { enqueueEvent } from '../src/ops/events.ts'
import { putPricingRule } from '../src/pricing/admin.ts'
import { createAccount, insertPaidTopUp, readEvents, seedDefaultRules } from './billing-fixture.ts'
import { image, ledgerContract, media } from './ledger-contract.ts'
import { hasPostgres, migrationsFolder, upgrade, withDatabase } from './postgres.ts'

const start = new Date('2026-12-20T00:00:00Z')
const llm: Model = { ...image, taskKind: 'llm' }

/** Compose the PostgreSQL ledger on a migrated database, starting with a paid order that is not yet granted. */
async function fixture(db: CloudDatabase, credits = '100') {
  const now = new Date(start)
  const clock = () => now.getTime()
  const account = await createAccount(db)
  const orderId = await insertPaidTopUp(db, account, credits)
  const outbox = { fail: false }
  const enqueue: typeof enqueueEvent = async (tx, event) => {
    if (outbox.fail) throw new Error('Outbox write interrupted')
    await enqueueEvent(tx, event)
  }
  const grants = new BillingGrants({ dueMembership: async () => null, enqueueEvent })
  const reserves = new BillingReserves({ entitlement: async () => ({ tier: 'free', version: 1n }), enqueueEvent, clock })
  const settlements = new BillingSettlements({ db, enqueueEvent: enqueue, clock, maxHoldMs: 600_000 })
  const ledger: Ledger<BillingTransaction> = {
    grant: (...args) => grants.grant(...args),
    reserve: (...args) => reserves.reserve(...args),
    renew: (...args) => settlements.renew(...args),
    settle: (...args) => settlements.settle(...args),
    release: (...args) => settlements.release(...args),
    lookup: (...args) => settlements.lookup(...args),
  }
  const state = () => db.transaction(async tx => {
    const { balance, version } = await lockBillingAccount(tx, account)
    return { balance, version, held: await heldCredits(tx, account) }
  })
  const grant = () => db.transaction(tx => ledger.grant(tx, account, { kind: 'top_up', orderId }))
  return { account, orderId, now, outbox, ledger, state, grant }
}

const settlementRows = (db: CloudDatabase) => db.execute(sql`
  SELECT delta::text, balance_after::text, model, provider, task_kind, usage
  FROM billing.billing_transactions WHERE type = 'settle'`)

const usageRows = (db: CloudDatabase) => db.execute(sql`
  SELECT to_char(month_start, 'YYYY-MM-DD') AS month, metric, quantity::text, credits::text
  FROM billing.account_quota_usage ORDER BY month_start, metric`)

ledgerContract<BillingTransaction>('PostgreSQL ledger', run => withDatabase(async db => {
  await upgrade(db)
  await seedDefaultRules(db)
  const { account, orderId, now, ledger, state } = await fixture(db)
  await run({
    account, orderId, ledger,
    advanceTo: date => { now.setTime(date.getTime()) },
    transact: work => db.transaction(work),
    overview: async (at = now) => {
      const { balance, held } = await state()
      const usage = await monthlyCredits(db, account, at)
      return { balance: String(balance), held: String(held), available: String(balance - held), monthly_usage: String(usage) }
    },
    deltas: async () => {
      const rows = await db.execute<{ delta: string }>(sql`
        SELECT delta::text FROM billing.billing_transactions WHERE account_id = ${account}`)
      return rows.map(row => row.delta)
    },
  })
}), !hasPostgres)

it.skipIf(!hasPostgres)('commits one terminal state when many workers race and hands identical retries the same receipt', () =>
  withDatabase(async db => {
    await upgrade(db)
    await seedDefaultRules(db)
    const { account, ledger, state, grant } = await fixture(db)
    await grant()
    for (let round = 0; round < 8; round++) {
      const before = await state()
      const ref = media()
      const { holdId } = await db.transaction(tx => ledger.reserve(tx, account, ref, 1n, image, { images: 10n }))
      const settle = () => db.transaction(tx => ledger.settle(tx, holdId, { images: 4n }, 'receipt'))
      const release = () => db.transaction(tx => ledger.release(tx, holdId, 'cancelled_unbilled'))
      // Alternate the starting order so each side gets to the lock first in some rounds.
      const attempts = round % 2 ? [settle, release] : [release, settle]
      const groups = await Promise.all(attempts.map(run => Promise.allSettled([run(), run(), run()])))
      const [settled, released] = round % 2 ? [groups[0]!, groups[1]!] : [groups[1]!, groups[0]!]
      const statuses = [settled, released].map(group => new Set(group.map(result => result.status)))
      expect(statuses.map(group => group.size)).toEqual([1, 1])
      const paid = statuses[0]!.has('fulfilled')
      expect(statuses[1]!.has('fulfilled')).toBe(!paid)
      const winners = (paid ? settled : released).map(result => result.status === 'fulfilled' && result.value)
      expect(new Set(winners.map(receipt => JSON.stringify(receipt, (_, value: unknown) =>
        typeof value === 'bigint' ? String(value) : value))).size).toBe(1)
      for (const loser of paid ? released : settled) {
        expect(loser).toMatchObject({ reason: { code: 'HUA_BILLING_HOLD_CONFLICT' } })
      }
      expect(await ledger.lookup(account, ref)).toMatchObject({ status: paid ? 'settled' : 'released' })
      expect(await state()).toEqual({
        balance: before.balance - (paid ? 4n : 0n), held: 0n, version: before.version + 2n,
      })
    }
    const charged = 100n - (await state()).balance
    expect(BigInt((await settlementRows(db)).length) * 4n).toBe(charged)
    expect(await monthlyCredits(db, account, start)).toBe(charged)
    expect(await readEvents(db, account)).toHaveLength(17)
  }))

it.skipIf(!hasPostgres)('charges at the frozen rates, keeps the hold on unreliable usage and totals each metric by month', () =>
  withDatabase(async db => {
    await upgrade(db)
    await seedDefaultRules(db)
    const { account, ledger, state, grant } = await fixture(db, '9007199254740993')
    await grant()
    const ref = { kind: 'llm', id: uuidv7() } as const
    const hold = await db.transaction(tx =>
      ledger.reserve(tx, account, ref, 1n, llm, { input_tokens: 10n, output_tokens: 5n }))
    expect(hold.H).toBe(25n)
    await db.transaction(tx => putPricingRule(tx, 'free-llm-input_tokens', {
      expected_version: '1',
      rule: {
        task_kind: 'llm', metric: 'input_tokens', provider: 'fake', model: 'default', tier: 'free',
        unit: '1', unit_price: '9', starts_at: '1970-01-01T00:00:00.000Z', ends_at: null,
      },
    }))
    const usage = { input_tokens: 10n, cached_tokens: 4n, output_tokens: 3n }
    const settle = (actual: Parameters<typeof ledger.settle>[2], provider = 'receipt') =>
      db.transaction(tx => ledger.settle(tx, hold.holdId, actual, provider))

    const before = await state()
    for (const unreliable of [
      {}, { input_tokens: 10n, output_tokens: 3n }, { ...usage, images: 1n }, { ...usage, input_tokens: 11n },
      { ...usage, cached_tokens: 11n }, { ...usage, output_tokens: 6n }, { ...usage, output_tokens: -1n },
    ]) {
      await expect(settle(unreliable)).rejects.toMatchObject({ code: 'HUA_BILLING_HOLD_CONFLICT' })
    }
    await expect(settle(usage, ' ')).rejects.toMatchObject({ code: 'HUA_API_BAD_REQUEST' })
    for (const unknown of [uuidv7(), 'invalid']) {
      await expect(db.transaction(tx => ledger.settle(tx, unknown, usage, 'receipt')))
        .rejects.toMatchObject({ code: 'HUA_API_BAD_REQUEST' })
      await expect(db.transaction(tx => ledger.release(tx, unknown, 'failed_unbilled')))
        .rejects.toMatchObject({ code: 'HUA_API_BAD_REQUEST' })
    }
    expect(await state()).toEqual(before)

    const paid = await settle(usage) // 6 input at 2, 4 cached at 1, 3 output at 1
    expect(paid).toMatchObject({ status: 'settled', C: 19n, releasedAmount: 6n })
    expect(await settle({ output_tokens: 3n, cached_tokens: 4n, input_tokens: 10n })).toEqual(paid)
    await expect(settle({ ...usage, cached_tokens: 5n })).rejects.toMatchObject({ code: 'HUA_BILLING_HOLD_CONFLICT' })
    expect(await ledger.lookup(account, ref)).toEqual({ ...hold, ...paid })
    expect([...await settlementRows(db)]).toEqual([{
      delta: '-19', balance_after: '9007199254740974', model: 'sample', provider: 'fake', task_kind: 'llm',
      usage: [
        { metric: 'input_tokens', quantity: '6' }, { metric: 'cached_tokens', quantity: '4' },
        { metric: 'output_tokens', quantity: '3' },
      ],
    }])

    const next = await db.transaction(tx =>
      ledger.reserve(tx, account, { kind: 'llm', id: uuidv7() }, 1n, llm, { input_tokens: 1n, output_tokens: 1n }))
    await db.transaction(tx =>
      ledger.settle(tx, next.holdId, { input_tokens: 1n, cached_tokens: 0n, output_tokens: 0n }, 'next'))
    const free = await db.transaction(tx => ledger.reserve(tx, account, media(), 1n, image, { images: 5n }))
    expect(await db.transaction(tx => ledger.settle(tx, free.holdId, { images: 0n }, 'free')))
      .toMatchObject({ C: 0n, releasedAmount: 5n })
    expect([...await usageRows(db)]).toEqual([
      { month: '2026-12-01', metric: 'cached_tokens', quantity: '4', credits: '4' },
      { month: '2026-12-01', metric: 'images', quantity: '0', credits: '0' },
      { month: '2026-12-01', metric: 'input_tokens', quantity: '7', credits: '21' },
      { month: '2026-12-01', metric: 'output_tokens', quantity: '3', credits: '3' },
    ])
    expect(await monthlyCredits(db, account, start)).toBe(28n)
    expect(await monthlyCredits(db, await createAccount(db), start)).toBe(0n)
    expect(await state()).toMatchObject({ balance: 9007199254740965n, held: 0n })
  }))

it.skipIf(!hasPostgres)('rolls back every write when the outbox or the gateway fails after a terminal transition', () =>
  withDatabase(async db => {
    await upgrade(db)
    await seedDefaultRules(db)
    const { account, outbox, ledger, state, grant } = await fixture(db)
    await grant()
    const ref = media()
    const hold = await db.transaction(tx => ledger.reserve(tx, account, ref, 1n, image, { images: 10n }))
    const before = await state()
    const settle = (tx: BillingTransaction) => ledger.settle(tx, hold.holdId, { images: 4n }, 'receipt')
    const release = (tx: BillingTransaction) => ledger.release(tx, hold.holdId, 'failed_unbilled')
    for (const close of [settle, release]) {
      outbox.fail = true
      await expect(db.transaction(async tx => { await close(tx) })).rejects.toThrow('Outbox write interrupted')
      outbox.fail = false
      await expect(db.transaction(async tx => {
        await close(tx)
        throw new Error('Gateway write interrupted')
      })).rejects.toThrow('Gateway write interrupted')
      expect(await state()).toEqual(before)
      expect(await ledger.lookup(account, ref)).toEqual({ ...hold, status: 'held' })
      expect(await settlementRows(db)).toHaveLength(0)
      expect(await usageRows(db)).toHaveLength(0)
      expect(await readEvents(db, account)).toHaveLength(2)
    }
    expect(await db.transaction(settle)).toMatchObject({ C: 4n })
  }))

it.skipIf(!hasPostgres)('settles a hold created before the outcome migration and rejects a terminal state without one', () =>
  withDatabase(async db => {
    const entries = journal.entries.slice(0, journal.entries.findIndex(entry => entry.tag === '0009_hold_outcomes'))
    const folder = await mkdtemp(join(tmpdir(), 'hua-settle-upgrade-'))
    try {
      await mkdir(join(folder, 'meta'))
      await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }))
      for (const { tag } of entries) await copyFile(join(migrationsFolder, tag + '.sql'), join(folder, tag + '.sql'))
      await migrate(db, { migrationsFolder: folder })
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
    const { account, ledger, state, grant } = await fixture(db)
    await grant()
    // Current code cannot write to the earlier tables, so store the hold as that version did.
    const holdId = uuidv7()
    const [created, expires] = ['2026-12-20T00:00:00.000Z', '2026-12-20T00:01:00.000Z']
    const request = {
      entitlement_version: '1', model: { model: 'sample', provider: 'fake', task_kind: 'image' },
      limits: { images: '10' }, price_version: '1', expires_at: expires,
    }
    const rule = {
      task_kind: 'image', metric: 'images', provider: 'fake', model: 'default', tier: 'free',
      unit: '1', unit_price: '1', starts_at: '1970-01-01T00:00:00.000Z', ends_at: null,
    }
    await db.execute(sql`
      INSERT INTO billing.billing_holds
        (id, account_id, call_kind, call_id, amount, request, rules_snapshot, created_at, expires_at)
      VALUES (${holdId}, ${account}, 'media', ${uuidv7()}, 10, ${JSON.stringify(request)}::jsonb,
              ${JSON.stringify([rule])}::jsonb, ${created}, ${expires})`)
    await upgrade(db)
    await expect(db.execute(sql`UPDATE billing.billing_holds SET status = 'released'`).execute()).rejects.toThrow()
    expect(await db.transaction(tx => ledger.settle(tx, holdId, { images: 10n }, 'receipt')))
      .toMatchObject({ C: 10n, releasedAmount: 0n })
    expect(await state()).toMatchObject({ balance: 90n, held: 0n })
  }))

it('requires a positive whole number for the longest hold', () => {
  for (const maxHoldMs of [0, -1, 1.5]) {
    expect(() => new BillingSettlements({ db: undefined as never, enqueueEvent, maxHoldMs })).toThrow(RangeError)
  }
})
