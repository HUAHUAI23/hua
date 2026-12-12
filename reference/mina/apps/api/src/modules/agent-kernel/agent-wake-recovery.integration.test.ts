import { expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { createJobTestRuntime } from '../../test/fixtures/agent-job-runtime'
import { createAgentKernel } from './agent-kernel'
import { DrizzleAgentKernelRepository } from './agent-kernel.drizzle-repository'

const tables = ['chat_threads', 'chat_assistant_runs', 'agent_sessions', 'agent_objectives', 'agent_objective_model_calls', 'agent_tool_calls', 'agent_outbox',
  'agent_session_items', 'agent_session_jobs', 'agent_job_targets', 'agent_session_gates']

const setup = async () => {
  if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use test-offline.py.')
  const scope = `agent_wake_crash_${crypto.randomUUID().replaceAll('-', '')}`
  const admin = postgres(process.env.MINA_POSTGRES_TEST_DATABASE_URL!, { max: 1, onnotice() {} })
  await admin.unsafe(`CREATE SCHEMA "${scope}"`)
  const url = new URL(process.env.MINA_POSTGRES_TEST_DATABASE_URL!); url.searchParams.set('search_path', scope)
  const client = postgres(url.toString(), { max: 5, onnotice() {} })
  await createSchemaTables(client, tables)
  await client.unsafe(`CREATE TABLE test_wake_runs (
    client_message_id text PRIMARY KEY,
    run_id text NOT NULL UNIQUE,
    message_id text NOT NULL,
    status text NOT NULL,
    error_code text
  )`)
  await client`INSERT INTO chat_threads (id, account_id) VALUES ('thread', 'acct')`
  const repository = new DrizzleAgentKernelRepository(drizzle({ client }) as MinaDbClient)
  const session = await repository.createSession({ id: 'session', accountId: 'acct', userId: 'user', threadId: 'thread', agentKey: 'demo', agentVersion: 1, autonomy: 'auto' })
  return { client, repository, url, session, cleanup: async () => {
    await client.end({ timeout: 1 }); await admin.unsafe(`DROP SCHEMA "${scope}" CASCADE`); await admin.end({ timeout: 1 })
  } }
}

const installDurableRunner = (h: Awaited<ReturnType<typeof setup>>) => {
  const runtime = createJobTestRuntime(h.repository, h.client)
  runtime.deps.runner.inspectRun = async (_session, input) => {
    const rows = input.clientMessageId
      ? await h.client`SELECT run_id, message_id, status, error_code FROM test_wake_runs WHERE client_message_id = ${input.clientMessageId}`
      : await h.client`SELECT run_id, message_id, status, error_code FROM test_wake_runs WHERE run_id = ${input.runId!}`
    const row = rows[0]
    if (!row) return undefined
    return { runId: String(row.run_id), messageId: String(row.message_id), status: String(row.status) as 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled', ...(row.error_code ? { errorCode: String(row.error_code) } : {}) }
  }
  runtime.deps.runner.noticeTurn = async (_session, input) => {
    const runId = `wake-run:${input.clientMessageId}`
    await h.client`INSERT INTO test_wake_runs (client_message_id, run_id, message_id, status) VALUES (${input.clientMessageId}, ${runId}, ${`assistant:${runId}`}, 'queued') ON CONFLICT (client_message_id) DO NOTHING`
    return { runId, messageId: `assistant:${runId}`, status: 'queued' as const }
  }
  return createAgentKernel(runtime.deps)
}

test('SIGKILL after a wake claim and run commit is recovered once by concurrent schedulers', async () => {
  const h = await setup()
  let child: ReturnType<typeof spawn> | undefined
  let exited: Promise<unknown> | undefined
  let watchdog: ReturnType<typeof setTimeout> | undefined
  try {
    child = spawn(process.execPath, ['--no-env-file', 'apps/api/src/test/fixtures/agent-wake-crash-worker.ts'], {
      cwd: resolve(import.meta.dir, '../../../../..'), stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, MINA_TEST_AGENT_WAKE_DATABASE: h.url.toString() },
    })
    let output = ''
    const reached = Promise.withResolvers<void>()
    const collect = (data: Buffer) => { output = (output + data.toString()).slice(-10_000); if (output.includes('WAKE_RUN_COMMITTED')) reached.resolve() }
    child.stdout!.on('data', collect); child.stderr!.on('data', collect)
    exited = new Promise((done, reject) => { child!.once('close', (code, signal) => done({ code, signal })); child!.once('error', reject) })
    watchdog = setTimeout(() => reached.reject(new Error(`Worker did not reach wake boundary: ${output}`)), 12_000)
    await reached.promise
    child.kill('SIGKILL')
    expect(await exited).toEqual({ code: null, signal: 'SIGKILL' })
    const pending = await h.repository.findSession('acct', 'session')
    expect(pending?.activeRun?.runId).toBe('pending:crash')
    expect([...(await h.client`SELECT count(*)::int AS count FROM test_wake_runs`)]).toEqual([{ count: 1 }])

    // Make the recovery candidate immediately eligible; the real scheduler uses check_at for a
    // bounded lease so replicas do not scan the same permanently-running rows on every tick.
    await h.repository.updateSession('session', { checkAt: '2025-01-01T00:00:00.000Z' })
    const first = installDurableRunner(h)
    const second = installDurableRunner(h)
    await Promise.all([first.maintenance.advance(), second.maintenance.advance()])
    expect((await h.repository.findSession('acct', 'session'))?.activeRun).toMatchObject({ runId: 'wake-run:session:wake:crash' })
    expect([...(await h.client`SELECT count(*)::int AS count FROM test_wake_runs`)]).toEqual([{ count: 1 }])

    await h.client`UPDATE test_wake_runs SET status = 'succeeded' WHERE client_message_id = 'session:wake:crash'`
    await h.repository.updateSession('session', { checkAt: '2025-01-01T00:00:00.000Z' })
    await first.maintenance.advance()
    expect((await h.repository.findSession('acct', 'session'))?.activeRun).toBeUndefined()
  } finally {
    clearTimeout(watchdog)
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
    await h.cleanup()
  }
}, 20_000)
