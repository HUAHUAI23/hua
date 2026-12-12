import { expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import postgres from 'postgres'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { createInboxTestRuntime, inboxRuntimeTables } from '../../test/fixtures/agent-inbox-runtime'
import type { TurnEntry } from './public/ports'
import type { GenerateAssistantMessageInput } from '../chat/assistant-responder'

test('SIGKILL after inbox commit before cancellation recovers the exact queued user run across replicas', async () => {
  if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use test-offline.py.')
  const scope = `agent_inbox_crash_${crypto.randomUUID().replaceAll('-', '')}`
  const admin = postgres(process.env.MINA_POSTGRES_TEST_DATABASE_URL!, { max: 1, onnotice() {} })
  await admin.unsafe(`CREATE SCHEMA "${scope}"`)
  const url = new URL(process.env.MINA_POSTGRES_TEST_DATABASE_URL!); url.searchParams.set('search_path', scope)
  const client = postgres(url.toString(), { max: 10, onnotice() {} })
  let child: ReturnType<typeof spawn> | undefined
  let exited: Promise<unknown> | undefined
  let watchdog: ReturnType<typeof setTimeout> | undefined
  const seen: TurnEntry[][] = []
  const responder = { isEnabled: () => true, streamAssistantMessage: async (input: GenerateAssistantMessageInput) => {
    if (input.conversation?.kind !== 'tool_loop') throw new Error('Expected an agent loop.')
    seen.push(await input.conversation.session.entries())
    const result = await input.conversation.session.advance({ text: '', calls: [{ name: 'finish_work',
      args: { summary: '中文简短答复。', artifactRefs: [] } }] })
    return { status: 'sent' as const, parts: [{ type: 'text' as const, text: result.finalText ?? '' }] }
  } }
  const first = createInboxTestRuntime(client, responder), second = createInboxTestRuntime(client, responder)
  try {
    await createSchemaTables(client, inboxRuntimeTables)
    await client`INSERT INTO chat_threads (id, account_id, purpose) VALUES ('thread', 'acct', 'agent_session')`
    await first.repository.createSession({ id: 'session', accountId: 'acct', userId: 'user', threadId: 'thread',
      agentKey: 'inbox', agentVersion: 1, autonomy: 'auto', workMode: 'task', workGoal: 'Deliver the requested answer' })
    child = spawn(process.execPath, ['--no-env-file', 'apps/api/src/test/fixtures/agent-inbox-crash-worker.ts'], {
      cwd: resolve(import.meta.dir, '../../../../..'), stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, MINA_TEST_AGENT_INBOX_DATABASE: url.toString() },
    })
    let output = ''
    const reached = Promise.withResolvers<void>()
    const collect = (data: Buffer) => { output = (output + data.toString()).slice(-8_000); if (output.includes('INBOX_COMMITTED_BEFORE_CANCEL')) reached.resolve() }
    child.stdout!.on('data', collect); child.stderr!.on('data', collect)
    exited = new Promise((done, reject) => { child!.once('close', (code, signal) => done({ code, signal })); child!.once('error', reject) })
    watchdog = setTimeout(() => reached.reject(new Error(`Worker missed inbox boundary: ${output}`)), 12_000)
    await reached.promise
    child.kill('SIGKILL')
    expect(await exited).toEqual({ code: null, signal: 'SIGKILL' })
    const committed = (await first.repository.findSessionById('session'))!
    const originalRun = committed.activeRun!.runId, pending = committed.pendingUserTurn!
    expect(committed.activeRun?.interruptedBy).toBe(pending.messageId)
    expect((await first.chatRepository.findAssistantRun({ accountId: 'acct', runId: originalRun }))?.status).toBe('running')
    expect((await first.chatRepository.findAssistantRun({ accountId: 'acct', runId: pending.runId }))?.status).toBe('queued')
    await first.repository.updateSession('session', { checkAt: '2025-01-01T00:00:00.000Z' })
    await Promise.all([first.kernel.maintenance.advance(), second.kernel.maintenance.advance()])
    await Promise.all([first.chat.reconcileAssistantRuns(), second.chat.reconcileAssistantRuns()])
    await Promise.all([first.settle(), second.settle()])
    expect(seen).toHaveLength(1)
    expect(JSON.stringify(seen[0])).toContain('Write the original draft.')
    expect(JSON.stringify(seen[0])).toContain('concise Chinese answer')
    expect((await first.chatRepository.findAssistantRun({ accountId: 'acct', runId: originalRun }))?.status).toBe('cancelled')
    expect((await first.chatRepository.findAssistantRun({ accountId: 'acct', runId: pending.runId }))?.status).toBe('succeeded')
    expect(await first.repository.findSessionById('session')).toMatchObject({ workStatus: 'completed', paused: false })
    const completedSession = (await first.repository.findSessionById('session'))!
    expect((await first.repository.findObjective(completedSession.activeObjectiveId!))?.metrics).toMatchObject({ inboxTurnCount: 2 })
    expect((await first.repository.findSessionById('session'))?.pendingUserTurn).toBeUndefined()
    await Promise.all([first.kernel.maintenance.advance(), second.kernel.maintenance.advance()])
    await Promise.all([first.settle(), second.settle()])
    expect(seen).toHaveLength(1)
    expect([...(await client`SELECT count(*)::int AS count FROM chat_assistant_runs`)]).toEqual([{ count: 2 }])
  } finally {
    clearTimeout(watchdog)
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
    first.chat.stop(); second.chat.stop()
    await Promise.all([first.settle(), second.settle()])
    await client.end({ timeout: 1 })
    await admin.unsafe(`DROP SCHEMA "${scope}" CASCADE`); await admin.end({ timeout: 1 })
  }
}, 20_000)

