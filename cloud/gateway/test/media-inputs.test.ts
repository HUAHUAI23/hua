import { expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { uuidv7 } from '@hua/ids'
import { sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import type { CloudDatabase } from '../../api/src/db/client.ts'
import { hasPostgres, withDatabase } from '../../api/test/postgres.ts'
import journal from '../drizzle/meta/_journal.json'
import { digestGatewayRequest, type AdmittedMediaTaskInput, type MediaInputRequest } from '../src/app.ts'
import { GatewayReservations } from '../src/billing/reserve.ts'
import { gatewaySchemas } from '../src/contracts/http.ts'
import { migrateGateway } from '../src/db/migrate.ts'
import { GatewayMediaInputs, type MediaInputServices } from '../src/media/inputs.ts'
import { withGateway } from './gateway-db.ts'
import { startObjectStore } from './object-store.ts'

const postgres = it.skipIf(!hasPostgres)
const invalid = { code: 'HUA_GW_INVALID_REQUEST', status: 400 }
const conflict = { code: 'HUA_GW_KEY_CONFLICT', status: 409 }
const expired = { code: 'HUA_GW_EXPIRED', status: 410 }

function png(text: string) {
  return new Uint8Array(Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.from(text)]))
}

function client(accountId: string) {
  return {
    client: { accountId, deviceId: uuidv7(), platform: 'linux' as const, clientVersion: '1' },
    authorization: { models: ['sample'], tier: 'free', concurrency: 2, priority: 1, entitlementVersion: 1n },
    signal: new AbortController().signal,
  }
}

function setup(db: CloudDatabase, store: ReturnType<typeof startObjectStore>, changes: Partial<MediaInputServices> = {}) {
  const inputs = new GatewayMediaInputs({
    db, storage: store.storage, ttlSeconds: 60, unavailableRetryAfterSeconds: 3,
    limits: (_, model) => model === 'text-only' ? undefined : { maxBytes: 64, maxInputs: 2, mimes: ['image/png', 'image/jpeg'] },
    ...changes,
  })
  const holds: string[] = []
  const reservations = new GatewayReservations({
    db, llmBilling: () => undefined, mediaBilling: () => ({ provider: 'fake', param: 'n', max: 1, spec: {} }), bindInputs: inputs.bind,
    api: { reserve: async (_tx, _account, ref) => {
      holds.push(ref.id)
      return { holdId: uuidv7(), H: 1n, priceVersion: 1n, expiresAt: new Date(Date.now() + 60_000) }
    } },
  })
  const account = uuidv7()
  const key = uuidv7()
  const prepare = (content: Uint8Array, slot = 'first', request: Partial<MediaInputRequest> = {}, owner = account) => {
    const body: MediaInputRequest = {
      client_task_id: key, kind: 'image', model: 'sample', slot, mime: 'image/png', bytes: String(content.byteLength),
      sha256: createHash('sha256').update(content).digest('hex'), ...request,
    }
    return inputs.prepare({ ...client(owner), paramsHash: digestGatewayRequest(body), request: body })
  }
  const task = (ids: string[], request: Partial<AdmittedMediaTaskInput['request']> = {}, owner = account): AdmittedMediaTaskInput => {
    const body = { client_task_id: key, kind: 'image' as const, model: 'sample', params: {}, inputs: ids, ...request }
    return {
      ...client(owner), lease: { id: 'slot' } as AdmittedMediaTaskInput['lease'], request: body, paramsHash: digestGatewayRequest(body),
    }
  }
  /** The order a task submitter must follow. */
  const submit = async (input: AdmittedMediaTaskInput) => {
    await inputs.verify(input)
    return reservations.acceptMedia(input)
  }
  const upload = async (content: Uint8Array<ArrayBuffer>, slot = 'first') => {
    const ticket = gatewaySchemas.MediaInput.parse(await prepare(content, slot))
    expect(await store.put(ticket.put_url, content, 'image/png')).toBe(200)
    return ticket
  }
  const rows = () => db.execute(sql`SELECT * FROM gateway.gateway_temp_objects ORDER BY slot`)
  const expire = () => db.execute(sql`UPDATE gateway.gateway_temp_objects SET expires_at = now() - interval '1 second'`)
  const rejectsWithoutTask = async (input: AdmittedMediaTaskInput, error: object) => {
    await expect(submit(input)).rejects.toMatchObject(error)
    expect(await db.execute(sql`SELECT id FROM gateway.gateway_tasks`)).toHaveLength(0)
    expect(holds).toHaveLength(0)
  }
  return { account, key, inputs, reservations, holds, prepare, task, submit, upload, rows, expire, rejectsWithoutTask }
}

type Fixture = ReturnType<typeof setup> & { db: CloudDatabase; store: ReturnType<typeof startObjectStore> }

