import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { HuaDatabase, openTestDatabase, type HuaDb } from '@hua/db'
import { isUuidV7, uuidv7 } from '@hua/ids'
import { expect, it, onTestFinished } from 'vitest'
import * as entitlement from '../src/index.ts'
import { access, exp, grace, iat, identity, keys, sign } from './tokens.ts'

async function setup() {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const account = access()
  let now = iat * 1000
  async function create(db: HuaDb) {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    ctx.provide('huaDb', db)
    await ctx.plugin(entitlement)
    return instance(db)
  }
  function instance(db: HuaDb) {
    return new entitlement.EntitlementCache({
      db, account, keysFor: environment => environment === 'prod' ? keys : new Map(),
      localFeatures: ['preview', 'other'], now: () => now,
    })
  }
  const cache = await create(database)
  const rows = () => database.read(tx => tx.all('SELECT * FROM cloud_cache'))
  return { database, path, account, cache, rows, create, instance, setTime: (ms: number) => { now = ms } }
}

it('reopens the database offline and checks time and local permissions without exposing the JWT', async () => {
  const { database, account, cache, create, instance, path, rows, setTime } = await setup()
  expect(cache.beginRefresh()).toBeNull()
  account.bind(identity)
  const token = await sign({ features: ['preview', 'cloud'] })
  await cache.beginRefresh()?.accept(token)
  expect(isUuidV7(String(rows()[0]?.id))).toBe(true)
  expect(rows()[0]?.payload).toBe(token)
  expect(database.read(tx => tx.all('SELECT * FROM cloud_outbox'))).toEqual([])
  database.close()
  const reopened = HuaDatabase.open({
    path, backupDirectory: join(dirname(path), 'backups'), backupRetention: 1,
    busyTimeoutMs: 5000, backupCheckIntervalMs: 60000,
  })
  onTestFinished(() => { reopened.close() })
  account.clear()
  const restored = await create(reopened)
  await restored.load()
  expect(restored.getState()).toEqual(entitlement.emptyEntitlements)
  account.bind(identity)
  account.goOffline()
  setTime(exp * 1000)
  await restored.load()
  expect(restored.getState(true)).toMatchObject({ state: 'grace', plan: 'studio', offline: true })
  expect(JSON.stringify(restored.getState())).not.toContain(token)
  expect(restored.allowsLocal('preview')).toBe(true)
  expect(restored.allowsLocal('other')).toBe(false)
  expect(restored.allowsLocal('cloud')).toBe(false)
  setTime(grace * 1000)
  expect(restored.getState().state).toBe('expired')
  expect(restored.allowsLocal('preview')).toBe(false)
  reopened.transaction(tx => tx.run('UPDATE cloud_cache SET payload = ?', ['corrupt']))
  account.bind(identity)
  const fresh = instance(reopened)
  await fresh.load()
  expect(fresh.getState()).toMatchObject({ state: 'invalid', plan: null, error: 'HUA_ENTITLEMENT_INVALID' })
})

it('applies the issue time tolerance to new tokens and to cold starts, keeping local rows on clock skew', async () => {
  const { account, cache, database, instance, rows, setTime } = await setup()
  account.bind(identity)
  const balance = { total: '5', held: '0', available: '5', usedThisMonth: '0', asOf: iat * 1000 }
  cache.beginBalanceRefresh()?.accept(balance)
  setTime(iat * 1000 - 300_001)
  expect(await cache.beginRefresh()?.accept(await sign())).toBe(false)
  expect(cache.getState()).toMatchObject({ state: 'invalid', plan: null, balance, error: 'HUA_ENTITLEMENT_CLOCK_SKEW' })
  expect(rows().map(row => row.kind)).toEqual(['balance'])

  setTime(iat * 1000 - 300_000)
  expect(await cache.beginRefresh()?.accept(await sign())).toBe(true)
  expect(cache.getState()).toMatchObject({ state: 'valid', plan: 'studio', error: null })
  const stored = rows()
  const restored = instance(database)
  await restored.load()
  expect(restored.getState()).toMatchObject({ state: 'valid', plan: 'studio', error: null })

  setTime(iat * 1000 - 300_001)
  expect(cache.getState()).toMatchObject({ state: 'invalid', plan: null, balance, error: 'HUA_ENTITLEMENT_CLOCK_SKEW' })
  expect(cache.allowsLocal('preview')).toBe(false)
  const slow = instance(database)
  await slow.load()
  expect(slow.getState()).toMatchObject({ state: 'invalid', plan: null, balance, error: 'HUA_ENTITLEMENT_CLOCK_SKEW' })
  expect(rows()).toEqual(stored)
})

