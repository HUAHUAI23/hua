import { expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { createReceiptTestRuntime } from '../../test/fixtures/agent-receipt-runtime'
import { createAgentKernel } from './agent-kernel'
import { DrizzleAgentKernelRepository } from './agent-kernel.drizzle-repository'

for (const paused of [false, true]) test(`SIGKILL after HTTP provider acceptance recovers one receipt, job and charge with paused=${paused}`, async () => {
  if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use test-offline.py.')
  const scope = `agent_receipt_crash_${crypto.randomUUID().replaceAll('-', '')}`
  const admin = postgres(process.env.MINA_POSTGRES_TEST_DATABASE_URL!, { max: 1, onnotice() {} })
  await admin.unsafe(`CREATE SCHEMA "${scope}"`)
  const url = new URL(process.env.MINA_POSTGRES_TEST_DATABASE_URL!); url.searchParams.set('search_path', scope)
  const client = postgres(url.toString(), { max: 10, onnotice() {} })
  const repository = new DrizzleAgentKernelRepository(drizzle({ client }) as MinaDbClient)
  let child: ReturnType<typeof spawn> | undefined, exited: Promise<unknown> | undefined
  let watchdog: ReturnType<typeof setTimeout> | undefined
  const accepted = Promise.withResolvers<void>(), reply = Promise.withResolvers<void>()
  let submissions = 0, lookups = 0
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    if (request.method === 'POST') {
      submissions += 1
      const { idempotencyKey } = await request.json() as { idempotencyKey: string }
      await client`INSERT INTO test_provider_receipts (idempotency_key, receipt_id) VALUES (${idempotencyKey}, 'provider-job-1') ON CONFLICT DO NOTHING`
      accepted.resolve()
      await reply.promise
      return Response.json({ id: 'provider-job-1', idempotencyKey })
    }
    lookups += 1
    const key = new URL(request.url).searchParams.get('key') ?? ''
    const [receipt] = await client`SELECT receipt_id, idempotency_key FROM test_provider_receipts WHERE idempotency_key = ${key}`
    return receipt ? Response.json({ id: receipt.receipt_id, idempotencyKey: receipt.idempotency_key }) : new Response(null, { status: 404 })
  } })
  const providerUrl = server.url.toString().replace(/\/$/, '')
  try {
    await createSchemaTables(client, ['chat_threads', 'chat_assistant_runs', 'agent_sessions', 'agent_objectives', 'agent_objective_model_calls',
      'agent_tool_calls', 'agent_outbox', 'agent_session_items', 'agent_session_jobs', 'agent_job_targets', 'agent_session_gates'])
    await client.unsafe('CREATE TABLE test_provider_receipts (idempotency_key text PRIMARY KEY, receipt_id text NOT NULL UNIQUE)')
    await client.unsafe('CREATE TABLE test_wakes (id text PRIMARY KEY)')
    await client`INSERT INTO chat_threads (id, account_id) VALUES ('thread', 'acct')`
    await repository.createSession({ id: 'session', accountId: 'acct', userId: 'user', threadId: 'thread', agentKey: 'demo',
      agentVersion: 1, autonomy: 'auto', workMode: 'task', workGoal: 'Render the clip', budgetCredits: 100 })
    child = spawn(process.execPath, ['--no-env-file', 'apps/api/src/test/fixtures/agent-receipt-crash-worker.ts'], {
      cwd: resolve(import.meta.dir, '../../../../..'), stdio: ['ignore', 'pipe', 'pipe'], env: {
        ...process.env, MINA_TEST_AGENT_RECEIPT_DATABASE: url.toString(), MINA_TEST_AGENT_RECEIPT_PROVIDER: providerUrl,
      },
    })
    let output = ''
    const collect = (data: Buffer) => { output = (output + data.toString()).slice(-6_000) }
    child.stdout!.on('data', collect); child.stderr!.on('data', collect)
    exited = new Promise((done, reject) => { child!.once('close', (code, signal) => done({ code, signal })); child!.once('error', reject) })
    watchdog = setTimeout(() => accepted.reject(new Error(`Provider did not accept request: ${output}`)), 12_000)
    await accepted.promise
    child.kill('SIGKILL')
    expect(await exited).toEqual({ code: null, signal: 'SIGKILL' })
    expect(submissions).toBe(1)
    expect((await repository.findToolCall('session', 'paid-call'))?.status).toBe('running')
    expect((await repository.findToolCall('session', 'paid-call'))?.receipt).toBeUndefined()
    expect((await repository.findSessionById('session'))?.reservedCredits).toBe(10)
    if (paused) await repository.updateSession('session', { paused: true, workStatus: 'paused' })
    await client`UPDATE agent_tool_calls SET lease_until = '2025-01-01' WHERE session_id = 'session' AND call_id = 'paid-call'`
    const first = createAgentKernel(createReceiptTestRuntime(repository, client, providerUrl).deps)
    const second = createAgentKernel(createReceiptTestRuntime(repository, client, providerUrl).deps)
    await Promise.all([first.maintenance.advance(), second.maintenance.advance()])
    expect(submissions).toBe(1)
    expect(lookups).toBeGreaterThan(0)
    expect((await repository.findToolCall('session', 'paid-call'))?.receipt).toEqual({ id: 'provider-job-1', idempotencyKey: 'session:paid-call' })
    const jobs = await repository.listJobs('session', 10)
    expect(jobs).toHaveLength(1)
    await first.signals.targetSettled('clip', 'provider-job-1', 'succeeded')
    await Promise.all([first.maintenance.advance(), second.maintenance.advance()])
    expect(await repository.findSessionById('session')).toMatchObject({ spentCredits: 7, reservedCredits: 0,
      ...(paused ? { paused: true, workStatus: 'paused' } : {}) })
    expect((await repository.listJobs('session', 10))[0]?.status).toBe('succeeded')
    expect(submissions).toBe(1)
    expect([...(await client`SELECT count(*)::int AS count FROM test_provider_receipts`)]).toEqual([{ count: 1 }])
    if (paused) expect([...(await client`SELECT count(*)::int AS count FROM test_wakes`)]).toEqual([{ count: 0 }])
    await Promise.all([first.drain(), second.drain()])
  } finally {
    clearTimeout(watchdog)
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
    reply.resolve()
    await server.stop(true)
    await client.end({ timeout: 1 })
    await admin.unsafe(`DROP SCHEMA "${scope}" CASCADE`); await admin.end({ timeout: 1 })
  }
}, 20_000)
