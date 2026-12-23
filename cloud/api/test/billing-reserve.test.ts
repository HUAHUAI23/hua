import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import journal from '../drizzle/meta/_journal.json'
import { lockBillingAccount, type BillingTransaction } from '../src/billing/account.ts'
import { BillingGrants } from '../src/billing/grant.ts'
import {
  BillingError,
  BillingReserves,
  heldCredits,
  holdRequestSchema,
  holdRulesSnapshotSchema,
} from '../src/billing/reserve.ts'
import type { PricingRule } from '../src/contracts/billing.ts'
import type { Model } from '../src/contracts/ledger.ts'
import { domainEvent, type DomainEvent } from '../src/contracts/platform.ts'
import { createDatabase, type CloudDatabase } from '../src/db/client.ts'
import { enqueueEvent } from '../src/ops/events.ts'
import { putPricingRule } from '../src/pricing/admin.ts'
import { charge, metrics } from '../src/pricing/quote.ts'
import { createAccount } from './billing-fixture.ts'
import { FakeLedger } from './fake-ledger.ts'
import { hasPostgres, migrationsFolder, upgrade, withDatabase } from './postgres.ts'
import { llmCall, mediaCall, reserveContract, sampleImage } from './reserve-contract.ts'

async function seedDefaultRules(db: CloudDatabase, tier = 'free') {
  await db.transaction(async tx => {
    for (const [task_kind, entries] of Object.entries(metrics)) {
      for (const metric of entries) {
        const rule: PricingRule = {
          task_kind,
          metric,
          provider: 'fake',
          model: 'default',
          tier,
          unit: metric === 'milliseconds' ? '1000' : '1',
          unit_price: metric === 'input_tokens' ? '2' : '1',
          starts_at: '1970-01-01T00:00:00.000Z',
          ends_at: null,
        }
        await putPricingRule(tx, `${tier}-${task_kind}-${metric}`, { expected_version: '0', rule })
      }
    }
  })
}

async function insertPaidTopUp(db: CloudDatabase, account: string, credits: string, orderId = uuidv7()) {
  const snapshot = JSON.stringify({
    kind: 'credit_top_up',
    product_id: 'pack',
    version: '1',
    price_minor: '50',
    currency: 'CNY',
    method_ids: ['alipay'],
    credits,
  })
  await db.execute(sql`
    INSERT INTO billing.billing_top_ups
      (id, account_id, product_id, snapshot, amount_minor, status, idempotency_key, request_digest, expires_at)
    VALUES (${orderId}, ${account}, 'pack', ${snapshot}::jsonb, 50, 'paid', ${orderId}, 'digest', now())`)
  return orderId
}

async function readEvents(db: CloudDatabase, account: string): Promise<DomainEvent[]> {
  const rows = await db.execute<{ payload: unknown }>(sql`
    SELECT payload FROM ops.domain_events
    WHERE account_id = ${account}
    ORDER BY version ASC`)
  return rows.map(row => domainEvent.parse(row.payload))
}

let sharedContractDbPromise: Promise<{ db: CloudDatabase; close: () => Promise<void> }> | undefined

function getSharedContractDb() {
  if (!sharedContractDbPromise) {
    sharedContractDbPromise = (async () => {
      const adminUrl = process.env.HUA_CLOUD_TEST_DATABASE_URL
      if (!adminUrl) throw new Error('Set HUA_CLOUD_TEST_DATABASE_URL to run PostgreSQL tests')
      const admin = createDatabase(adminUrl)
      const name = 'reserve_contract_' + crypto.randomUUID().replaceAll('-', '')
      const url = new URL(adminUrl)
      url.pathname = '/' + name
      await admin.db.execute(sql`create database ${sql.identifier(name)}`)
      const database = createDatabase(url.href)
      try {
        await upgrade(database.db)
        await seedDefaultRules(database.db)
        await database.db.transaction(tx =>
          putPricingRule(tx, 'rollover-image', {
            expected_version: '0',
            rule: {
              task_kind: 'image',
              metric: 'images',
              provider: 'fake',
              model: 'sample',
              tier: 'free',
              unit: '1',
              unit_price: '3',
              starts_at: '2027-01-01T00:00:00.000Z',
              ends_at: null,
            },
          }),
        )
      } catch (error) {
        await database.close()
        await admin.db.execute(sql`drop database ${sql.identifier(name)}`)
        await admin.close()
        throw error
      }
      return {
        db: database.db,
        close: async () => {
          try {
            await database.close()
          } finally {
            try {
              await admin.db.execute(sql`drop database ${sql.identifier(name)}`)
            } finally {
              await admin.close()
            }
          }
        },
      }
    })()
  }
  return sharedContractDbPromise
}

