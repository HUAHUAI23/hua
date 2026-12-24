import { expect, it } from 'bun:test'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import journal from '../drizzle/meta/_journal.json'
import { domainEvent } from '../src/contracts/platform.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { dueEntitlementAccounts, grantAccountAddon, grantMembershipPeriod, syncEntitlements } from '../src/growth/periods.ts'
import { publishGrowthProducts } from './growth-fixture.ts'
import { hasPostgres, migrationsFolder, upgrade, withDatabase } from './postgres.ts'

const at = (iso: string) => new Date(iso + 'Z')

/** Announced changes of an account in version order. */
async function changes(db: CloudDatabase, accountId: string) {
  const rows = await db.execute<{ payload: unknown }>(sql`
    SELECT payload FROM ops.domain_events WHERE account_id = ${accountId} ORDER BY version`)
  return rows.map(row => {
    const event = domainEvent.parse(row.payload)
    if (event.type !== 'growth.entitlements_changed') throw new Error('Unexpected event type')
    return [event.version, event.space_quota_bytes, event.next_change_at]
  })
}

it.skipIf(!hasPostgres)('announces every start, purchase and expiry once with the next change time', () => withDatabase(async db => {
  await upgrade(db)
  const { membership, addon } = await publishGrowthProducts(db)
  const accountId = uuidv7()
  const sync = (now: Date) => db.transaction(tx => syncEntitlements(tx, accountId, now))
  const buy = (now: Date, orderId = uuidv7()) =>
    db.transaction(tx => grantMembershipPeriod(tx, { accountId, product: membership, source: { kind: 'order', orderId }, now }))
  const buySpace = (now: Date, orderId = uuidv7()) =>
    db.transaction(tx => grantAccountAddon(tx, { accountId, product: addon, source: { kind: 'order', orderId }, now }))

  await buy(at('2027-01-10T00:00:00'))
  const spaceOrder = uuidv7()
  await buySpace(at('2027-01-20T00:00:00'), spaceOrder)
  const purchased = [
    ['1', '1000', '2027-02-10T00:00:00.000Z'],
    ['2', '9007199254741995', '2027-02-10T00:00:00.000Z'],
  ]
  expect(await changes(db, accountId)).toEqual(purchased)

  // Replaying a grant, queueing a renewal and syncing early change nothing that is in effect.
  await buySpace(at('2027-01-21T00:00:00'), spaceOrder)
  await buy(at('2027-01-22T00:00:00'))
  expect(await sync(at('2027-02-09T23:59:59.999'))).toBeNull()
  expect(await changes(db, accountId)).toEqual(purchased)

  const due = (iso: string, limit = 10) => dueEntitlementAccounts(db, limit, at(iso))
  expect(await due('2027-02-09T23:59:59.999')).toEqual([])
  expect(await due('2027-02-10T00:00:00')).toEqual([accountId])
  // Several workers may pick the same account. Only one announces the change.
  const results = await Promise.all(Array.from({ length: 4 }, () => sync(at('2027-02-10T00:00:00'))))
  expect(results.filter(version => version !== null)).toEqual([3n])
  expect(await due('2027-02-10T00:00:00')).toEqual([])

  expect(await sync(at('2027-02-20T00:00:00'))).toBe(4n)
  expect(await sync(at('2027-03-10T00:00:00'))).toBe(5n)
  expect(await changes(db, accountId)).toEqual([
    ...purchased,
    ['3', '9007199254741995', '2027-02-20T00:00:00.000Z'],
    ['4', '1000', '2027-03-10T00:00:00.000Z'],
    ['5', '0', null],
  ])
  expect(await due('2030-01-01T00:00:00')).toEqual([])
}))

it.skipIf(!hasPostgres)('commits a change with its grant and isolates accounts', () => withDatabase(async db => {
  await upgrade(db)
  const { addon } = await publishGrowthProducts(db)
  const [accountId, other] = [uuidv7(), uuidv7()]
  const now = at('2027-01-31T00:00:00')
  const buy = (owner: string, fail = false) => db.transaction(async tx => {
    await grantAccountAddon(tx, { accountId: owner, product: addon, source: { kind: 'order', orderId: uuidv7() }, now })
    if (fail) throw new Error('Payment rejected')
  })
  await expect(buy(accountId, true)).rejects.toThrow('Payment rejected')
  expect(await changes(db, accountId)).toEqual([])
  expect(await dueEntitlementAccounts(db, 10, at('2027-03-01T00:00:00'))).toEqual([])

  await Promise.all([buy(accountId), buy(accountId), buy(other)])
  expect(await changes(db, accountId)).toEqual([
    ['1', '9007199254740995', '2027-02-28T00:00:00.000Z'], ['2', '18014398509481990', '2027-02-28T00:00:00.000Z'],
  ])
  expect(await changes(db, other)).toEqual([['1', '9007199254740995', '2027-02-28T00:00:00.000Z']])
  expect(await dueEntitlementAccounts(db, 1, at('2027-03-01T00:00:00'))).toHaveLength(1)
}))

it.skipIf(!hasPostgres)('schedules grants made before the upgrade', () => withDatabase(async db => {
  const folder = await mkdtemp(join(tmpdir(), 'hua-entitlements-'))
  try {
    const entries = journal.entries.slice(0, journal.entries.findIndex(entry => entry.tag === '0010_entitlements'))
    await mkdir(join(folder, 'meta'))
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries }))
    for (const { tag } of entries) await copyFile(join(migrationsFolder, tag + '.sql'), join(folder, tag + '.sql'))
    await migrate(db, { migrationsFolder: folder })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
  const { addon } = await publishGrowthProducts(db)
  const insert = (accountId: string, start: string, end: string) => db.execute(sql`
    INSERT INTO growth.account_addons (id, account_id, product_id, source, source_id, starts_at, ends_at, snapshot)
    SELECT ${uuidv7()}, ${accountId}, id, 'gift', ${uuidv7()}, now() + ${start}::interval, now() + ${end}::interval,
           ${JSON.stringify(addon)}::jsonb
    FROM growth.addon_products`)
  const [live, expired] = [uuidv7(), uuidv7()]
  await insert(live, '-1 day', '1 day')
  await insert(live, '-1 day', '2 days')
  await insert(expired, '-2 days', '-1 day')

  await upgrade(db)
  await upgrade(db)
  expect(await dueEntitlementAccounts(db, 10)).toEqual([live])
  expect(await db.transaction(tx => syncEntitlements(tx, live))).toBe(1n)
  expect(await dueEntitlementAccounts(db, 10)).toEqual([])
  expect((await changes(db, live)).map(([version, space]) => [version, space])).toEqual([['1', '18014398509481990']])
}))
