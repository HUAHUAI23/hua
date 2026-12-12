import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { eq, sql } from 'drizzle-orm'
import { normalizePostgresUrl } from '../../db/database-url'
import type { MinaDbClient } from '../../db/client'
import { modelProviderLeases } from '../../db/schema'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleModelProviderQueue } from './drizzle-provider-queue'
import { waitForModelRetry } from './call-policy'
import { waitForModelResultSave } from './persist-retry'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ?? (process.env.MINA_SCRIPT_CHECK_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `model_queue_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!databaseUrl)('provider admission across independent PostgreSQL workers', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!)); scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 6, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['model_provider_leases'])
    db = drizzle({ client }) as MinaDbClient
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() }
  })
  const worker = (concurrency = 2, maximumWaiting = 32) => new DrizzleModelProviderQueue(db, {
    concurrency, maximumWaiting, leaseMs: 3000, heartbeatMs: 400, pollMs: 30,
  })
  const rows = (key: string) => db.select().from(modelProviderLeases).where(eq(modelProviderLeases.channelKey, key))
  const until = async (check: () => Promise<boolean>) => {
    for (let attempt = 0; attempt < 60; attempt++) { if (await check()) return; await waitForModelRetry(30) }
    throw new Error('Admission state did not settle')
  }

  test('independent workers share a global capacity and finish a burst without leaked slots', async () => {
    const workers = [worker(), worker(), worker()]
    let active = 0, maximum = 0, complete = 0
    await Promise.all(Array.from({ length: 12 }, async (_, index) => {
      const lease = await workers[index % workers.length]!.acquire('burst', { maximumWaitMs: 15_000 })
      try { active++; maximum = Math.max(maximum, active); await waitForModelRetry(80); complete++ }
      finally { active--; lease.release() }
    }))
    expect(complete).toBe(12); expect(maximum).toBeLessThanOrEqual(2)
    await until(async () => (await rows('burst')).length === 0)
  }, 20_000)

  test('queue capacity is shared; cancellation clears a pending worker and another key is independent', async () => {
    const first = await worker(1, 1).acquire('cancel')
    const controller = new AbortController()
    const pending = worker(1, 1).acquire('cancel', { signal: controller.signal }).catch(error => error)
    try {
      await until(async () => (await rows('cancel')).some(row => row.state === 'queued'))
      await expect(worker(1, 1).acquire('cancel')).rejects.toMatchObject({ code: 'AI_PROVIDER_RATE_LIMITED' })
      const other = await worker(1, 1).acquire('other'); other.release()
      controller.abort(new Error('cancelled by author'))
      expect((await pending).message).toBe('cancelled by author')
      await until(async () => !(await rows('cancel')).some(row => row.state === 'queued'))
    } finally { controller.abort(); first.release() }
  }, 10_000)

  test('expired ownership is reclaimed and its late heartbeat cannot release the replacement worker', async () => {
    const first = await worker(1).acquire('expired')
    let second: Awaited<ReturnType<DrizzleModelProviderQueue['acquire']>> | undefined
    try {
      await db.update(modelProviderLeases).set({ expiresAt: sql`now() - interval '1 second'` }).where(eq(modelProviderLeases.channelKey, 'expired'))
      second = await worker(1).acquire('expired')
      await waitForModelResultSave(new Promise<void>(resolve => {
        if (first.signal?.aborted) resolve()
        else first.signal?.addEventListener('abort', () => resolve(), { once: true })
      }), undefined, 3000)
      expect(first.signal?.reason).toMatchObject({ code: 'AI_PROVIDER_UNAVAILABLE' })
      expect(second.signal?.aborted).toBe(false)
      first.release()
      expect((await rows('expired')).filter(row => row.state === 'running')).toHaveLength(1)
    } finally { first.release(); second?.release() }
  }, 10_000)
})