function withInputs(run: (fixture: Fixture) => Promise<void>, changes?: Partial<MediaInputServices>) {
  return withGateway(async db => {
    const store = startObjectStore()
    try {
      await run({ ...setup(db, store, changes), db, store })
    } finally {
      await store.stop()
    }
  })
}

postgres('binds uploaded inputs to one task under concurrent submissions and stops their expiry', () => withInputs(async fixture => {
  const { account, key, store, upload, task, submit, rows, holds, prepare } = fixture
  const second = await upload(png('second'), 'second')
  const first = await upload(png('first'))
  const input = task([second.input_id, first.input_id])
  const results = await Promise.all(Array.from({ length: 8 }, () => submit(input)))
  const accepted = results.filter(result => result.outcome === 'accepted')
  expect(accepted).toHaveLength(1)
  expect(holds).toEqual([accepted[0]!.ref.id])
  const stored = await rows()
  expect(stored).toHaveLength(2)
  for (const row of stored) {
    expect(row).toMatchObject({ task_id: accepted[0]!.ref.id, purpose: 'input', expires_at: 'infinity' })
    expect(row.object_key).toBe(`gateway/${account}/${key}/input/${row.id}`)
  }
  expect(Buffer.from(store.objects.get(String(stored[0]!.object_key)) ?? [])).toEqual(Buffer.from(png('first')))
  expect(JSON.stringify(stored)).not.toContain('X-Amz')

  // A replay finds the bound inputs without reading storage again.
  const { reads } = store.state
  expect(await submit(input)).toMatchObject({ outcome: 'replayed', ref: accepted[0]!.ref })
  expect(store.state.reads).toBe(reads)
  await expect(prepare(png('first'))).rejects.toMatchObject(conflict)
  expect(await rows()).toEqual(stored)
}))

postgres('renews an unchanged slot, rejects changed content and separates accounts using one key', () => withInputs(async fixture => {
  const { prepare, rows } = fixture
  const content = png('first')
  const tickets = await Promise.all(Array.from({ length: 6 }, () => prepare(content)))
  expect(new Set(tickets.map(ticket => ticket.input_id)).size).toBe(1)
  await fixture.expire()
  const renewed = await prepare(content)
  expect(renewed.input_id).toBe(tickets[0]!.input_id)
  expect(Date.parse(renewed.expires_at)).toBeGreaterThan(Date.now())

  const before = await rows()
  for (const change of [
    { bytes: '9' }, { sha256: 'a'.repeat(64) }, { mime: 'image/jpeg' }, { model: 'other' }, { kind: 'video' as const },
  ]) await expect(prepare(content, 'first', change)).rejects.toMatchObject(conflict)
  expect(await rows()).toEqual(before)
  const other = await prepare(content, 'first', {}, uuidv7())
  expect(other.input_id).not.toBe(renewed.input_id)
}))

postgres('limits size, type, slot name and the number of slots even for concurrent requests', () => withInputs(async ({ prepare, rows }) => {
  const content = png('first')
  await expect(prepare(content, 'first', { bytes: '65' })).rejects.toMatchObject({ code: 'HUA_GW_INPUT_TOO_LARGE', status: 413 })
  await expect(prepare(content, 'first', { bytes: '9223372036854775807' })).rejects.toMatchObject({ code: 'HUA_GW_INPUT_TOO_LARGE' })
  await expect(prepare(content, 'first', { mime: 'image/svg+xml' })).rejects.toMatchObject(invalid)
  await expect(prepare(content, 'first', { model: 'text-only' })).rejects.toMatchObject(invalid)
  await expect(prepare(content, 'x'.repeat(129))).rejects.toMatchObject(invalid)
  expect(await rows()).toHaveLength(0)

  const results = await Promise.allSettled(['a', 'b', 'c', 'd', 'e'].map(slot => prepare(content, slot)))
  const refused = results.filter(result => result.status === 'rejected')
  expect(refused).toHaveLength(3)
  for (const { reason } of refused) expect(reason).toMatchObject(invalid)
  const [slot] = await rows()
  expect(await prepare(content, String(slot!.slot))).toMatchObject({ input_id: slot!.id })
}))