afterAll(async () => {
  if (sharedContractDbPromise) {
    const shared = await sharedContractDbPromise
    await shared.close()
  }
})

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

reserveContract<BillingTransaction>(
  'PostgreSQL ledger reserve contract',
  async () => {
    const { db } = await getSharedContractDb()
    const start = new Date('2026-12-31T23:59:45.000Z')
    const rollover = new Date('2027-01-01T00:00:00.000Z')
    const now = new Date(start)
    const account = await createAccount(db)
    const orderId = await insertPaidTopUp(db, account, '100')
    let access: { tier: string; version: bigint } | null = { tier: 'free', version: 1n }
    const grants = new BillingGrants({ dueMembership: async () => null, enqueueEvent })
    const reserves = new BillingReserves({
      entitlement: async (_tx, accountId, model) =>
        accountId === account && model.model === 'sample' ? access : null,
      enqueueEvent,
      clock: () => now.getTime(),
    })
    return {
      account,
      orderId,
      ledger: {
        grant: (tx, accountId, source) => grants.grant(tx, accountId, source),
        reserve: (tx, accountId, ref, version, model, limits) =>
          reserves.reserve(tx, accountId, ref, version, model, limits),
      },
      start,
      rollover,
      advanceTo: date => {
        now.setTime(date.getTime())
      },
      transact: run => db.transaction(run),
      state: () =>
        db.transaction(async tx => {
          const locked = await lockBillingAccount(tx, account)
          const held = await heldCredits(tx, account)
          return { balance: locked.balance, held, available: locked.balance - held }
        }),
      events: () => readEvents(db, account),
      bumpEntitlementVersion: async () => {
        if (access) access = { ...access, version: access.version + 1n }
      },
      revokeEntitlement: async () => {
        access = null
      },
    }
  },
  { skip: !hasPostgres },
)

it.skipIf(!hasPostgres)(
  'prevents overdraft across multi-device concurrency, ignores released holds in held sum and preserves terminal replay',
  () =>
    withDatabase(async db => {
      await upgrade(db)
      await seedDefaultRules(db)
      const account = await createAccount(db)
      const orderId = await insertPaidTopUp(db, account, '100')
      const now = Date.parse('2026-12-23T12:00:00.000Z')
      const grants = new BillingGrants({ dueMembership: async () => null, enqueueEvent })
      const reserves = new BillingReserves({
        entitlement: async () => ({ tier: 'free', version: 1n }),
        enqueueEvent,
        clock: () => now,
      })
      await db.transaction(tx => grants.grant(tx, account, { kind: 'top_up', orderId }))

      const calls = Array.from({ length: 6 }, () => mediaCall())
      const outcomes = await Promise.allSettled(
        calls.map(ref =>
          db.transaction(tx => reserves.reserve(tx, account, ref, 1n, sampleImage, { images: 30n })),
        ),
      )
      const succeeded = outcomes.filter(item => item.status === 'fulfilled')
      const rejected = outcomes.filter(item => item.status === 'rejected')
      expect(succeeded).toHaveLength(3)
      expect(rejected).toHaveLength(3)
      for (const failure of rejected) {
        expect(failure.reason).toMatchObject({ code: 'HUA_BILLING_INSUFFICIENT' })
      }

      const firstWinnerIndex = outcomes.findIndex(item => item.status === 'fulfilled')
      const winnerRef = calls[firstWinnerIndex]!
      const winnerReceipt = succeeded[0]!.value

      await db.execute(sql`
        UPDATE billing.billing_holds
        SET status = 'released', expires_at = ${new Date(now + 300_000).toISOString()}
        WHERE id = ${winnerReceipt.holdId}`)

      const replayedAfterRelease = await db.transaction(tx =>
        reserves.reserve(tx, account, winnerRef, 1n, sampleImage, { images: 30n }),
      )
      expect(replayedAfterRelease).toEqual(winnerReceipt)
      await expect(
        db.transaction(tx => reserves.reserve(tx, account, winnerRef, 1n, sampleImage, { images: 10n })),
      ).rejects.toMatchObject({ code: 'HUA_BILLING_HOLD_CONFLICT' })

      const [releasedRow] = await db.execute<{ status: string }>(sql`
        SELECT status FROM billing.billing_holds WHERE id = ${winnerReceipt.holdId}`)
      expect(releasedRow?.status).toBe('released')

      const replacement = await db.transaction(tx =>
        reserves.reserve(tx, account, mediaCall(), 1n, sampleImage, { images: 40n }),
      )
      expect(replacement.H).toBe(40n)

      const summary = await db.transaction(async tx => ({
        account: await lockBillingAccount(tx, account),
        held: await heldCredits(tx, account),
      }))
      expect(summary.account).toMatchObject({ balance: 100n, version: 5n })
      expect(summary.held).toBe(100n)
    }),
)

