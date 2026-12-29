import { expect, it } from 'bun:test'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { createApiApp } from '../src/app.ts'
import { BillingGrants } from '../src/billing/grant.ts'
import { BillingQueries } from '../src/billing/queries.ts'
import { BillingReserves } from '../src/billing/reserve.ts'
import { BillingSettlements } from '../src/billing/settle.ts'
import { billingSchemas, type Transaction } from '../src/contracts/billing.ts'
import type { Model, Usage } from '../src/contracts/ledger.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { accounts, users } from '../src/db/schema.ts'
import { enqueueEvent } from '../src/ops/events.ts'
import { clientHeaders, device, laptop, signIn } from './auth-contract.ts'
import { createAuthApp, RouteRepository } from './auth-fixture.ts'
import { createAccount, insertPaidTopUp, seedDefaultRules } from './billing-fixture.ts'
import { image } from './ledger-contract.ts'
import { hasPostgres, upgrade, withDatabase } from './postgres.ts'

const llm: Model = { ...image, taskKind: 'llm' }

/** The production billing routes and ledger on PostgreSQL, with two signed-in accounts. */
async function setup(db: CloudDatabase) {
  await upgrade(db)
  await seedDefaultRules(db)
  const repository = new RouteRepository()
  const [owner] = repository.profiles.values()
  if (!owner) throw new Error('Expected a test account')
  let current = owner.userId
  repository.findCredential = async () => ({ userId: current, passwordHash: 'test-password-hash' })
  const other = { ...owner, userId: uuidv7(), accountId: uuidv7() }
  repository.profiles.set(other.userId, other)
  for (const { userId, accountId } of [owner, other]) {
    await db.insert(users).values({ id: userId, email: userId + '@example.test', displayName: 'Billing' })
    await db.insert(accounts).values({ id: accountId, ownerUserId: userId })
  }
  const { auth, rateLimiter } = createAuthApp(repository, new Date())
  const app = createApiApp({
    auth, rateLimiter, billing: new BillingQueries(db), publicBaseUrl: 'https://cloud.example.test', secureCookies: true,
  })
  const ownerClient = await client(device)
  current = other.userId
  const otherClient = await client(laptop)

  async function client(target: typeof device) {
    const { access_token } = await signIn(app, target)
    const get = (path: string) => app.request('/v1/billing/' + path, {
      headers: { ...clientHeaders, 'X-Hua-Device-Id': target.device_id, Authorization: 'Bearer ' + access_token },
    })
    return {
      get,
      overview: async () => billingSchemas.BillingOverview.parse(await (await get('overview')).json()),
      page: async (query = '') => billingSchemas.BillingTransactions.parse(await (await get('transactions?' + query)).json()),
    }
  }
  return {
    app,
    owner: { ...ownerClient, id: owner.accountId },
    other: { ...otherClient, id: other.accountId },
  }
}

function ledger(db: CloudDatabase) {
  const grants = new BillingGrants({ dueMembership: async () => null, enqueueEvent })
  const reserves = new BillingReserves({ entitlement: async () => ({ tier: 'free', version: 1n }), enqueueEvent })
  const settlements = new BillingSettlements({ db, enqueueEvent, maxHoldMs: 600_000 })
  // Ledger entries are ordered by their millisecond, so each operation waits for the next one.
  const next = () => Bun.sleep(2)

  async function topUp(account: string, credits: string) {
    const orderId = await insertPaidTopUp(db, account, credits)
    await db.transaction(tx => grants.grant(tx, account, { kind: 'top_up', orderId }))
    await next()
    return orderId
  }
  async function reserve(account: string, model: Model, limits: Usage) {
    const id = uuidv7()
    const kind = model.taskKind === 'llm' ? 'llm' : 'media'
    const { holdId } = await db.transaction(tx => reserves.reserve(tx, account, { kind, id }, 1n, model, limits))
    return { id, holdId }
  }
  async function spend(account: string, model: Model, usage: Usage) {
    // Cache hits are known only after the call, so the limits leave them out.
    const { cached_tokens: _, ...limits } = usage
    const { id, holdId } = await reserve(account, model, limits)
    await db.transaction(tx => settlements.settle(tx, holdId, usage, 'receipt'))
    await next()
    return id
  }
  const release = (holdId: string) => db.transaction(tx => settlements.release(tx, holdId, 'cancelled_unbilled'))
  return { topUp, reserve, spend, release }
}

