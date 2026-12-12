import { expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { createJobTestRuntime } from '../../test/fixtures/agent-job-runtime'
import { DrizzleAgentKernelRepository } from './agent-kernel.drizzle-repository'

const tables = ['chat_threads', 'chat_assistant_runs', 'agent_sessions', 'agent_objectives', 'agent_objective_model_calls', 'agent_tool_calls', 'agent_outbox',
  'agent_session_items', 'agent_session_jobs', 'agent_job_targets', 'agent_session_gates']

const setup = async () => {
  if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use test-offline.py.')
  const scope = `agent_job_crash_${crypto.randomUUID().replaceAll('-', '')}`
  const admin = postgres(process.env.MINA_POSTGRES_TEST_DATABASE_URL!, { max: 1, onnotice() {} })
  await admin.unsafe(`CREATE SCHEMA "${scope}"`)
  const url = new URL(process.env.MINA_POSTGRES_TEST_DATABASE_URL!); url.searchParams.set('search_path', scope)
  const client = postgres(url.toString(), { max: 5, onnotice() {} })
  await createSchemaTables(client, tables)
  await client.unsafe('CREATE TABLE test_wakes (id text PRIMARY KEY)')
  await client`INSERT INTO chat_threads (id, account_id) VALUES ('thread', 'acct')`
  const repository = new DrizzleAgentKernelRepository(drizzle({ client }) as MinaDbClient)
  const session = await repository.createSession({ id: 'session', accountId: 'acct', userId: 'user', threadId: 'thread', agentKey: 'demo', agentVersion: 1,
    autonomy: 'auto', budgetCredits: 100, workMode: 'task', workGoal: 'Render the clip' })
  const objective = (await repository.findObjective(session.activeObjectiveId!))!
  await repository.recordToolIntent({ id: 'call', sessionId: session.id, objectiveId: objective.id, objectiveRevision: objective.revision,
    callId: 'call', name: 'render', args: {}, argsHash: 'hash', idempotencyKey: 'session:call', estimateCredits: 10, timestamp: new Date().toISOString() })
  await repository.reserveCredits({ sessionId: session.id, objectiveId: objective.id, amount: 10 })
  await repository.insertJob({ id: 'job', sessionId: session.id, accountId: 'acct', callId: 'call', pack: 'demo', tool: 'render', args: {}, title: 'Clip', totalTargets: 1, estimateCredits: 10 }, [{ kind: 'clip', refId: 'clip' }])
  await repository.settleTarget('clip', 'clip', 'succeeded')
  const job = (await repository.findJob('job'))!
  return { client, repository, url, job, session, objective, cleanup: async () => {
    await client.end({ timeout: 1 }); await admin.unsafe(`DROP SCHEMA "${scope}" CASCADE`); await admin.end({ timeout: 1 })
  } }
}

for (const boundary of ['uncommitted', 'committed'] as const) {
  test(`SIGKILL at ${boundary} job completion recovers one settlement, result notice and wake`, async () => {
    const h = await setup()
    let child: ReturnType<typeof spawn> | undefined, exited: Promise<unknown> | undefined, watchdog: ReturnType<typeof setTimeout> | undefined
    try {
      child = spawn(process.execPath, ['--no-env-file', 'apps/api/src/test/fixtures/agent-job-crash-worker.ts'], {
        cwd: resolve(import.meta.dir, '../../../../..'), stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, MINA_TEST_AGENT_JOB_DATABASE: h.url.toString(), MINA_TEST_AGENT_JOB_BOUNDARY: boundary },
      })
      let output = ''
      const reached = Promise.withResolvers<void>()
      const collect = (data: Buffer) => { output = (output + data.toString()).slice(-10_000); if (output.includes(boundary === 'uncommitted' ? 'JOB_UPDATED_UNCOMMITTED' : 'JOB_COMMITTED_BEFORE_DELIVERY')) reached.resolve() }
      child.stdout!.on('data', collect); child.stderr!.on('data', collect)
      exited = new Promise((done, reject) => { child!.once('close', (code, signal) => done({ code, signal })); child!.once('error', reject) })
      watchdog = setTimeout(() => reached.reject(new Error(`Worker did not reach boundary: ${output}`)), 12_000)
      await reached.promise
      child.kill('SIGKILL')
      expect(await exited).toEqual({ code: null, signal: 'SIGKILL' })
      expect((await h.repository.findJob('job'))?.status).toBe(boundary === 'uncommitted' ? 'running' : 'succeeded')
      expect(await h.repository.findSession('acct', 'session')).toMatchObject({ reservedCredits: boundary === 'uncommitted' ? 10 : 0, spentCredits: boundary === 'uncommitted' ? 0 : 7 })
      const { jobs } = createJobTestRuntime(h.repository, h.client)
      // Both replicas may discover a fully settled but unread job. Only one transaction wins.
      await Promise.all([jobs.finish(h.job), jobs.finish(h.job)])
      await jobs.advance(); await jobs.advance()
      expect((await h.repository.findJob('job'))?.status).toBe('succeeded')
      expect(await h.repository.findSession('acct', 'session')).toMatchObject({ reservedCredits: 0, spentCredits: 7 })
      expect(await h.repository.findObjective(h.objective.id)).toMatchObject({ reservedCredits: 0, spentCredits: 7 })
      expect((await h.repository.listItems('session', 0)).filter(item => item.refId === 'job:job')).toHaveLength(1)
      expect(await h.client`SELECT id FROM test_wakes`).toHaveLength(1)
      expect([...(await h.client`SELECT status FROM agent_outbox WHERE event_key = 'session:job:job'`)]).toEqual([{ status: 'sent' }])
    } finally {
      clearTimeout(watchdog)
      if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await exited; await h.cleanup()
    }
  }, 20_000)
}

