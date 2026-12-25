import { expect, it } from 'bun:test'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import journal from '../drizzle/meta/_journal.json'
import type { CloudDatabase } from '../src/db/client.ts'
import { accounts, users } from '../src/db/schema.ts'
import { grantAccountAddon, grantMembershipPeriod, type MembershipPlan } from '../src/growth/periods.ts'
import { productForOrder, putProduct } from '../src/growth/products.ts'
import { GrowthSchedule, type FailedWork } from '../src/growth/schedule.ts'
import { publishGrowthProducts } from './growth-fixture.ts'
import { setupOrders } from './orders-fixture.ts'
import { buy, callback, deliver, granted } from './payments-fixture.ts'
import { hasPostgres, migrationsFolder, upgrade, withDatabase } from './postgres.ts'

const at = (iso: string) => new Date(iso + 'Z')

async function createAccount(db: CloudDatabase) {
  const [userId, accountId] = [uuidv7(), uuidv7()]
  await db.insert(users).values({ id: userId, email: userId + '@example.test', displayName: 'Member' })
  await db.insert(accounts).values({ id: accountId, ownerUserId: userId })
  return accountId
}

async function publish(db: CloudDatabase, id: string, months: number, credits: string) {
  const product = {
    kind: 'membership' as const, tier: 'studio', period_months: months, features: ['video'], price_minor: '3000',
    currency: 'CNY' as const, method_ids: ['alipay' as const],
    quotas: { monthly_credits: credits, concurrency: 3, space_quota_bytes: '500' },
  }
  const snapshot = await db.transaction(async tx => {
    const { version } = await putProduct(tx, id, { product, expected_version: '0', enabled: true })
    return productForOrder(tx, id, version)
  })
  if (snapshot.kind !== 'membership') throw new Error('Unexpected product kind')
  return snapshot
}

async function subscribe(db: CloudDatabase, accountId: string, product: MembershipPlan, now: Date) {
  const source = { kind: 'order' as const, orderId: uuidv7() }
  return (await db.transaction(tx => grantMembershipPeriod(tx, { accountId, product, source, now }))).periodId
}

/** Runs two instances side by side until neither finds due work. */
function workers(db: CloudDatabase, maxAttempts = 6) {
  const alerts: [FailedWork, string][] = []
  const options = { maxAttempts, async alert(work: FailedWork, code: string) { alerts.push([work, code]) } }
  const instances = [new GrowthSchedule(db, options), new GrowthSchedule(db, options)]
  async function run(now?: Date) {
    let found: number[]
    do found = await Promise.all(instances.map(instance => instance.advance(now)))
    while (found.some(count => count > 0))
  }
  return { run, alerts }
}

/** Posted months of an account as `periodId month`, in the order they were posted. */
async function posted(db: CloudDatabase, accountId: string) {
  const rows = await db.execute<{ ref_id: string; month_index: number }>(sql`
    SELECT ref_id, month_index FROM billing.billing_transactions WHERE account_id = ${accountId}
    ORDER BY balance_after`)
  return rows.map(row => row.ref_id + ' ' + row.month_index)
}

async function balance(db: CloudDatabase, accountId: string) {
  const [row] = await db.execute<{ balance: string }>(sql`
    SELECT balance::text FROM billing.credit_balances WHERE account_id = ${accountId}`)
  return row?.balance ?? '0'
}

/** Announced space quota and next change time, in version order. */
async function announced(db: CloudDatabase, accountId: string) {
  const rows = await db.execute<{ space: string; next: string | null }>(sql`
    SELECT payload->>'space_quota_bytes' AS space, payload->>'next_change_at' AS next FROM ops.domain_events
    WHERE account_id = ${accountId} AND payload->>'type' = 'growth.entitlements_changed' ORDER BY version`)
  return rows.map(row => [row.space, row.next])
}

async function schedule(db: CloudDatabase, periodId: string) {
  const [row] = await db.execute<{ months: number; due: Date | string | null; attempts: number; code: string | null }>(sql`
    SELECT granted_months AS months, grant_due_at AS due, grant_attempts AS attempts, grant_error_code AS code
    FROM growth.membership_periods WHERE id = ${periodId}`)
  if (!row) throw new Error('Missing period')
  return { ...row, due: row.due && new Date(row.due).toISOString() }
}