async function allPages(client: Awaited<ReturnType<typeof setup>>['owner'], query: string) {
  const items: Transaction[] = []
  let cursor: string | null = null
  do {
    const page: Awaited<ReturnType<typeof client.page>> =
      await client.page(query + (cursor === null ? '' : '&cursor=' + cursor))
    items.push(...page.items)
    cursor = page.next_cursor
  } while (cursor !== null)
  return items
}

const sum = (items: Transaction[]) => items.reduce((total, item) => total + BigInt(item.delta), 0n)

it.skipIf(!hasPostgres)('shows each account its own balance and ledger, and the pages recompute the balance', () =>
  withDatabase(async db => {
    const { app, owner, other } = await setup(db)
    const { topUp, reserve, spend, release } = ledger(db)
    const first = await topUp(owner.id, '9007199254740993')
    const otherOrder = await topUp(other.id, '500')
    const images = await spend(owner.id, image, { images: 45n })
    const chat = await spend(owner.id, llm, { input_tokens: 10n, cached_tokens: 4n, output_tokens: 3n })
    const second = await topUp(owner.id, '100')
    const otherImages = await spend(other.id, image, { images: 7n })
    await release((await reserve(owner.id, image, { images: 30n })).holdId)
    await reserve(owner.id, image, { images: 20n })
    await reserve(other.id, image, { images: 400n })

    // 45 images cost 45. 6 uncached input at 2, 4 cached and 3 output at 1 cost 19.
    const balance = String(9007199254740993n + 100n - 45n - 19n)
    expect(await owner.overview()).toEqual({
      balance, held: '20', available: String(BigInt(balance) - 20n), monthly_usage: '64',
    })
    expect(await other.overview()).toEqual({ balance: '493', held: '400', available: '93', monthly_usage: '7' })

    const items = await allPages(owner, 'limit=1')
    expect(items.map(item => item.ref_id)).toEqual([second, chat, images, first])
    expect(await allPages(owner, 'limit=3')).toEqual(items)
    expect(await owner.page()).toEqual({ items, next_cursor: null })
    expect(String(sum(items))).toBe(balance)
    expect(items[0]?.balance_after).toBe(balance)
    for (const [index, item] of items.entries()) {
      const previous = items[index + 1]?.balance_after ?? '0'
      expect(BigInt(item.balance_after)).toBe(BigInt(previous) + BigInt(item.delta))
    }
    expect(items[0]).toEqual({
      transaction_id: expect.any(String), occurred_at: expect.any(String), type: 'grant', ref_id: second,
      usage: [], delta: '100', balance_after: balance,
    })
    expect(items[1]).toMatchObject({
      type: 'settle', model: 'sample', provider: 'fake', delta: '-19',
      usage: [
        { metric: 'input_tokens', quantity: '6' },
        { metric: 'cached_tokens', quantity: '4' },
        { metric: 'output_tokens', quantity: '3' },
      ],
    })

    const theirs = await allPages(other, 'limit=1')
    expect(theirs.map(item => item.ref_id)).toEqual([otherImages, otherOrder])
    expect(sum(theirs)).toBe(493n)

    // A cursor only marks a position. It never widens the list to the account that received it.
    const { next_cursor } = await owner.page('limit=1')
    const replayed = await other.page('cursor=' + next_cursor)
    // The position of the owner's newest entry precedes the other account's latest charge.
    expect(replayed.items.map(item => item.ref_id)).toEqual([otherOrder])
    expect((await other.get('transactions?account_id=' + owner.id)).status).toBe(400)
    for (const path of ['overview', 'transactions']) {
      expect((await app.request('/v1/billing/' + path, { headers: clientHeaders })).status).toBe(401)
      const response = await owner.get(path)
      expect(response.status).toBe(200)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
    }
  }))

/** Append settlements at chosen instants, which the ledger services cannot do. */
async function settledAt(db: CloudDatabase, account: string, occurredAt: string, model: string, delta = 0) {
  const id = uuidv7()
  await db.execute(sql`
    INSERT INTO billing.billing_transactions
      (id, account_id, type, ref_kind, ref_id, delta, balance_after, model, provider, occurred_at)
    VALUES (${id}, ${account}, 'settle', 'media', ${uuidv7()}, ${delta}, 0, ${model}, 'fake', ${occurredAt})`)
  return id
}

