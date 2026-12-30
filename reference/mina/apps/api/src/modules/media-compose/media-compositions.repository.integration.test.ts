import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { MediaCompositionsService } from './media-compositions.service'
import { DrizzleMediaCompositionsRepository, WORKER_LOST } from './media-compositions.repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `composition_test_${crypto.randomUUID().replaceAll('-', '')}`

/** Leases, ownership and the attempt log live in SQL; the in-memory double only mirrors them. */
describe.skipIf(!databaseUrl)('composition leases against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let repository: DrizzleMediaCompositionsRepository

  const debugOf = async (id: string) => (await client<{ error_debug_message: string | null }[]>`select error_debug_message from media_compositions where id = ${id}`)[0]!.error_debug_message

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['media_compositions'])
    repository = new DrizzleMediaCompositionsRepository(drizzle({ client }) as MinaDbClient)
  })

  afterAll(async () => {
    if (client) await client.end()
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
      await admin.end()
    }
  })

  test('B17: an interrupted admission rolls back and a lost composition reply is read by its original key', async () => {
    const db = drizzle({ client }) as MinaDbClient
    const service = new MediaCompositionsService(repository, { getReadyMediaObject: async () => ({ kind: 'video', byteSize: 1 }) } as never)
    const input = { ownerRef: 'episode:17', workflowId: 'wf', timeline: { clips: [{ mediaObjectId: 'source', shotId: 'shot' }] } }
    const insert = await service.prepare('acct', 'user', input)
    await expect(db.transaction(async tx => {
      await insert(tx, 'k', async () => true)
      throw new Error('interrupted admission')
    })).rejects.toThrow('interrupted admission')
    expect(await service.findByRequestId('acct', 'k')).toBeUndefined()
    await expect(db.transaction(tx => insert(tx, 'k', async () => false))).rejects.toMatchObject({ status: 409 })
    expect(await service.findByRequestId('acct', 'k')).toBeUndefined()
    const { id } = await db.transaction(tx => insert(tx, 'k', async () => true))
    const replay = await service.prepare('acct', 'user', input)
    expect((await db.transaction(tx => replay(tx, 'k', async () => true))).id).toBe(id)
    expect(await service.findByRequestId('acct', 'k')).toBe(id)
    expect(await service.findByRequestId('other', 'k')).toBeUndefined()
    const changed = await service.prepare('acct', 'user', { ...input, timeline: { clips: [{ mediaObjectId: 'different' }] } })
    await expect(db.transaction(tx => changed(tx, 'k', async () => true))).rejects.toMatchObject({ status: 409 })
    expect(await service.list('acct', input.ownerRef, 10)).toHaveLength(1)
    expect((await service.cancel('acct', id)).status).toBe('cancelled')
    expect(await service.findByRequestId('acct', 'k')).toBe(id)
  })

  test('a renewed lease is not taken over; a lapsed one is, and the lost worker is written down', async () => {
    await repository.create({ id: 'comp_a', accountId: 'account_a', ownerRef: 'episode:1', timeline: { clips: [{ mediaObjectId: 'media_1' }] } })
    const start = new Date('2026-11-25T00:00:00Z')
    const first = await repository.claim({ now: start, leaseMs: 60_000, maxAttempts: 2 })
    expect(first.claimed?.attemptCount).toBe(1)
    expect(await repository.renew('comp_a', 1, new Date(start.getTime() + 120_000))).toBe(true)
    expect(await repository.claim({ now: new Date(start.getTime() + 90_000), leaseMs: 60_000, maxAttempts: 2 })).toEqual({})

    const second = await repository.claim({ now: new Date(start.getTime() + 121_000), leaseMs: 60_000, maxAttempts: 2 })
    expect(second).toMatchObject({ lostAttempt: 1, claimed: { attemptCount: 2 } })
    expect(await debugOf('comp_a')).toBe(`[${WORKER_LOST}] attempt 1 stopped renewing its lease (its process exited, was killed, or stalled).`)
    // The first attempt no longer owns the row: it can neither renew nor record.
    expect(await repository.renew('comp_a', 1, new Date())).toBe(false)
    expect(await repository.requeue('comp_a', 1, 'late line')).toBe(false)
    expect(await repository.finish('comp_a', 1, { status: 'succeeded' })).toBeUndefined()

    const last = await repository.claim({ now: new Date(start.getTime() + 999_000), leaseMs: 60_000, maxAttempts: 2 })
    expect(last).toMatchObject({ lostAttempt: 2, failed: { status: 'failed', errorCode: WORKER_LOST } })
    expect((await debugOf('comp_a'))!.split('\n')).toHaveLength(2)
  })

  test('each attempt adds its line under the earlier ones, keeping the newest when full', async () => {
    await repository.create({ id: 'comp_b', accountId: 'account_a', ownerRef: 'episode:2', timeline: { clips: [{ mediaObjectId: 'media_1' }] } })
    const now = new Date()
    await repository.claim({ now, leaseMs: 60_000, maxAttempts: 2 })
    expect(await repository.requeue('comp_b', 1, '[MEDIA_COMPOSITION_DOWNLOAD_FAILED] attempt 1 failed while downloading clip 1/1: no data for 60 s')).toBe(true)
    await repository.claim({ now, leaseMs: 60_000, maxAttempts: 2 })
    const failed = await repository.finish('comp_b', 2, { status: 'failed', errorCode: 'MEDIA_COMPOSITION_UPLOAD_FAILED', errorDebugMessage: `[MEDIA_COMPOSITION_UPLOAD_FAILED] ${'x'.repeat(1_990)}` })
    expect(failed).toMatchObject({ status: 'failed', errorCode: 'MEDIA_COMPOSITION_UPLOAD_FAILED' })
    const debug = (await debugOf('comp_b'))!
    expect(debug).toHaveLength(2_000)
    expect(debug.endsWith('x')).toBe(true)
  })
})