const months = (periodId: string, count: number) => Array.from({ length: count }, (_, index) => periodId + ' ' + (index + 1))

it.skipIf(!hasPostgres)('posts each month once and catches up on the months and renewals missed while down', () => withDatabase(async db => {
  await upgrade(db)
  const annual = await publish(db, 'annual', 12, '100')
  const monthly = await publish(db, 'monthly', 1, '7')
  const accountId = await createAccount(db)
  const first = await subscribe(db, accountId, annual, at('2027-01-31T08:00:00'))
  const renewal = await subscribe(db, accountId, monthly, at('2027-02-01T00:00:00'))
  const { run, alerts } = workers(db)

  await run(at('2027-01-31T08:00:00'))
  expect(await posted(db, accountId)).toEqual(months(first, 1))
  await run(at('2027-02-28T07:59:59.999'))
  expect(await posted(db, accountId)).toEqual(months(first, 1))
  expect(await schedule(db, first)).toMatchObject({ months: 1, due: '2027-02-28T08:00:00.000Z' })
  expect(await schedule(db, renewal)).toMatchObject({ months: 0, due: '2028-01-31T08:00:00.000Z' })

  // Down over March and April. Short months clamp and the anchor day returns.
  await run(at('2027-04-30T08:00:00'))
  expect(await posted(db, accountId)).toEqual(months(first, 4))
  expect(await schedule(db, first)).toMatchObject({ months: 4, due: '2027-05-31T08:00:00.000Z' })

  // Down past the end of both periods. The renewal was paid for, so its month is still posted.
  await run(at('2028-03-15T00:00:00'))
  expect((await posted(db, accountId)).sort()).toEqual([...months(first, 12), renewal + ' 1'].sort())
  expect(await balance(db, accountId)).toBe('1207')
  expect(await schedule(db, first)).toEqual({ months: 12, due: null, attempts: 0, code: null })
  expect(await schedule(db, renewal)).toEqual({ months: 1, due: null, attempts: 0, code: null })
  expect((await announced(db, accountId)).at(-1)).toEqual(['0', null])
  expect(alerts).toEqual([])
}))

it.skipIf(!hasPostgres)('announces membership and add-on expiries and renewal starts as they fall due', () => withDatabase(async db => {
  await upgrade(db)
  const { membership, addon } = await publishGrowthProducts(db)
  const accountId = await createAccount(db)
  await subscribe(db, accountId, membership, at('2027-01-10T00:00:00'))
  await db.transaction(tx => grantAccountAddon(tx, {
    accountId, product: addon, source: { kind: 'order', orderId: uuidv7() }, now: at('2027-01-20T00:00:00'),
  }))
  await subscribe(db, accountId, membership, at('2027-01-21T00:00:00'))
  const { run } = workers(db)
  const purchases = [['1000', '2027-02-10T00:00:00.000Z'], ['9007199254741995', '2027-02-10T00:00:00.000Z']]

  await run(at('2027-02-09T23:59:59.999'))
  expect(await announced(db, accountId)).toEqual(purchases)
  await run(at('2027-02-10T00:00:00'))
  const renewed = [...purchases, ['9007199254741995', '2027-02-20T00:00:00.000Z']]
  expect(await announced(db, accountId)).toEqual(renewed)
  expect(await balance(db, accountId)).toBe('2000')
  await run(at('2027-02-20T00:00:00'))
  await run(at('2027-03-10T00:00:00'))
  expect(await announced(db, accountId)).toEqual([...renewed, ['1000', '2027-03-10T00:00:00.000Z'], ['0', null]])
}))