it.skipIf(!hasPostgres)(
  'recomputes quotes inside the account lock with exact rational rounding, higher-rate cache bounds and tier isolation',
  () =>
    withDatabase(async db => {
      await upgrade(db)
      const baseStart = '2026-01-01T00:00:00.000Z'
      await db.transaction(async tx => {
        await putPricingRule(tx, 'llm-in', {
          expected_version: '0',
          rule: {
            provider: 'vendor',
            model: 'chat',
            tier: 'pro',
            task_kind: 'llm',
            metric: 'input_tokens',
            unit: '5',
            unit_price: '2',
            starts_at: baseStart,
            ends_at: null,
          },
        })
        await putPricingRule(tx, 'llm-cache', {
          expected_version: '0',
          rule: {
            provider: 'vendor',
            model: 'chat',
            tier: 'pro',
            task_kind: 'llm',
            metric: 'cached_tokens',
            unit: '5',
            unit_price: '4',
            starts_at: baseStart,
            ends_at: null,
          },
        })
        await putPricingRule(tx, 'llm-out', {
          expected_version: '0',
          rule: {
            provider: 'vendor',
            model: 'chat',
            tier: 'pro',
            task_kind: 'llm',
            metric: 'output_tokens',
            unit: '3',
            unit_price: '1',
            starts_at: baseStart,
            ends_at: null,
          },
        })
      })

      const account = await createAccount(db)
      const orderId = await insertPaidTopUp(db, account, '50')
      const now = Date.parse('2026-06-01T00:00:00.000Z')
      let tier = 'pro'
      const grants = new BillingGrants({ dueMembership: async () => null, enqueueEvent })
      const reserves = new BillingReserves({
        entitlement: async () => ({ tier, version: 1n }),
        enqueueEvent,
        clock: () => now,
      })
      await db.transaction(tx => grants.grant(tx, account, { kind: 'top_up', orderId }))

      const model: Model = { model: 'chat', provider: 'vendor', taskKind: 'llm' }
      const ref = llmCall()
      // Cache rate (4/5) exceeds uncached input rate (2/5), so upper bound is ceil(1 * 4/5 + 4 * 1/3) = ceil(32/15) = 3.
      const hold = await db.transaction(tx =>
        reserves.reserve(tx, account, ref, 1n, model, { input_tokens: 1n, output_tokens: 4n }),
      )
      expect(hold.H).toBe(3n)

      let releaseHolder!: () => void
      let lockAcquired!: () => void
      const acquired = new Promise<void>(resolve => {
        lockAcquired = resolve
      })
      const blocker = db.transaction(async tx => {
        await lockBillingAccount(tx, account)
        lockAcquired()
        await new Promise<void>(resolve => {
          releaseHolder = resolve
        })
      })
      await acquired

      const staleAttempt = db.transaction(tx =>
        reserves.reserve(
          tx,
          account,
          llmCall(),
          1n,
          { ...model, priceVersion: hold.priceVersion },
          { input_tokens: 1n, output_tokens: 4n },
        ),
      )
      await db.transaction(tx =>
        putPricingRule(tx, 'llm-out', {
          expected_version: '1',
          rule: {
            provider: 'vendor',
            model: 'chat',
            tier: 'pro',
            task_kind: 'llm',
            metric: 'output_tokens',
            unit: '3',
            unit_price: '9',
            starts_at: baseStart,
            ends_at: null,
          },
        }),
      )
      releaseHolder()
      await blocker
      await expect(staleAttempt).rejects.toMatchObject({ code: 'HUA_PRICING_CHANGED' })

      const [stored] = await db.execute<{ rules_snapshot: unknown }>(sql`
        SELECT rules_snapshot FROM billing.billing_holds WHERE id = ${hold.holdId}`)
      const frozenRules = holdRulesSnapshotSchema.parse(stored?.rules_snapshot)
      expect(charge(frozenRules, { input_tokens: 1n, cached_tokens: 0n, output_tokens: 1n }).H).toBe(1n)

      tier = 'free'
      await expect(
        db.transaction(tx => reserves.reserve(tx, account, llmCall(), 1n, model, { input_tokens: 1n, output_tokens: 1n })),
      ).rejects.toMatchObject({ code: 'HUA_PRICING_MISSING' })

      tier = 'pro'
      await expect(
        db.transaction(tx =>
          reserves.reserve(tx, 'invalid-uuid', llmCall(), 1n, model, { input_tokens: 1n, output_tokens: 1n }),
        ),
      ).rejects.toMatchObject({ code: 'HUA_API_BAD_REQUEST' })
      await expect(
        db.transaction(tx =>
          reserves.reserve(tx, account, { kind: 'media', id: uuidv7() }, 1n, model, { input_tokens: 1n, output_tokens: 1n }),
        ),
      ).rejects.toMatchObject({ code: 'HUA_API_BAD_REQUEST' })
      await expect(
        db.transaction(tx =>
          reserves.reserve(tx, account, llmCall(), 0n, model, { input_tokens: 1n, output_tokens: 1n }),
        ),
      ).rejects.toMatchObject({ code: 'HUA_API_BAD_REQUEST' })
      await expect(
        db.transaction(tx =>
          reserves.reserve(tx, account, llmCall(), 1n, model, {
            input_tokens: 1n,
            cached_tokens: 0n,
            output_tokens: 1n,
          }),
        ),
      ).rejects.toMatchObject({ code: 'HUA_API_BAD_REQUEST' })
    }),
)