test('a failed outbox write rolls back the job result, credits and notice together', async () => {
  const h = await setup()
  try {
    const enqueue = h.repository.enqueueOutbox.bind(h.repository)
    h.repository.enqueueOutbox = async () => { throw new Error('injected outbox failure') }
    const { jobs } = createJobTestRuntime(h.repository, h.client)
    await expect(jobs.finish(h.job)).rejects.toThrow('injected outbox failure')
    expect((await h.repository.findJob('job'))?.status).toBe('running')
    expect(await h.repository.findSession('acct', 'session')).toMatchObject({ reservedCredits: 10, spentCredits: 0 })
    expect((await h.repository.listItems('session', 0)).filter(item => item.refId === 'job:job')).toHaveLength(0)
    h.repository.enqueueOutbox = enqueue
    await jobs.finish(h.job)
    expect(await h.repository.findSession('acct', 'session')).toMatchObject({ reservedCredits: 0, spentCredits: 7 })
  } finally { await h.cleanup() }
})

test('late job completion keeps pause and charges the original objective after replacement', async () => {
  const h = await setup()
  try {
    await h.repository.updateObjective(h.objective.id, { status: 'cancelled' })
    const next = await h.repository.ensureObjective({ sessionId: 'session', accountId: 'acct', goal: 'New goal', budgetCredits: 100 })
    await h.repository.updateSession('session', { paused: true, workStatus: 'paused' })
    await h.repository.updateObjective(next.id, { status: 'paused', stopReason: 'user_paused' })
    const { jobs } = createJobTestRuntime(h.repository, h.client)
    await jobs.finish(h.job); await jobs.advance()
    expect(await h.repository.findObjective(h.objective.id)).toMatchObject({ status: 'cancelled', spentCredits: 7, reservedCredits: 0 })
    expect(await h.repository.findObjective(next.id)).toMatchObject({ status: 'paused', spentCredits: 0, reservedCredits: 0 })
    expect(await h.repository.findSession('acct', 'session')).toMatchObject({ paused: true, workStatus: 'paused', spentCredits: 7, wakePending: false })
    expect(await h.client`SELECT id FROM test_wakes`).toHaveLength(0)
  } finally { await h.cleanup() }
})

test('an expired outbox consumer cannot overwrite a newer claim or its completed delivery', async () => {
  const h = await setup()
  try {
    const timestamp = Date.now()
    await h.repository.enqueueOutbox({ id: 'lease-event', sessionId: 'session', eventKey: 'lease-event', kind: 'job.completed', payload: {} })
    const first = (await h.repository.claimOutboxEvent('lease-event', 'same-process', new Date(timestamp + 10).toISOString(), 10))!
    const next = (await h.repository.claimOutboxEvent('lease-event', 'same-process', new Date(timestamp + 21).toISOString(), 60_000))!
    expect(next.attempts).toBe(first.attempts + 1)
    expect(await h.repository.settleOutbox(first.id, { status: 'failed', timestamp: new Date(timestamp + 22).toISOString(),
      claim: { workerId: first.claimedBy!, attempt: first.attempts } })).toBeUndefined()
    expect(await h.repository.settleOutbox(next.id, { status: 'sent', timestamp: new Date(timestamp + 23).toISOString(),
      claim: { workerId: next.claimedBy!, attempt: next.attempts } })).toMatchObject({ status: 'sent' })
    expect(await h.repository.settleOutbox(first.id, { status: 'failed', timestamp: new Date(timestamp + 24).toISOString(),
      claim: { workerId: first.claimedBy!, attempt: first.attempts } })).toBeUndefined()
    expect(await h.repository.claimOutboxEvent('lease-event', 'other-process', new Date(timestamp + 70_000).toISOString(), 60_000)).toBeUndefined()
  } finally { await h.cleanup() }
})

test('a settled job goes on with new targets once; a second extension or one before settlement is refused', async () => {
  const h = await setup()
  try {
    expect(await h.repository.extendJob('job', [{ kind: 'clip', refId: 'render' }], new Date(Date.now() + 60_000).toISOString())).toBe(true)
    // Two replicas reading the same settled job: only the first extends it.
    expect(await h.repository.extendJob('job', [{ kind: 'clip', refId: 'again' }], undefined)).toBe(false)
    expect(await h.repository.findJob('job')).toMatchObject({ status: 'running', totalTargets: 2, settledTargets: 1 })
    expect((await h.repository.listTargets('job')).map(target => [target.refId, target.status])).toEqual([['clip', 'succeeded'], ['render', 'pending']])
    expect(await h.repository.settleTarget('clip', 'render', 'succeeded')).toMatchObject({ allSettled: true })
  } finally { await h.cleanup() }
})