it.skipIf(!hasPostgres)('retries failed work later without holding back other accounts', () => withDatabase(async db => {
  await upgrade(db)
  const { membership } = await publishGrowthProducts(db)
  const [broken, healthy] = [await createAccount(db), await createAccount(db)]
  const now = at('2027-01-10T00:00:00')
  await subscribe(db, broken, membership, now)
  const renewal = await subscribe(db, broken, membership, now)
  await subscribe(db, healthy, membership, now)
  const { run, alerts } = workers(db, 2)
  await run(now)
  await db.execute(sql`UPDATE growth.membership_periods SET snapshot = '{"period_months": 1}' WHERE id = ${renewal}`)

  // The renewal starts: its grant and the account's announcement both fail.
  await run(at('2027-02-10T00:00:00'))
  expect(await balance(db, healthy)).toBe('1000')
  expect((await announced(db, healthy)).at(-1)).toEqual(['0', null])
  expect(await schedule(db, renewal)).toEqual({ months: 0, due: '2027-02-10T00:00:15.000Z', attempts: 1, code: 'HUA_API_INTERNAL' })
  expect(await announced(db, broken)).toHaveLength(1)
  expect(alerts).toEqual([])

  await run(at('2027-02-10T00:00:15'))
  expect(await schedule(db, renewal)).toMatchObject({ due: '2027-02-10T00:00:45.000Z', attempts: 2 })
  expect(alerts.map(([work]) => work)).toEqual([{ accountId: broken, periodId: renewal }, { accountId: broken }])

  await db.execute(sql`UPDATE growth.membership_periods SET snapshot = ${JSON.stringify(membership)}::jsonb WHERE id = ${renewal}`)
  await run(at('2027-02-10T00:01:00'))
  expect(await schedule(db, renewal)).toEqual({ months: 1, due: null, attempts: 0, code: null })
  expect(await balance(db, broken)).toBe('2000')
  expect(await announced(db, broken)).toHaveLength(2)
  const [state] = await db.execute(sql`
    SELECT sync_retry_at, sync_attempts, sync_error_code FROM growth.entitlement_states WHERE account_id = ${broken}`)
  expect(state).toEqual({ sync_retry_at: null, sync_attempts: 0, sync_error_code: null })
}))

it.skipIf(!hasPostgres)('does not repeat the month posted with the payment', () => withDatabase(async db => {
  const setup = await setupOrders(db)
  const { trade } = await buy(setup, db, 'studio')
  expect((await deliver(setup, 'alipay', callback('alipay', trade))).status).toBe(200)
  const paid = await granted(db)
  await workers(db).run()
  expect(await granted(db)).toEqual(paid)
  const [period] = await db.execute<{ id: string }>(sql`SELECT id FROM growth.membership_periods`)
  expect(await schedule(db, period!.id)).toMatchObject({ months: 1, due: null })
}))

it.skipIf(!hasPostgres)('posts the missed months of periods bought before the upgrade', () => withDatabase(async db => {
  const folder = await mkdtemp(join(tmpdir(), 'hua-grants-'))
  try {
    const entries = journal.entries.slice(0, journal.entries.findIndex(entry => entry.tag === '0013_grant_schedule'))
    await mkdir(join(folder, 'meta'))
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }))
    for (const { tag } of entries) await copyFile(join(migrationsFolder, tag + '.sql'), join(folder, tag + '.sql'))
    await migrate(db, { migrationsFolder: folder })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
  const annual = await publish(db, 'annual', 12, '100')
  const free = await publish(db, 'no-credits', 12, '0')
  const insert = async (product: MembershipPlan) => {
    const [accountId, periodId] = [await createAccount(db), uuidv7()]
    await db.execute(sql`
      INSERT INTO growth.membership_periods (id, account_id, tier_id, source, source_id, starts_at, ends_at, snapshot)
      SELECT ${periodId}, ${accountId}, id, 'gift', ${uuidv7()}, '2027-01-15Z', '2028-01-15Z', ${JSON.stringify(product)}::jsonb
      FROM growth.membership_tiers WHERE product_key = ${product.product_id}`)
    return { accountId, periodId }
  }
  const paid = await insert(annual)
  const empty = await insert(free)
  await upgrade(db)
  await upgrade(db)

  await workers(db).run(at('2027-03-20T00:00:00'))
  expect(await posted(db, paid.accountId)).toEqual(months(paid.periodId, 3))
  expect(await posted(db, empty.accountId)).toEqual([])
  expect(await schedule(db, empty.periodId)).toMatchObject({ months: 0, due: null })
}))
