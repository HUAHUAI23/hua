import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { normalizePostgresUrl } from '../../db/database-url'
import { createKnowledgeTables } from '../../test/db/create-knowledge-tables'
import { contentFingerprint } from './domain/content-fingerprint'
import { DrizzleKnowledgeJobsRepository } from './repositories/drizzle-knowledge-jobs.repository'
import { KnowledgeJobFailure, KnowledgeWorker } from './workers/knowledge-worker'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const until = async (check: () => boolean | Promise<boolean>) => {
  const deadline = Date.now() + 5000
  while (!await check()) { if (Date.now() > deadline) throw new Error('Task state did not converge.'); await Bun.sleep(20) }
}

describe.skipIf(!url)('knowledge durable jobs on PostgreSQL', () => {
  const schema = `knowledge_jobs_${crypto.randomUUID().replaceAll('-', '')}`
  let control: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, jobs: DrizzleKnowledgeJobsRepository
  beforeAll(async () => {
    control = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} })
    await control.unsafe(`CREATE SCHEMA "${schema}"`)
    const parsed = new URL(normalizePostgresUrl(url!)); parsed.searchParams.set('search_path', `${schema},public`)
    client = postgres(parsed.toString(), { max: 8, prepare: false, onnotice: () => {} })
    await client.unsafe('CREATE TABLE chat_assistant_runs(id text primary key); CREATE TABLE agent_llm_calls(id text primary key, prompt_source text not null);')
    await createKnowledgeTables(client); jobs = new DrizzleKnowledgeJobsRepository(drizzle({ client }))
  }, 30000)
  beforeEach(async () => { await client`TRUNCATE knowledge_jobs CASCADE` })
  afterAll(async () => { if (client) await client.end(); if (control) { await control.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); await control.end() } })
  const enqueue = (key: string = crypto.randomUUID(), keys = ['one', 'two']) => jobs.enqueue({ kind: 'extract', targetId: 'fixed-document-version', inputSnapshot: { documentVersionId: 'fixed-document-version', profileVersionId: 'fixed-profile-version' }, idempotencyKey: key, items: keys.map(key => ({ key, inputHash: contentFingerprint(key) })) })

  test('preparation failure is reported without blocking existing jobs', async () => {
    const job = await enqueue('prepare-failure', []), errors: unknown[] = []
    const worker = new KnowledgeWorker(jobs, { extract: { async run() {} } }, { prepare: async () => { throw new Error('Seed needs attention') }, report: error => { errors.push(error) }, pollMs: 100 })
    worker.start()
    try { await until(async () => (await jobs.get(job.id))?.state === 'succeeded') }
    finally { expect(await worker.drain(1000)).toBe(true) }
    expect(errors.length).toBeGreaterThan(0)
    expect((errors[0] as Error).message).toBe('Seed needs attention')
  })
  test('preparation is shared by concurrent polls and participates in stop/drain', async () => {
    const job = await enqueue('prepare-drain', [])
    let preparations = 0, release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const worker = new KnowledgeWorker(jobs, { extract: { async run() {} } }, { prepare: async () => { preparations++; await gate }, pollMs: 10000 })
    worker.start()
    const polls = [worker.tick(), worker.tick()]
    await until(() => preparations === 1)
    expect(await worker.drain(10)).toBe(false)
    release(); await Promise.all(polls)
    expect(await worker.drain(1000)).toBe(true)
    expect(preparations).toBe(1)
    expect((await jobs.get(job.id))?.state).toBe('queued')
  })

  test('concurrent enqueue is idempotent and queue claims cannot share a job', async () => {
    const [first, duplicate] = await Promise.all([enqueue('same-key'), enqueue('same-key')])
    expect(first.id).toBe(duplicate.id); expect(await jobs.items(first.id)).toHaveLength(2)
    await expect(jobs.enqueue({ kind: 'extract', targetId: first.targetId, inputSnapshot: { changed: true }, idempotencyKey: 'same-key', items: [] })).rejects.toMatchObject({ code: 'KNOWLEDGE_REVISION_CONFLICT' })
    await expect((async () => { await client`UPDATE knowledge_jobs SET input_snapshot='{}' WHERE id=${first.id}` })()).rejects.toMatchObject({ code: '23514' })
    const second = await enqueue()
    const claims = await Promise.all([jobs.claim('worker-a', ['extract'], 60_000), jobs.claim('worker-b', ['extract'], 60_000), jobs.claim('worker-c', ['extract'], 60_000)])
    expect(claims.filter(Boolean).map(item => item!.job.id).sort()).toEqual([first.id, second.id].sort())
    expect(new Set(claims.filter(Boolean).map(item => item!.lease.token)).size).toBe(2)
  })
  test('expired owner cannot heartbeat or checkpoint; a new owner retains completed units', async () => {
    const job = await enqueue(), old = (await jobs.claim('old', ['extract'], 60_000))!
    await jobs.startItem(old.lease, 'one'); await jobs.checkpoint(old.lease, 'one', 'candidate-batch-one')
    await expect((async () => { await client`UPDATE knowledge_job_items SET result_ref='overwrite' WHERE job_id=${job.id} AND item_key='one'` })()).rejects.toMatchObject({ code: '23514' })
    await jobs.startItem(old.lease, 'two')
    await client`UPDATE knowledge_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${job.id}`
    expect(await jobs.heartbeat(old.lease, 60_000)).toEqual({ valid: false, cancelRequested: false })
    await expect(jobs.checkpoint(old.lease, 'two', 'late-result')).rejects.toMatchObject({ code: 'KNOWLEDGE_LEASE_LOST' })
    const recovered = (await jobs.claim('replacement', ['extract'], 60_000))!
    expect(recovered.job.attempt).toBe(2); expect(recovered.lease.token).not.toBe(old.lease.token)
    expect(await jobs.startItem(recovered.lease, 'one')).toBeUndefined()
    expect((await jobs.startItem(recovered.lease, 'two'))?.attempt).toBe(2)
    await expect(jobs.checkpoint(old.lease, 'two', 'late-result')).rejects.toMatchObject({ code: 'KNOWLEDGE_LEASE_LOST' })
    await jobs.checkpoint(recovered.lease, 'two', 'candidate-batch-two')
    expect(await jobs.finish(recovered.lease)).toBe('succeeded')
    expect((await jobs.items(job.id)).map(item => item.resultRef)).toEqual(['candidate-batch-one', 'candidate-batch-two'])
    const [row] = await client`SELECT lease_owner,lease_token,lease_until FROM knowledge_jobs WHERE id=${job.id}`
    expect(row).toEqual({ lease_owner: null, lease_token: null, lease_until: null })
  })
  test('cancellation fences results and explicit retry preserves successful checkpoints', async () => {
    const job = await enqueue(), claim = (await jobs.claim('worker', ['extract'], 60_000))!
    await jobs.startItem(claim.lease, 'one'); await jobs.checkpoint(claim.lease, 'one', 'durable-output')
    await jobs.startItem(claim.lease, 'two'); await jobs.cancel(job.id)
    expect(await jobs.heartbeat(claim.lease, 60_000)).toEqual({ valid: true, cancelRequested: true })
    await expect(jobs.checkpoint(claim.lease, 'two', 'canceled-output')).rejects.toMatchObject({ code: 'KNOWLEDGE_LEASE_LOST' })
    expect(await jobs.finish(claim.lease)).toBe('canceled')
    expect((await jobs.items(job.id)).map(item => item.state)).toEqual(['succeeded', 'canceled'])
    expect((await jobs.retry(job.id)).state).toBe('queued')
    expect((await jobs.items(job.id)).map(item => item.state)).toEqual(['succeeded', 'queued'])
    const canceled = await enqueue(); await jobs.cancel(canceled.id)
    expect((await jobs.get(canceled.id))?.state).toBe('canceled')
    expect((await jobs.items(canceled.id)).every(item => item.state === 'canceled')).toBe(true)
  })
  test('workers bound concurrency, heartbeat, retry transient failures and drain on shutdown', async () => {
    const enqueued = await Promise.all(Array.from({ length: 4 }, () => enqueue(crypto.randomUUID(), ['one'])))
    let running = 0, maximum = 0, release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve }), seen = new Map<string, number>()
    const worker = new KnowledgeWorker(jobs, { extract: { async run(claim) {
      running++; maximum = Math.max(maximum, running)
      try {
        const unit = await jobs.startItem(claim.lease, 'one'); if (!unit) return
        seen.set(claim.job.id, (seen.get(claim.job.id) ?? 0) + 1)
        await gate
        if (claim.job.id === enqueued[0]!.id && claim.job.attempt === 1) throw new KnowledgeJobFailure('PROVIDER_BUSY', true)
        await jobs.checkpoint(claim.lease, 'one', `result-${claim.job.id}`)
      } finally { running-- }
    } } }, { concurrency: 2, leaseMs: 400, heartbeatMs: 50, pollMs: 30 })
    try {
      worker.start(); await until(() => running === 2)
      await Bun.sleep(500)
      expect((await client`SELECT count(*)::int AS count FROM knowledge_jobs WHERE state='running' AND lease_until>clock_timestamp()`)[0]!.count).toBe(2)
      expect(maximum).toBe(2); release()
      await until(async () => (await jobs.get(enqueued[0]!.id))?.state === 'retry_wait')
      await client`UPDATE knowledge_jobs SET available_at=clock_timestamp() WHERE id=${enqueued[0]!.id}`
      await until(async () => (await Promise.all(enqueued.map(job => jobs.get(job.id)))).every(job => job?.state === 'succeeded'))
      expect(seen.get(enqueued[0]!.id)).toBe(2); expect([...seen.values()].sort()).toEqual([1, 1, 1, 2])
      expect(await worker.drain(1000)).toBe(true)
      const queuedAfterStop = await enqueue(); await worker.tick(); expect((await jobs.get(queuedAfterStop.id))?.state).toBe('queued')
    } finally { release(); worker.abort(); await worker.drain(1000) }
  }, 10000)
  test('heartbeat loss aborts work and a late handler cannot publish', async () => {
    const job = await enqueue(crypto.randomUUID(), ['one'])
    let started = false, aborted = false, lostWrite = false, finish!: () => void
    const gate = new Promise<void>(resolve => { finish = resolve })
    const worker = new KnowledgeWorker(jobs, { extract: { async run(claim, signal) {
      await jobs.startItem(claim.lease, 'one'); started = true
      signal.addEventListener('abort', () => { aborted = true }, { once: true })
      await gate // Deliberately emulate a provider that does not honor abort.
      try { await jobs.checkpoint(claim.lease, 'one', 'late-output') } catch { lostWrite = true; throw new KnowledgeJobFailure('KNOWLEDGE_LEASE_LOST') }
    } } }, { concurrency: 1, leaseMs: 1000, heartbeatMs: 50, pollMs: 10_000 })
    try {
      worker.start(); await until(() => started)
      await client`UPDATE knowledge_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${job.id}`
      await until(() => aborted); worker.stop()
      const next = (await jobs.claim('replacement', ['extract'], 60_000))!
      await jobs.startItem(next.lease, 'one'); await jobs.checkpoint(next.lease, 'one', 'new-output'); await jobs.finish(next.lease)
      finish(); expect(await worker.drain(1000)).toBe(true); expect(lostWrite).toBe(true)
      expect((await jobs.items(job.id))[0]?.resultRef).toBe('new-output')
    } finally { finish(); worker.abort(); await worker.drain(1000) }
  })
})