it.skipIf(!hasPostgres)(
  'upgrades M0 accounts idempotently, isolates accounts, round-trips int64 bounds and rolls back interrupted holds',
  () =>
    withDatabase(async db => {
      const folder = await mkdtemp(join(tmpdir(), 'hua-reserve-m0-'))
      try {
        await mkdir(join(folder, 'meta'))
        await writeFile(
          join(folder, 'meta/_journal.json'),
          JSON.stringify({ ...journal, entries: journal.entries.slice(0, 1) }),
        )
        await copyFile(join(migrationsFolder, '0001_identity.sql'), join(folder, '0001_identity.sql'))
        await migrate(db, { migrationsFolder: folder })
      } finally {
        await rm(folder, { recursive: true, force: true })
      }

      const m0User = uuidv7()
      const m0Account = uuidv7()
      await db.execute(sql`INSERT INTO identity.users (id, email, display_name) VALUES (${m0User}, 'm0@example.test', 'M0')`)
      await db.execute(sql`INSERT INTO identity.accounts (id, owner_user_id) VALUES (${m0Account}, ${m0User})`)

      await upgrade(db)
      const migrationsBefore = await db.execute(sql`SELECT * FROM drizzle.__drizzle_migrations ORDER BY id`)
      await upgrade(db)
      expect(await db.execute(sql`SELECT * FROM drizzle.__drizzle_migrations ORDER BY id`)).toEqual(migrationsBefore)

      await seedDefaultRules(db)
      const otherAccount = await createAccount(db)
      const largeCredits = '9007199254740993'
      const orderId = await insertPaidTopUp(db, m0Account, largeCredits)
      const largeEntitlement = 9007199254740995n
      const now = Date.parse('2026-12-23T15:00:00.000Z')
      let failEnqueue = false

      const grants = new BillingGrants({ dueMembership: async () => null, enqueueEvent })
      const reserves = new BillingReserves({
        entitlement: async () => ({ tier: 'free', version: largeEntitlement }),
        enqueueEvent: async (tx, event) => {
          if (failEnqueue) throw new Error('Outbox write interrupted')
          await enqueueEvent(tx, event)
        },
        clock: () => now,
      })

      await db.transaction(tx => grants.grant(tx, m0Account, { kind: 'top_up', orderId }))

      const sharedCallId = uuidv7()
      await expect(
        db.transaction(tx =>
          reserves.reserve(tx, otherAccount, { kind: 'media', id: sharedCallId }, largeEntitlement, sampleImage, {
            images: 1n,
          }),
        ),
      ).rejects.toMatchObject({ code: 'HUA_BILLING_INSUFFICIENT' })

      await db.transaction(async tx => {
        await lockBillingAccount(tx, m0Account)
        await lockBillingAccount(tx, otherAccount)
      })
      await db.transaction(async tx => {
        await lockBillingAccount(tx, m0Account)
        const unlocked = await db.execute(sql`
          SELECT account_id FROM billing.credit_balances WHERE account_id = ${otherAccount} FOR UPDATE SKIP LOCKED`)
        expect(unlocked).toHaveLength(1)
      })

      failEnqueue = true
      await expect(
        db.transaction(tx =>
          reserves.reserve(tx, m0Account, { kind: 'media', id: sharedCallId }, largeEntitlement, sampleImage, {
            images: 10n,
          }),
        ),
      ).rejects.toThrow('Outbox write interrupted')
      failEnqueue = false

      await expect(
        db.transaction(async tx => {
          await reserves.reserve(tx, m0Account, { kind: 'media', id: sharedCallId }, largeEntitlement, sampleImage, {
            images: 10n,
          })
          throw new Error('Gateway task write interrupted')
        }),
      ).rejects.toThrow('Gateway task write interrupted')

      expect(await db.execute(sql`SELECT * FROM billing.billing_holds`)).toHaveLength(0)
      expect(await readEvents(db, m0Account)).toHaveLength(1)

      const largeHoldAmount = 9007199254740991n
      const committed = await db.transaction(tx =>
        reserves.reserve(tx, m0Account, { kind: 'media', id: sharedCallId }, largeEntitlement, sampleImage, {
          images: largeHoldAmount,
        }),
      )
      expect(committed.H).toBe(largeHoldAmount)
      expect(committed.expiresAt.toISOString()).toBe('2026-12-23T15:01:00.000Z')

      const otherOrder = await insertPaidTopUp(db, otherAccount, '5')
      await db.transaction(tx => grants.grant(tx, otherAccount, { kind: 'top_up', orderId: otherOrder }))
      const otherHold = await db.transaction(tx =>
        reserves.reserve(tx, otherAccount, { kind: 'media', id: sharedCallId }, largeEntitlement, sampleImage, {
          images: 5n,
        }),
      )
      expect(otherHold.holdId).not.toBe(committed.holdId)
      expect(otherHold.H).toBe(5n)

      await expect(
        db.transaction(tx =>
          reserves.reserve(tx, m0Account, mediaCall(), largeEntitlement, sampleImage, {
            images: 9223372036854775808n,
          }),
        ),
      ).rejects.toMatchObject({ code: 'HUA_API_BAD_REQUEST' })

      const finalState = await db.transaction(async tx => ({
        account: await lockBillingAccount(tx, m0Account),
        held: await heldCredits(tx, m0Account),
      }))
      expect(finalState.account).toEqual({
        accountId: m0Account,
        balance: 9007199254740993n,
        version: 2n,
      })
      expect(finalState.held).toBe(9007199254740991n)
      expect(finalState.account.balance - finalState.held).toBe(2n)
    }),
)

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