it('retains a trusted copy on failed verification and replaces it on a signed downgrade', async () => {
  const { account, cache, rows, setTime } = await setup()
  account.bind(identity)
  const token = await sign()
  await cache.beginRefresh()?.accept(token)
  const original = rows()[0]
  await cache.beginRefresh()?.accept(await sign({ account_id: uuidv7() }))
  expect(cache.getState()).toMatchObject({ state: 'valid', error: 'HUA_ENTITLEMENT_INVALID' })
  expect(rows()).toEqual([original])
  const old = cache.beginRefresh()
  const accepting = old?.accept(token)
  const latest = cache.beginRefresh()
  setTime(iat * 1000 + 1)
  const free = await sign({ plan: 'free', features: [] })
  await latest?.accept(free)
  await accepting
  await old?.accept(token)
  expect(cache.getState()).toMatchObject({ plan: 'free', error: null })
  expect(cache.allowsLocal('preview')).toBe(false)
  expect(rows()).toEqual([{ ...original, payload: free, updated_at: iat * 1000 + 1 }])
})

it('applies a signed downgrade even when disk recovery starts after the request', async () => {
  const { account, cache, database, instance, rows, setTime } = await setup()
  account.bind(identity)
  await cache.beginRefresh()?.accept(await sign())
  const restored = instance(database)
  const refresh = restored.beginRefresh()
  await restored.load()
  expect(restored.allowsLocal('preview')).toBe(true)

  setTime((iat + 1) * 1000)
  const free = await sign({ iat: iat + 1, plan: 'free', features: [] })
  await refresh?.accept(free)
  expect(restored.getState()).toMatchObject({ state: 'valid', plan: 'free', error: null })
  expect(restored.allowsLocal('preview')).toBe(false)
  expect(rows()[0]?.payload).toBe(free)
})

it('restores trusted disk data when a refresh starts during verification and goes offline', async () => {
  const { account, cache, database, instance, rows } = await setup()
  account.bind(identity)
  const studio = await sign()
  await cache.beginRefresh()?.accept(studio)
  const restored = instance(database)
  const loading = restored.load()
  expect(restored.beginRefresh()).not.toBeNull()
  account.goOffline()
  await loading
  expect(restored.getState(true)).toMatchObject({ state: 'valid', plan: 'studio', offline: true })
  expect(restored.allowsLocal('preview')).toBe(true)
  expect(rows()[0]?.payload).toBe(studio)
})

it('keeps a failed refresh visible when trusted disk verification finishes later', async () => {
  const { account, cache, database, instance, rows } = await setup()
  account.bind(identity)
  const studio = await sign()
  await cache.beginRefresh()?.accept(studio)
  const original = rows()
  const restored = instance(database)
  const unknown = await sign({}, 'unrecognized')

  const loading = restored.load()
  await restored.beginRefresh()?.accept(unknown)
  expect(restored.getState()).toMatchObject({ plan: null, error: 'HUA_ENTITLEMENT_INVALID' })
  await loading
  expect(restored.getState()).toMatchObject({ state: 'valid', plan: 'studio', error: 'HUA_ENTITLEMENT_INVALID' })
  expect(restored.allowsLocal('preview')).toBe(true)
  expect(rows()).toEqual(original)

  await restored.beginRefresh()?.accept(studio)
  expect(restored.getState()).toMatchObject({ state: 'valid', plan: 'studio', error: null })

  await restored.beginRefresh()?.accept(unknown)
  restored.clear()
  await restored.load()
  expect(restored.getState()).toEqual(entitlement.emptyEntitlements)
})

it('discards both pending recovery and refresh on clear even before the binding changes', async () => {
  const { account, cache, database, instance, rows } = await setup()
  account.bind(identity)
  const studio = await sign()
  await cache.beginRefresh()?.accept(studio)
  const restored = instance(database)
  const loading = restored.load()
  const refresh = restored.beginRefresh()
  restored.clear()
  await loading
  await refresh?.accept(studio)
  expect(restored.getState()).toEqual(entitlement.emptyEntitlements)
  expect(rows()).toEqual([])
})