test('objective recovery rolls back failed wake persistence, waits for model calls in flight, not for unknown usage, and converges across replicas', async () => {
  if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Use test-offline.py.')
  const scope = `agent_objective_recovery_${crypto.randomUUID().replaceAll('-', '')}`
  const admin = postgres(process.env.MINA_POSTGRES_TEST_DATABASE_URL!, { max: 1, onnotice() {} })
  await admin.unsafe(`CREATE SCHEMA "${scope}"`)
  const url = new URL(process.env.MINA_POSTGRES_TEST_DATABASE_URL!); url.searchParams.set('search_path', scope)
  const client = postgres(url.toString(), { max: 10, onnotice() {} })
  let calls = 0
  const responder = { isEnabled: () => true, streamAssistantMessage: async (input: GenerateAssistantMessageInput) => {
    calls += 1
    if (input.conversation?.kind !== 'tool_loop') throw new Error('Expected an agent loop.')
    const result = await input.conversation.session.advance({ text: '', calls: [{ name: 'finish_work',
      args: { summary: 'Recovered and delivered.', artifactRefs: [] } }] })
    return { status: 'sent' as const, parts: [{ type: 'text' as const, text: result.finalText ?? '' }] }
  } }
  const first = createInboxTestRuntime(client, responder), second = createInboxTestRuntime(client, responder)
  try {
    await createSchemaTables(client, inboxRuntimeTables)
    await client`INSERT INTO chat_threads (id, account_id, purpose) VALUES ('thread', 'acct', 'agent_session')`
    await first.repository.createSession({ id: 'session', accountId: 'acct', userId: 'user', threadId: 'thread',
      agentKey: 'inbox', agentVersion: 1, autonomy: 'auto', workMode: 'task', workGoal: 'Complete the delegated task' })
    await first.repository.updateSession('session', { workStatus: 'working', lastActivityAt: '2025-01-01T00:00:00.000Z' })
    const enqueue = first.repository.enqueueOutbox.bind(first.repository)
    first.repository.enqueueOutbox = async (...args) => { await enqueue(...args); throw new Error('Lost outbox write') }
    await expect(first.kernel.wake.recoverObjective('session')).rejects.toThrow('Lost outbox write')
    first.repository.enqueueOutbox = enqueue
    expect((await first.repository.findSessionById('session'))?.wakePending).toBe(false)
    expect(await first.repository.listItems('session', 0)).toHaveLength(0)
    expect([...(await client`SELECT count(*)::int AS count FROM agent_outbox`)]).toEqual([{ count: 0 }])
    expect((await first.repository.findOpenObjective('session'))?.metrics.objectiveRecoveryCount).toBe(0)
    await client`INSERT INTO agent_objective_model_calls
      (call_id, run_id, session_id, objective_revision, control_revision, provider, model, status, estimated_credits,
        input_unit_price, output_unit_price, estimated_input_tokens, estimated_output_tokens, lease_until)
      VALUES ('unreconciled-model', 'old-run', 'session', 1, 1, 'local', 'fixture', 'held', 1, 0.01, 0.01, 10, 10, now())`
    // A model call still in flight owns the next step.
    expect(await first.repository.hasUnsettledCalls('session')).toBe(true)
    expect(await first.repository.listSessionsNeedingObjectiveRecovery(new Date().toISOString(), 20)).toHaveLength(0)
    expect(await first.kernel.wake.recoverObjective('session')).toBe(false)
    // Once its usage is merely unknown it holds its reservation, not the task (docs/design/agent-plaza/13 §3).
    await client`UPDATE agent_objective_model_calls SET status = 'unknown' WHERE call_id = 'unreconciled-model'`
    expect(await first.repository.hasUnsettledCalls('session')).toBe(false)
    expect((await first.repository.listSessionsNeedingObjectiveRecovery(new Date().toISOString(), 20)).map(item => item.id)).toEqual(['session'])
    const recovered = await Promise.all([first.kernel.wake.recoverObjective('session'), second.kernel.wake.recoverObjective('session')])
    expect(recovered.filter(Boolean)).toHaveLength(1)
    expect((await first.repository.findOpenObjective('session'))?.metrics).toMatchObject({ objectiveRecoveryCount: 1 })
    expect((await first.repository.findOpenObjective('session'))!.metrics.objectiveRecoveryLatencyMs).toBeGreaterThan(30_000)
    expect([...(await client`SELECT count(*)::int AS count FROM agent_outbox WHERE kind = 'session.wake'`)]).toEqual([{ count: 1 }])
    await Promise.all([first.kernel.maintenance.advance(), second.kernel.maintenance.advance()])
    await Promise.all([first.settle(), second.settle()])
    expect(calls).toBe(1)
    expect((await first.repository.findSessionById('session'))?.workStatus).toBe('completed')
    await Promise.all([first.kernel.maintenance.advance(), second.kernel.maintenance.advance()])
    await Promise.all([first.settle(), second.settle()])
    expect(calls).toBe(1)
  } finally {
    first.chat.stop(); second.chat.stop()
    await Promise.all([first.settle(), second.settle()])
    await client.end({ timeout: 1 })
    await admin.unsafe(`DROP SCHEMA "${scope}" CASCADE`); await admin.end({ timeout: 1 })
  }
}, 20_000)