it.skipIf(!hasPostgres)('filters by time, model and type across pages without skipping entries of one instant', () =>
  withDatabase(async db => {
    const { owner } = await setup(db)
    await db.execute(sql`INSERT INTO billing.credit_balances (account_id) VALUES (${owner.id})`)
    const before = await settledAt(db, owner.id, '2026-11-30T23:59:59.999999Z', 'a')
    const atStart = await settledAt(db, owner.id, '2026-12-01T00:00:00.000000Z', 'a')
    const tied = [
      await settledAt(db, owner.id, '2026-12-02T00:00:00.000001Z', 'a'),
      await settledAt(db, owner.id, '2026-12-02T00:00:00.000001Z', 'b'),
      await settledAt(db, owner.id, '2026-12-02T00:00:00.000001Z', 'a'),
    ].sort().reverse()
    const later = await settledAt(db, owner.id, '2026-12-02T00:00:00.000002Z', 'b')
    const atEnd = await settledAt(db, owner.id, '2026-12-03T00:00:00.000000Z', 'a')

    const ids = async (query: string) => (await allPages(owner, query)).map(item => item.transaction_id)
    expect(await ids('limit=1')).toEqual([atEnd, later, ...tied, atStart, before])
    expect(await ids('limit=2&from=2026-12-01T00:00:00Z&to=2026-12-03T00:00:00Z')).toEqual([later, ...tied, atStart])
    expect(await ids('limit=1&model=b')).toEqual([later, expect.any(String)])
    expect(await ids('limit=1&model=a&from=2026-12-02T00:00:00Z&type=settle')).toHaveLength(3)
    expect(await ids('type=grant')).toEqual([])
    expect(await ids('model=missing')).toEqual([])

    const cursor = (text: string) => 'cursor=' + Buffer.from(text).toString('base64url')
    for (const query of [
      'limit=0', 'limit=abc', 'type=release', 'from=yesterday', 'from=0000-01-01T00:00:00Z', 'to=0000-01-01T00:00:00Z',
      'model=%00', 'cursor=abc', cursor('2026-02-30T00:00:00.000000Z/' + before),
      cursor('0000-01-01T00:00:00.000000Z/' + before), cursor('2026-12-01T00:00:00.000000Z/not-an-id'),
      cursor('2026-12-01T00:00:00.000Z/' + before),
    ]) {
      const response = await owner.get('transactions?' + query)
      expect([query, response.status]).toEqual([query, 400])
      expect(await response.json()).toMatchObject({ code: 'HUA_API_BAD_REQUEST' })
    }
  }))

it.skipIf(!hasPostgres)('returns twenty entries by default and at most a hundred', () => withDatabase(async db => {
  const { owner } = await setup(db)
  await db.execute(sql`INSERT INTO billing.credit_balances (account_id) VALUES (${owner.id})`)
  for (let index = 0; index < 101; index++) {
    await settledAt(db, owner.id, new Date(Date.UTC(2026, 11, 1, 0, 0, index)).toISOString(), 'a')
  }
  expect((await owner.page()).items).toHaveLength(20)
  const page = await owner.page('limit=1000')
  expect(page.items).toHaveLength(100)
  expect((await owner.page('limit=1000&cursor=' + page.next_cursor)).items).toHaveLength(1)
}))

it.skipIf(!hasPostgres)('counts usage in the current UTC month and writes nothing for an unused account', () =>
  withDatabase(async db => {
    await upgrade(db)
    await seedDefaultRules(db)
    const account = await createAccount(db)
    const now = { at: new Date() }
    const queries = new BillingQueries(db, () => now.at.getTime())
    const zero = { balance: '0', held: '0', available: '0', monthly_usage: '0' }
    expect(await queries.overview(account)).toEqual(zero)
    expect(await queries.transactions(account, {})).toEqual({ items: [], next_cursor: null })
    expect([...await db.execute(sql`SELECT * FROM billing.credit_balances`)]).toEqual([])

    const { topUp } = ledger(db)
    await topUp(account, '100')
    await db.execute(sql`
      INSERT INTO billing.account_quota_usage (account_id, month_start, metric, quantity, credits)
      VALUES (${account}, '2026-12-01', 'images', 3, 3), (${account}, '2026-12-01', 'calls', 1, 2),
             (${account}, '2027-01-01', 'images', 9, 9)`)
    for (const [at, monthly_usage] of [
      ['2026-12-31T23:59:59.999Z', '5'], ['2027-01-01T00:00:00.000Z', '9'], ['2027-02-01T00:00:00.000Z', '0'],
    ] as const) {
      now.at = new Date(at)
      expect(await queries.overview(account)).toEqual({ ...zero, balance: '100', available: '100', monthly_usage })
    }
  }))