it('keeps trusted values when the same account rebinds and ignores requests of the old binding', async () => {
  const { account, cache, rows } = await setup()
  account.bind(identity)
  await cache.beginRefresh()?.accept(await sign())
  cache.beginBalanceRefresh()?.accept({ total: '5', held: '0', available: '5', usedThisMonth: '0', asOf: 1 })
  const oldEntitlement = cache.beginRefresh()
  const oldBalance = cache.beginBalanceRefresh()

  account.bind(identity)
  expect(cache.getState()).toMatchObject({ state: 'valid', plan: 'studio', balanceStale: true, balance: { total: '5' } })

  cache.beginRefresh()?.fail('HUA_ACCOUNT_UNAVAILABLE')
  await oldEntitlement?.accept(await sign({ plan: 'free' }))
  oldBalance?.accept({ total: '1', held: '0', available: '1', usedThisMonth: '0', asOf: 2 })
  expect(cache.getState()).toMatchObject({ state: 'valid', plan: 'studio', balanceStale: true, balance: { total: '5' } })
  expect(rows().map(row => row.kind).sort()).toEqual(['balance', 'entitlement'])
})

it.each([{ userId: uuidv7() }, { accountId: uuidv7() }, { environment: 'other' }])(
  'isolates a new identity %j and removes only the previous private rows', async change => {
    const { account, cache, rows, database } = await setup()
    account.bind(identity)
    const token = await sign()
    await cache.beginRefresh()?.accept(token)
    database.transaction(tx => {
      const add = (user: string, id: string, kind: string) =>
        tx.run('INSERT INTO cloud_cache VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [uuidv7(), 'prod', user, id, kind, '{}', 1, 1])
      add(identity.userId, identity.accountId, 'balance')
      add('', '', 'catalog')
      add(identity.userId, uuidv7(), 'balance')
    })
    const pending = cache.beginRefresh()?.accept(token)
    account.bind({ ...identity, ...change })
    expect(cache.getState()).toEqual(entitlement.emptyEntitlements)
    await pending
    await cache.load()
    expect(cache.getState()).toEqual(entitlement.emptyEntitlements)
    expect(rows().map(row => row.kind).sort()).toEqual(['balance', 'catalog'])
  },
)

it('rejects late responses after revocation and keeps verified memory on a failed disk write', async () => {
  const { account, cache, database, rows } = await setup()
  account.bind(identity)
  const token = await sign()
  const pending = cache.beginRefresh()
  account.clear()
  cache.clear()
  await pending?.accept(token)
  expect(rows()).toEqual([])
  account.bind(identity)
  await cache.beginRefresh()?.accept(token)
  database.transaction(tx => { tx.exec(`
    CREATE TRIGGER fail_write BEFORE INSERT ON cloud_cache BEGIN SELECT RAISE(ABORT, 'write failed'); END
  `) })
  await cache.beginRefresh()?.accept(await sign({ plan: 'free', features: [] }))
  await cache.load()
  expect(cache.allowsLocal('preview')).toBe(false)
  expect(cache.getState()).toMatchObject({ state: 'valid', plan: 'free', error: 'HUA_ENTITLEMENT_CACHE_UNAVAILABLE' })
  expect(rows()).toEqual([])
})

it('retries failed cleanup before allowing the same account to restore a new login', async () => {
  const { account, cache, database, rows } = await setup()
  account.bind(identity)
  await cache.beginRefresh()?.accept(await sign())
  database.transaction(tx => { tx.exec(`
    CREATE TRIGGER fail_delete BEFORE DELETE ON cloud_cache BEGIN SELECT RAISE(ABORT, 'delete failed'); END
  `) })
  account.clear()
  expect(() => { cache.clear() }).toThrow(/delete failed/)
  expect(cache.getState()).toEqual(entitlement.emptyEntitlements)
  account.bind(identity)
  await expect(cache.load()).rejects.toThrow(/delete failed/)
  database.transaction(tx => { tx.exec('DROP TRIGGER fail_delete') })
  await cache.load()
  expect(rows()).toEqual([])
  expect(cache.getState()).toEqual(entitlement.emptyEntitlements)
})

it('applies the same time and permission rules to signed and fake snapshots', async () => {
  const { account, cache, setTime } = await setup()
  account.bind(identity)
  await cache.beginRefresh()?.accept(await sign())
  let now = iat * 1000
  const fake = new entitlement.FakeEntitlements({ localFeatures: ['preview'], now: () => now })
  fake.publish(cache.getState(true))
  for (now of [iat * 1000, exp * 1000, grace * 1000]) {
    setTime(now)
    expect(cache.getState(true)).toEqual(fake.getState())
    expect(cache.allowsLocal('preview')).toBe(fake.allowsLocal('preview'))
  }
})

it('keeps a downgrade in memory if neither updating nor deleting the old row succeeds', async () => {
  const { account, cache, database, rows } = await setup()
  account.bind(identity)
  await cache.beginRefresh()?.accept(await sign())
  const old = rows()
  database.transaction(tx => { tx.exec(`
    CREATE TRIGGER fail_update BEFORE UPDATE ON cloud_cache BEGIN SELECT RAISE(ABORT, 'update failed'); END;
    CREATE TRIGGER fail_delete BEFORE DELETE ON cloud_cache BEGIN SELECT RAISE(ABORT, 'delete failed'); END;
  `) })
  const free = await sign({ plan: 'free', features: [] })
  await cache.beginRefresh()?.accept(free)
  expect(rows()).toEqual(old)
  await cache.load()
  expect(cache.getState()).toMatchObject({ plan: 'free', error: 'HUA_ENTITLEMENT_CACHE_UNAVAILABLE' })
  database.transaction(tx => { tx.exec('DROP TRIGGER fail_update; DROP TRIGGER fail_delete') })
  await cache.beginRefresh()?.accept(free)
  expect(cache.getState().error).toBeNull()
  expect(rows()[0]?.payload).toBe(free)
})

it('persists and isolates validated balances independently of entitlement state', async () => {
  const { account, cache, database, instance, path, setTime } = await setup()
  account.bind(identity)
  const token = await sign()
  await cache.beginRefresh()?.accept(token)
  const balance = {
    total: '9223372036854775807',
    held: '0',
    available: '9007199254740993',
    usedThisMonth: '0',
    asOf: iat * 1000,
  }
  expect(cache.beginBalanceRefresh()?.accept(balance)).toBe(true)
  expect(cache.getState()).toMatchObject({ state: 'valid', balance, balanceStale: false, error: null })
  expect(Object.isFrozen(cache.getState().balance)).toBe(true)
  expect(cache.beginBalanceRefresh()?.accept({ ...balance, available: '9223372036854775808' })).toBe(false)
  expect(cache.getState()).toMatchObject({ state: 'valid', balance, balanceStale: true, error: 'HUA_ENTITLEMENT_INVALID' })
  cache.beginBalanceRefresh()?.fail('HUA_ACCOUNT_UNAVAILABLE')
  expect(cache.getState()).toMatchObject({ state: 'valid', balance, balanceStale: true, error: 'HUA_ACCOUNT_UNAVAILABLE' })

  database.close()
  const reopened = HuaDatabase.open({
    path, backupDirectory: join(dirname(path), 'backups'), backupRetention: 1,
    busyTimeoutMs: 5000, backupCheckIntervalMs: 60000,
  })
  onTestFinished(() => { reopened.close() })
  reopened.transaction(tx => tx.run("UPDATE cloud_cache SET payload = 'bad-json' WHERE kind = 'balance'"))
  const restored = instance(reopened)
  setTime(iat * 1000)
  await restored.load()
  expect(restored.getState(true)).toMatchObject({
    state: 'valid', plan: 'studio', offline: true, balance: null, balanceStale: true, error: 'HUA_ENTITLEMENT_INVALID',
  })

  reopened.transaction(tx => tx.run("DELETE FROM cloud_cache WHERE kind = 'balance'"))
  expect(restored.beginBalanceRefresh()?.accept(balance)).toBe(true)
  reopened.transaction(tx => { tx.exec(`
    CREATE TRIGGER fail_balance_update BEFORE UPDATE ON cloud_cache
    WHEN NEW.kind = 'balance'
    BEGIN SELECT RAISE(ABORT, 'balance write failed'); END
  `) })
  const updated = { ...balance, available: '0', usedThisMonth: '10', asOf: iat * 1000 + 5 }
  expect(restored.beginBalanceRefresh()?.accept(updated)).toBe(true)
  expect(restored.getState()).toMatchObject({ balance: updated, balanceStale: false, error: 'HUA_ENTITLEMENT_CACHE_UNAVAILABLE' })
  expect(reopened.read(tx => tx.all("SELECT * FROM cloud_cache WHERE kind = 'balance'"))).toEqual([])
})
