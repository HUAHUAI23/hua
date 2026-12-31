import { expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import type { CloudDatabase } from '../../api/src/db/client.ts'
import { setupOrders } from '../../api/test/orders-fixture.ts'
import { buy, payment } from '../../api/test/payments-fixture.ts'
import { hasPostgres } from '../../api/test/postgres.ts'
import { digestGatewayRequest, type AdmittedMediaTaskInput, type MediaInputRequest } from '../src/app.ts'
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

// Use real time by default for rows stamped by the database.
function fixture(db: CloudDatabase, store: ReturnType<typeof startObjectStore>, start = Date.now()) {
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
  return { at, alerts, cleanup, task, object, stored, ids, deleted, advanceClock: (ms: number) => { now = start + ms } }
}

function withCleanup(
  run: (f: ReturnType<typeof fixture>, db: CloudDatabase, store: ReturnType<typeof startObjectStore>) => Promise<void>,
  start?: number,
) {
  return withGateway(async db => {
    const store = startObjectStore()
    try {
      await run(fixture(db, store, start), db, store)
    } finally {
      await store.stop()
    }
  })
}

/** One input slot of a new account, with the request that reserves, renews and verifies it. */
function inputSlot(db: CloudDatabase, storage: TemporaryStorage) {
  const inputs = new GatewayMediaInputs({
    db, storage, ttlSeconds: 60, unavailableRetryAfterSeconds: 1,
    limits: () => ({ maxBytes: 64, maxInputs: 1, mimes: ['image/png'] }),
  })
  const account = uuidv7()
  const content = Buffer.from('\x89PNG\r\n\x1a\nslot', 'latin1')
  const request: MediaInputRequest = {
    client_task_id: uuidv7(), kind: 'image', model: 'sample', slot: 'first', mime: 'image/png',
    bytes: String(content.length), sha256: createHash('sha256').update(content).digest('hex'),
  }
  const caller = {
    client: { accountId: account, deviceId: uuidv7(), platform: 'linux' as const, clientVersion: '1' },
    authorization: { models: ['sample'], tier: 'free' as const, concurrency: 1, priority: 1, entitlementVersion: 1n },
    signal: new AbortController().signal,
  }
  const prepare = () => inputs.prepare({ ...caller, paramsHash: digestGatewayRequest(request), request })
  const verify = (id: string) => {
    const task = {
      client_task_id: request.client_task_id, kind: 'image' as const, model: 'sample', prompt: 'p', inputs: [id], params: {},
    }
    return inputs.verify({
      ...caller, lease: { id: 'slot' } as AdmittedMediaTaskInput['lease'], paramsHash: digestGatewayRequest(task), request: task,
    })
  }
  return { content, prepare, verify }
}

/** Let the input expire long enough ago for cleanup to take it. */
const expire = (db: CloudDatabase) => db.execute(sql`
  UPDATE gateway.gateway_temp_objects SET expires_at = now() - interval '1 hour', updated_at = now() - interval '1 hour'
  WHERE kind IS NOT NULL`)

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
    const { prepare } = inputSlot(db, store.storage)
    const ticket = await prepare()
    await db.execute(sql`UPDATE gateway.gateway_temp_objects SET verified_at = now()`)
    const removing = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    advanceClock(HOUR)
    // One record per pass: by the advanced clock the renewed record is due again.
    const removal = cleanup({
      storage: { remove: async () => { removing.resolve(); await release.promise } }, limits: { batchSize: 1 },
    }).removeObjects()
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

for (const failure of ['one DELETE fails while the other is still running', 'both DELETEs outlast the storage timeout']) {
  postgres(`keeps a renewed upload when ${failure}`, () =>
    withCleanup(async ({ cleanup }, db) => {
      const partial = failure.startsWith('one')
      // Only the timeout case lets the storage client give up on a request.
      const store = startObjectStore(partial ? 5_000 : 300)
      const logs = captureLogs()
      try {
        const { content, prepare, verify } = inputSlot(db, store.storage)
        const first = await prepare()
        expect(await store.put(first.put_url, content, 'image/png')).toBe(200)
        await verify(first.input_id)
        const old = [...store.objects.keys()]
        const upload = old.find(key => key.includes('/upload/'))!
        const release = Promise.withResolvers<void>()
        store.state.held.set(upload, release.promise)
        if (partial) store.state.stuck.add(old.find(key => key.includes('/input/'))!)
        else store.state.held.set(old.find(key => key.includes('/input/'))!, release.promise)
        await expire(db)
        expect(await cleanup({ storage: store.storage }).removeObjects()).toBe(0)

        const second = await prepare()
        expect(second.input_id).toBe(first.input_id)
        expect(await store.put(second.put_url, content, 'image/png')).toBe(200)
        await verify(second.input_id)
        const renewed = [...store.objects.keys()].filter(key => !old.includes(key))
        expect(renewed).toHaveLength(2)
        release.resolve()
        while (store.objects.has(upload)) await Bun.sleep(5)
        expect(renewed.filter(key => store.objects.has(key))).toEqual(renewed)

        // The old keys stay recorded until a later pass confirms their removal. They do not take a slot.
        store.state.stuck.clear()
        store.state.held.clear()
        await db.execute(sql`UPDATE gateway.gateway_temp_objects SET updated_at = now() - interval '1 hour'
          WHERE kind IS NULL`)
        expect(await cleanup({ storage: store.storage }).removeObjects()).toBe(1)
        expect([...store.objects.keys()].sort()).toEqual(renewed.sort())
        expect((await prepare()).input_id).toBe(first.input_id)
      } finally {
        logs.restore()
        await store.stop()
      }
    }))
}

postgres('does not mark a renewed input verified from a check of its earlier upload', () =>
  withCleanup(async (_fixture, db, store) => {
    const reading = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let hold = false
    const { content, prepare, verify } = inputSlot(db, {
      signUpload: terms => store.storage.signUpload(terms),
      signDownload: (key, ttl) => store.storage.signDownload(key, ttl),
      write: (key, bytes, mime) => store.storage.write(key, bytes, mime),
      remove: key => store.storage.remove(key),
      read: async (key, limit) => {
        const bytes = await store.storage.read(key, limit)
        if (hold) {
          reading.resolve()
          await release.promise
        }
        return bytes
      },
    })
    const ticket = await prepare()
    await store.put(ticket.put_url, content, 'image/png')
    hold = true
    const verifying = verify(ticket.input_id)
    await reading.promise
    await expire(db)
    await prepare()
    release.resolve()
    await verifying
    expect([...await db.execute(sql`SELECT verified_at FROM gateway.gateway_temp_objects WHERE kind IS NOT NULL`)])
      .toEqual([{ verified_at: null }])
  }))

postgres('keeps billing moving and finishes the removal on SIGTERM while storage is slow', () =>
  withCleanup(async ({ object, deleted }, db, store) => {
    const setup = await setupOrders(db)
    const item = await object('input', -HOUR)
    await db.execute(sql`UPDATE gateway.gateway_temp_objects SET updated_at = now() - interval '1 hour'`)
    const release = Promise.withResolvers<void>()
    for (const key of item.keys) store.state.held.set(key, release.promise)
    const [row] = await db.execute<{ name: string }>(sql`SELECT current_database() AS name`)
    const url = new URL(process.env.HUA_CLOUD_TEST_DATABASE_URL!)
    url.pathname = '/' + row!.name
    const child = Bun.spawn([process.execPath, new URL('../../worker/src/index.ts', import.meta.url).pathname], {
      env: {
        PATH: process.env.PATH, HUA_CLOUD_ENV: 'development', HUA_CLOUD_DATABASE_URL: url.href,
        HUA_CLOUD_PUBLIC_URL: 'https://cloud.example.test', HUA_CLOUD_WORKER_HOST: '127.0.0.1', HUA_CLOUD_WORKER_PORT: '0',
        // Another key than the channel was sealed with, so the payment check fails before it could reach the provider.
        HUA_CLOUD_PAYMENT_KEYS: JSON.stringify({ active: '1', keys: { 1: Buffer.alloc(32, 7).toString('base64') } }),
        HUA_CLOUD_TEMP_BUCKET: JSON.stringify({ ...store.bucket, timeout_ms: 60_000 }),
      },
      stdout: 'ignore', stderr: 'ignore',
    })
    const until = async (done: () => boolean | Promise<boolean>) => {
      const deadline = performance.now() + 10_000
      while (!await done()) {
        if (child.exitCode !== null || performance.now() > deadline) throw new Error('The worker made no progress')
        await Bun.sleep(20)
      }
    }
    try {
      await until(() => store.state.deletes.length === 2)
      const { orderId } = await buy(setup, db, 'studio')
      await setup.orders.cancel(setup.accountId, 'cancel', orderId)
      await until(async () => (await payment(db, orderId)).last_error_code === 'HUA_PAYMENT_UNAVAILABLE')
      expect(await deleted(item)).toBe(false)
      child.kill('SIGTERM')
      await Bun.sleep(100)
      expect(child.exitCode).toBeNull()
      release.resolve()
      expect(await child.exited).toBe(0)
      expect(await deleted(item)).toBe(true)
    } finally {
      release.resolve()
      child.kill('SIGKILL')
      await child.exited
    }
  }), 30_000)

for (const [date, cutoff] of [
  ['2026-12-31', '2025-06-30'],
  ['2025-08-31', '2024-02-29'],
] as const) {
  const start = Date.parse(date + 'T12:00:00Z')
  const boundary = Date.parse(cutoff + 'T12:00:00Z') - start
  postgres(`purges ended calls and tasks after 18 months on ${date}, keeping open records and undeleted objects`, () =>
    withCleanup(async ({ at, cleanup, task, object, ids }, db) => {
      const old = boundary - HOUR
      const recent = boundary + HOUR
      const call = async (status: string, created: number) => {
        const row = record()
        await db.execute(insertCall(row))
        await db.execute(sql`UPDATE gateway.gateway_llm_calls
          SET status = ${status}, created_at = ${at(created)} WHERE id = ${row.id}`)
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
    }, start))
}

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
