import { expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../api/src/db/client.ts'
import { hasPostgres } from '../../api/test/postgres.ts'
import { digestGatewayRequest, type MediaInputRequest } from '../src/app.ts'
import { GatewayCleanup, type CleanupLimits } from '../src/cleanup.ts'
import { GatewayMediaInputs, temporaryObjectKey } from '../src/media/inputs.ts'
import { loadTemporaryBucket, type TemporaryStorage } from '../src/media/storage.ts'
import { insertCall, insertTask, record, withGateway } from './gateway-db.ts'
import { startObjectStore } from './object-store.ts'
import { captureLogs, leaks } from './sensitive.ts'

const postgres = it.skipIf(!hasPostgres)
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const limits: CleanupLimits = {
  intervalMs: MINUTE, retryMs: 5 * MINUTE, graceMs: 5 * MINUTE, alertAfterMs: HOUR, batchSize: 10,
}

type Task = ReturnType<typeof record>

function fixture(db: CloudDatabase, store: ReturnType<typeof startObjectStore>) {
  // Rows are stamped by the database clock, so the test clock starts from the real time.
  const start = Date.now()
  let now = start
  const alerts: string[] = []
  const cleanup = (changes: { storage?: Pick<TemporaryStorage, 'remove'>; limits?: Partial<CleanupLimits> } = {}) =>
    new GatewayCleanup({
      db, storage: changes.storage ?? store.storage, limits: { ...limits, ...changes.limits },
      clock: () => new Date(now), alert: async id => { alerts.push(id) },
    })
  const at = (ms: number) => new Date(start + ms).toISOString()
  const task = async (status = 'succeeded', created = 0) => {
    const ids = record()
    await db.execute(insertTask(ids))
    await db.execute(sql`UPDATE gateway.gateway_tasks
      SET status = ${status}, created_at = ${at(created)}, updated_at = ${at(0)} WHERE id = ${ids.id}`)
    return ids
  }
  /** Insert a record and its stored objects, expiring `expires` after the start. */
  const object = async (purpose: 'input' | 'output', expires: number | 'infinity', owner?: Task, created = 0) => {
    const id = uuidv7()
    const account = owner?.account ?? uuidv7()
    const client = owner?.client ?? uuidv7()
    const key = purpose === 'input' ? temporaryObjectKey(account, client, 'input', id) : `gateway/${account}/${client}/output/${id}`
    await db.execute(sql`INSERT INTO gateway.gateway_temp_objects
      (id, account_id, client_task_id, task_id, purpose, slot, object_key, mime, sha256, bytes, expires_at, created_at, updated_at)
      VALUES (${id}, ${account}, ${client}, ${owner?.id ?? null}, ${purpose}, ${id}, ${key}, 'image/png', 'digest', 1,
        ${expires === 'infinity' ? expires : at(expires)}, ${at(created)}, ${at(0)})`)
    const keys = purpose === 'input' ? [key, temporaryObjectKey(account, client, 'upload', id)] : [key]
    for (const stored of keys) store.objects.set(stored, new Uint8Array(1))
    return { id, account, keys }
  }
  const stored = (item: { keys: string[] }) => item.keys.filter(key => store.objects.has(key)).length
  const ids = async (table: 'gateway_temp_objects' | 'gateway_tasks' | 'gateway_llm_calls') =>
    (await db.execute<{ id: string }>(sql`SELECT id FROM gateway.${sql.identifier(table)}`)).map(row => row.id).sort()
  const deleted = async (item: { id: string }) =>
    (await db.execute<{ deleted: boolean }>(sql`
      SELECT deleted_at IS NOT NULL AS deleted FROM gateway.gateway_temp_objects WHERE id = ${item.id}`))[0]!.deleted
  return { alerts, cleanup, task, object, stored, ids, deleted, advanceClock: (ms: number) => { now = start + ms } }
}

function withCleanup(run: (f: ReturnType<typeof fixture>, db: CloudDatabase, store: ReturnType<typeof startObjectStore>) => Promise<void>) {
  return withGateway(async db => {
    const store = startObjectStore()
    try {
      await run(fixture(db, store), db, store)
    } finally {
      await store.stop()
    }
  })
}

postgres('removes unbound uploads, ended inputs and delivered outputs only after their windows', () =>
  withCleanup(async ({ cleanup, task, object, stored, deleted, advanceClock }) => {
    const running = await task('running')
    const done = await task()
    const bound = await object('input', 'infinity', running)
    const unused = await object('input', MINUTE)
    const ended = await object('input', 24 * HOUR, done)
    const output = await object('output', 72 * HOUR, done)
    const service = cleanup()
    const check = async (ms: number, expected: number[]) => {
      advanceClock(ms)
      await service.removeObjects()
      expect([bound, unused, ended, output].map(stored)).toEqual(expected)
    }
    // Due, but a request that started before the expiry may still be writing.
    await check(MINUTE + limits.graceMs - 1000, [2, 2, 2, 1])
    await check(MINUTE + limits.graceMs, [2, 0, 2, 1])
    await check(24 * HOUR, [2, 0, 2, 1])
    await check(24 * HOUR + limits.graceMs, [2, 0, 0, 1])
    await check(72 * HOUR, [2, 0, 0, 1])
    await check(72 * HOUR + limits.graceMs, [2, 0, 0, 0])
    expect([await deleted(bound), await deleted(unused), await deleted(ended), await deleted(output)])
      .toEqual([false, true, true, true])
    expect(await service.removeObjects()).toBe(0)
  }))

postgres('collects output fragments of failed and cancelled tasks before their expiry', () =>
  withCleanup(async ({ cleanup, task, object, stored, advanceClock }) => {
    const [failed, cancelled, transferring] = [await task('failed'), await task('cancelled'), await task('transferring')]
    const items = [
      await object('output', 'infinity', failed),
      await object('output', 72 * HOUR, cancelled),
      await object('output', 'infinity', transferring),
    ]
    advanceClock(limits.graceMs + 1000)
    expect(await cleanup().removeObjects()).toBe(2)
    expect(items.map(stored)).toEqual([0, 0, 1])
  }))

postgres('retries a failed removal later, keeps the others moving and alerts once it is long overdue', () =>
  withCleanup(async ({ alerts, cleanup, object, stored, deleted, advanceClock }, _db, store) => {
    const stuck = await object('input', 0)
    const fine = await object('input', 0)
    store.state.stuck.add(stuck.keys[1]!)
    const service = cleanup()
    const logs = captureLogs()
    try {
      advanceClock(10 * MINUTE)
      expect(await service.removeObjects()).toBe(1)
      expect([await deleted(stuck), await deleted(fine), stored(fine)]).toEqual([false, true, 0])
      expect(logs.lines).toHaveLength(1)
      // Too early for another attempt.
      advanceClock(14 * MINUTE)
      await service.removeObjects()
      expect(logs.lines).toHaveLength(1)
      expect(alerts).toEqual([])
      advanceClock(HOUR)
      await service.removeObjects()
      expect(alerts).toEqual([stuck.id])
      expect(leaks({ objectKey: stuck.keys[0]!, uploadKey: stuck.keys[1]!, account: stuck.account }, { logs: logs.lines }))
        .toEqual([])
      store.state.stuck.clear()
      advanceClock(2 * HOUR)
      expect(await service.removeObjects()).toBe(1)
      expect([await deleted(stuck), stored(stuck)]).toEqual([true, 0])
    } finally {
      logs.restore()
    }
  }))

postgres('makes a renewal wait for a running removal, so the slot needs a new verified upload', () =>
  withCleanup(async ({ cleanup, advanceClock }, db, store) => {
    const inputs = new GatewayMediaInputs({
      db, storage: store.storage, ttlSeconds: 60, unavailableRetryAfterSeconds: 1,
      limits: () => ({ maxBytes: 64, maxInputs: 1, mimes: ['image/png'] }),
    })
    const content = Buffer.from('\x89PNG\r\n\x1a\nslot', 'latin1')
    const request: MediaInputRequest = {
      client_task_id: uuidv7(), kind: 'image', model: 'sample', slot: 'first', mime: 'image/png',
      bytes: String(content.length), sha256: createHash('sha256').update(content).digest('hex'),
    }
    const prepare = () => inputs.prepare({
      client: { accountId: account, deviceId: uuidv7(), platform: 'linux', clientVersion: '1' },
      authorization: { models: ['sample'], tier: 'free', concurrency: 1, priority: 1, entitlementVersion: 1n },
      signal: new AbortController().signal, paramsHash: digestGatewayRequest(request), request,
    })
    const account = uuidv7()
    const ticket = await prepare()
    await db.execute(sql`UPDATE gateway.gateway_temp_objects SET verified_at = now()`)
    const removing = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    advanceClock(HOUR)
    const removal = cleanup({ storage: { remove: async () => { removing.resolve(); await release.promise } } }).removeObjects()
    await removing.promise
    let renewed = false
    const renewal = prepare().then(value => { renewed = true; return value })
    await Bun.sleep(100)
    expect(renewed).toBe(false)
    release.resolve()
    expect(await removal).toBe(1)
    expect((await renewal).input_id).toBe(ticket.input_id)
    expect([...await db.execute(sql`SELECT deleted_at, verified_at FROM gateway.gateway_temp_objects`)])
      .toEqual([{ deleted_at: null, verified_at: null }])
  }))

postgres('purges ended calls and tasks after 18 months, keeping open records and undeleted objects', () =>
  withCleanup(async ({ cleanup, task, object, ids }, db) => {
    const old = -549 * 24 * HOUR
    const recent = -540 * 24 * HOUR
    const call = async (status: string, created: number) => {
      const row = record()
      await db.execute(insertCall(row))
      await db.execute(sql`UPDATE gateway.gateway_llm_calls
        SET status = ${status}, created_at = ${new Date(Date.now() + created).toISOString()} WHERE id = ${row.id}`)
      return row.id
    }
    await call('succeeded', old)
    await call('interrupted', old)
    const keptCalls = [await call('reconciling', old), await call('failed', recent)]
    const expired = await task('succeeded', old)
    const expiredObject = await object('input', 0, expired, old)
    const blocked = await task('failed', old)
    const blockedObject = await object('input', 0, blocked, old)
    const open = await task('running', old)
    const young = await task('cancelled', recent)
    const reservation = await object('input', 0, undefined, old)
    const live = await object('input', 0, undefined, old)
    await db.execute(sql`UPDATE gateway.gateway_temp_objects SET deleted_at = now()
      WHERE id IN ${[expiredObject.id, reservation.id]}`)
    const service = cleanup()
    expect(await service.purgeRecords()).toBe(4)
    expect(await ids('gateway_llm_calls')).toEqual(keptCalls.sort())
    expect(await ids('gateway_tasks')).toEqual([blocked.id, open.id, young.id].sort())
    expect(await ids('gateway_temp_objects')).toEqual([blockedObject.id, live.id].sort())
  }))

postgres('keeps objects and their records without a bucket, and waits between passes', () =>
  withCleanup(async ({ cleanup, object, stored, advanceClock }, db, store) => {
    const item = await object('input', 0)
    advanceClock(HOUR)
    const bucketless = new GatewayCleanup({ db, storage: undefined, limits, alert: async () => {} })
    expect(await bucketless.removeObjects()).toBe(0)
    expect(stored(item)).toBe(2)
    const service = cleanup({ limits: { batchSize: 1 } })
    // A full batch asks for another pass at once.
    expect(await service.advance()).toBe(1)
    expect(await service.advance()).toBe(0)
    const later = await object('input', 0)
    expect(await service.advance()).toBe(0)
    expect(stored(later)).toBe(2)
    advanceClock(HOUR + MINUTE)
    expect(await service.advance()).toBe(1)
    expect(store.objects.size).toBe(0)
  }))

it('rejects invalid limits and bucket settings without quoting values', () => {
  expect(() => new GatewayCleanup({
    db: undefined as never, storage: undefined, alert: async () => {}, limits: { ...limits, batchSize: 0 },
  })).toThrow('batchSize')
  const bucket = {
    endpoint: 'http://storage:7070', public_url: 'https://upload.example.test/temporary', bucket: 'temporary',
    region: 'local', access_key_id: 'id', secret_access_key: 'canary-secret',
  }
  expect(loadTemporaryBucket({})).toBeUndefined()
  expect(loadTemporaryBucket({ HUA_CLOUD_TEMP_BUCKET: JSON.stringify(bucket) }))
    .toMatchObject({ publicUrl: bucket.public_url, virtualHostedStyle: false, timeoutMs: 30_000 })
  for (const value of ['canary-secret', JSON.stringify({ ...bucket, timeout_ms: 120_000 })]) {
    let message = ''
    try {
      loadTemporaryBucket({ HUA_CLOUD_TEMP_BUCKET: value })
    } catch (error) {
      message = String(error)
    }
    expect(message).toContain('HUA_CLOUD_TEMP_BUCKET')
    expect(message).not.toContain('canary-secret')
  }
})
