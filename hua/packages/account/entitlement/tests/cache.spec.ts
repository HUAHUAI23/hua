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
  return { database, path, account, cache, rows, create, instance, setTime(ms: number) { now = ms } }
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
  onTestFinished(() => reopened.close())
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

it.each([{ userId: uuidv7() }, { accountId: uuidv7() }, { environment: 'other' }, {}])(
  'isolates a new login %j and removes only the previous private rows', async change => {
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
  database.transaction(tx => tx.exec(`
    CREATE TRIGGER fail_write BEFORE INSERT ON cloud_cache BEGIN SELECT RAISE(ABORT, 'write failed'); END
  `))
  await cache.beginRefresh()?.accept(token)
  expect(cache.getState()).toMatchObject({ state: 'valid', error: 'HUA_ENTITLEMENT_CACHE_UNAVAILABLE' })
  expect(rows()).toEqual([])
})