postgres('rejects missing, foreign, repeated, mismatched and expired references before any task or hold', () => withInputs(async fixture => {
  const { prepare, upload, task, rejectsWithoutTask, submit } = fixture
  const { input_id: id } = await upload(png('first'))
  const pending = await prepare(png('second'), 'second')
  await rejectsWithoutTask(task([uuidv7()]), invalid)
  await rejectsWithoutTask(task([id], {}, uuidv7()), invalid)
  await rejectsWithoutTask(task([id], { client_task_id: uuidv7() }), invalid)
  await rejectsWithoutTask(task([id], { model: 'other' }), invalid)
  await rejectsWithoutTask(task([id], { kind: 'video' }), invalid)
  await rejectsWithoutTask(task([id, id]), invalid)
  await rejectsWithoutTask(task([id, pending.input_id]), invalid)
  await rejectsWithoutTask({ ...task([pending.input_id]), signal: AbortSignal.abort() }, { name: 'GatewayClientDisconnectedError' })
  // Skipping verification must not bind an unchecked upload.
  await expect(fixture.reservations.acceptMedia(task([pending.input_id]))).rejects.toMatchObject(invalid)

  // The first input was verified above, and still expires.
  await fixture.expire()
  await rejectsWithoutTask(task([id]), expired)
  await rejectsWithoutTask(task([id], {}, uuidv7()), invalid)
  await expect(fixture.reservations.acceptMedia(task([id]))).rejects.toMatchObject(expired)

  // Cleanup may have removed the objects, so renewal asks for the upload again.
  fixture.store.objects.clear()
  await fixture.db.execute(sql`UPDATE gateway.gateway_temp_objects SET deleted_at = now()`)
  const renewed = await prepare(png('first'))
  expect(renewed.input_id).toBe(id)
  await rejectsWithoutTask(task([id]), invalid)
  await upload(png('first'))
  expect(await submit(task([id]))).toMatchObject({ outcome: 'accepted' })
}))

postgres('checks the stored bytes when the bucket ignores checksums and keeps verified content after a later upload', () => withInputs(async fixture => {
  const { store, prepare, task, rejectsWithoutTask, submit, inputs, rows } = fixture
  store.state.checksums = false
  const content = png('first')
  const ticket = await prepare(content)
  const input = task([ticket.input_id])
  expect(await store.put(ticket.put_url, png('other'), 'image/png')).toBe(200)
  await rejectsWithoutTask(input, invalid)
  const [unverified] = await rows()
  expect(unverified!.verified_at).toBeNull()
  expect(store.objects.has(String(unverified!.object_key))).toBe(false)

  // The digest is right, but the declared type is not.
  const text = new TextEncoder().encode('plain text')
  const disguised = await prepare(text, 'second')
  expect(await store.put(disguised.put_url, text, 'image/png')).toBe(200)
  await rejectsWithoutTask(task([disguised.input_id]), invalid)

  expect(await store.put(ticket.put_url, content, 'image/png')).toBe(200)
  await inputs.verify(input)
  expect(await store.put(ticket.put_url, png('other'), 'image/png')).toBe(200)
  expect(await submit(input)).toMatchObject({ outcome: 'accepted' })
  expect(Buffer.from(store.objects.get(String(unverified!.object_key)) ?? [])).toEqual(Buffer.from(content))
}))

postgres('reports a storage outage as retryable and recovers with the same key', () => withInputs(async fixture => {
  const { store, upload, task, rejectsWithoutTask, submit } = fixture
  const input = task([(await upload(png('first'))).input_id])
  store.state.down = true
  await rejectsWithoutTask(input, { code: 'HUA_GW_ADMISSION_UNAVAILABLE', status: 503, retryable: true, retryAfterSeconds: 3 })
  store.state.down = false
  expect(await submit(input)).toMatchObject({ outcome: 'accepted' })
}))

it('refuses a lifetime that cannot be signed', () => {
  for (const ttlSeconds of [0, 1.5, 604_801]) {
    expect(() => new GatewayMediaInputs({ ttlSeconds } as MediaInputServices)).toThrow('ttlSeconds')
  }
})

postgres('upgrades the previous schema and never accepts an input without its model', () => withDatabase(async db => {
  const folder = await mkdtemp(join(tmpdir(), 'hua-gateway-migration-'))
  try {
    await mkdir(join(folder, 'meta'))
    await writeFile(join(folder, 'meta/_journal.json'), JSON.stringify({ ...journal, entries: journal.entries.slice(0, 1) }))
    await copyFile(new URL('../drizzle/0001_gateway.sql', import.meta.url), join(folder, '0001_gateway.sql'))
    await migrate(db, { migrationsFolder: folder, migrationsSchema: 'gateway' })
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
  const store = startObjectStore()
  try {
    const { account, key, task, rejectsWithoutTask } = setup(db, store)
    const id = uuidv7()
    await db.execute(sql`INSERT INTO gateway.gateway_temp_objects
      (id, account_id, client_task_id, purpose, slot, object_key, mime, sha256, bytes, expires_at)
      VALUES (${id}, ${account}, ${key}, 'input', 'first', 'key', 'image/png', 'digest', 8, now() + interval '1 hour')`)
    await migrateGateway(db)
    expect(await db.execute(sql`SELECT kind, model_key, verified_at FROM gateway.gateway_temp_objects`))
      .toMatchObject([{ kind: null, model_key: null, verified_at: null }])
    await rejectsWithoutTask(task([id]), invalid)
  } finally {
    await store.stop()
  }
}))
