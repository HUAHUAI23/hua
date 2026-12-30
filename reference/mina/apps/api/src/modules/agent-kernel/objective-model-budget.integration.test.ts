import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'

import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleObjectiveModelBudget } from './objective-model-budget'
import { DrizzleAgentKernelRepository } from './agent-kernel.drizzle-repository'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `agent_model_budget_${crypto.randomUUID().replaceAll('-', '')}`
const tableNames = ['users', 'accounts', 'chat_threads', 'chat_messages', 'chat_assistant_runs', 'agent_llm_calls',
  'agent_sessions', 'agent_objectives', 'agent_objective_model_calls', 'agent_session_jobs', 'agent_session_gates', 'agent_tool_calls']

describe.skipIf(!url)('objective model budget reservations on PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, budget: DrizzleObjectiveModelBudget, repository: DrizzleAgentKernelRepository
  let db: MinaDbClient
  let next = 0

  const fixture = async (limits: { session?: number; objective?: number } = {}) => {
    const key = `f${++next}`
    const userId = `user_${key}`, accountId = `account_${key}`, threadId = `thread_${key}`
    const sessionId = `session_${key}`, objectiveId = `objective_${key}`
    const runId = `run_${key}`, userMessageId = `user_message_${key}`, assistantMessageId = `assistant_message_${key}`
    await client`INSERT INTO users (id) VALUES (${userId})`
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES (${accountId}, ${userId}, ${accountId}, ${accountId})`
    await client`INSERT INTO chat_threads (id, account_id, purpose) VALUES (${threadId}, ${accountId}, 'agent_session')`
    await client`INSERT INTO chat_messages (id, thread_id, account_id, role, order_index) VALUES
      (${userMessageId}, ${threadId}, ${accountId}, 'user', 0), (${assistantMessageId}, ${threadId}, ${accountId}, 'assistant', 1)`
    await client`INSERT INTO chat_assistant_runs (id, thread_id, account_id, user_id, user_message_id, assistant_message_id, status)
      VALUES (${runId}, ${threadId}, ${accountId}, ${userId}, ${userMessageId}, ${assistantMessageId}, 'succeeded')`
    await client`INSERT INTO agent_sessions (id, account_id, user_id, thread_id, agent_key, work_mode, work_goal, active_objective_id, budget_credits)
      VALUES (${sessionId}, ${accountId}, ${userId}, ${threadId}, 'test', 'task', 'finish the task', ${objectiveId}, ${limits.session === undefined ? null : String(limits.session)})`
    await client`INSERT INTO agent_objectives (id, session_id, account_id, goal, budget_credits) VALUES
      (${objectiveId}, ${sessionId}, ${accountId}, 'finish the task', ${limits.objective === undefined ? null : String(limits.objective)})`
    await client`UPDATE agent_sessions SET active_run = ${JSON.stringify({ runId, messageId: assistantMessageId, objectiveId,
      objectiveRevision: 1, controlRevision: 1 })}::jsonb WHERE id = ${sessionId}`
    return { accountId, threadId, sessionId, objectiveId, runId, assistantMessageId }
  }

  const reserve = (f: Awaited<ReturnType<typeof fixture>>, callId: string, values: Partial<Parameters<DrizzleObjectiveModelBudget['reserve']>[0]> = {}, unpriced = false) => budget.reserve(unpriced ? (({ inputUnitPrice: _input, outputUnitPrice: _output, estimatedCredits: _estimate, ...rest }) => rest)({
    callId, runId: f.runId, accountId: f.accountId, threadId: f.threadId, provider: 'test', model: 'priced-model',
    estimatedCredits: 0.6, inputUnitPrice: 0.1, outputUnitPrice: 0.1, estimatedInputTokens: 3, estimatedOutputTokens: 3,
    leaseUntil: new Date(Date.now() + 60_000), ...values,
  }) : {
    callId, runId: f.runId, accountId: f.accountId, threadId: f.threadId, provider: 'test', model: 'priced-model',
    estimatedCredits: 0.6, inputUnitPrice: 0.1, outputUnitPrice: 0.1, estimatedInputTokens: 3, estimatedOutputTokens: 3,
    leaseUntil: new Date(Date.now() + 60_000), ...values,
  })

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(url!), { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(normalizePostgresUrl(url!)); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 8, onnotice: () => {} })
    await createSchemaTables(client, tableNames)
    db = drizzle({ client }) as MinaDbClient
    budget = new DrizzleObjectiveModelBudget(db)
    repository = new DrizzleAgentKernelRepository(db)
  })

  test('editor model usage shares the production ceiling and settles only once', async () => {
    const editor = await fixture()
    await client`INSERT INTO chat_threads(id, account_id, purpose) SELECT 'parent_thread',account_id,'agent_session' FROM agent_sessions WHERE id=${editor.sessionId}`
    await client`INSERT INTO agent_sessions(id,account_id,user_id,thread_id,agent_key,budget_credits)
      SELECT 'parent',account_id,user_id,'parent_thread','aigc',1 FROM agent_sessions WHERE id=${editor.sessionId}`
    await client`UPDATE agent_sessions SET parent_session_id='parent',agent_key='editroom' WHERE id=${editor.sessionId}`
    const keys = ['editor-call-a','editor-call-b']
    const result = await Promise.all(keys.map(key => reserve(editor,key)))
    expect([...result].sort()).toEqual(['exceeded','reserved'])
    await budget.settle({callId:keys[result.indexOf('reserved')]!,status:'released'})
    expect(await reserve(editor,'editor-call-c')).toBe('reserved')
    for (let i=0;i<2;i++) await budget.settle({callId:'editor-call-c',status:'settled',inputTokens:2,outputTokens:3})
    const balances = await client`SELECT spent_credits::float as spent,reserved_credits::float as held FROM agent_sessions WHERE id IN ('parent',${editor.sessionId})`
    expect([...balances]).toEqual([{spent:0.5,held:0},{spent:0.5,held:0}])
    expect(await reserve(editor,'editor-call-d')).toBe('exceeded')
  })

  beforeEach(async () => {
    // Maintenance scans every objective. A prior trace intentionally left unsettled must not
    // contribute to this scenario's totals.
    await client`TRUNCATE agent_objective_model_calls`
  })

  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`)
      await admin.end({ timeout: 1 })
    }
  })

  test('concurrent model calls reserve atomically across session and objective budgets', async () => {
    const f = await fixture({ session: 1, objective: 1 })
    const results = await Promise.all([reserve(f, 'parallel-a'), reserve(f, 'parallel-b')])
    expect(results.sort()).toEqual(['exceeded', 'reserved'])
    const [session] = await client`SELECT spent_credits, reserved_credits FROM agent_sessions WHERE id = ${f.sessionId}`
    const [objective] = await client`SELECT spent_credits, reserved_credits FROM agent_objectives WHERE id = ${f.objectiveId}`
    expect(session).toMatchObject({ spent_credits: '0.000000', reserved_credits: '0.600000' })
    expect(objective).toMatchObject({ spent_credits: '0.000000', reserved_credits: '0.600000' })
  })

  test('settlement and release are idempotent, and usage settles against the pinned reservation price', async () => {
    const f = await fixture({ session: 2, objective: 2 })
    expect(await reserve(f, 'settle-once')).toBe('reserved')
    await budget.settle({ callId: 'settle-once', status: 'settled', inputTokens: 2, outputTokens: 3 })
    await budget.settle({ callId: 'settle-once', status: 'settled', inputTokens: 200, outputTokens: 300 })
    expect(await reserve(f, 'release-once')).toBe('reserved')
    await budget.settle({ callId: 'release-once', status: 'released' })
    await budget.settle({ callId: 'release-once', status: 'released' })
    const [session] = await client`SELECT spent_credits, reserved_credits FROM agent_sessions WHERE id = ${f.sessionId}`
    const [objective] = await client`SELECT spent_credits, reserved_credits FROM agent_objectives WHERE id = ${f.objectiveId}`
    const [settled] = await client`SELECT status, actual_credits FROM agent_objective_model_calls WHERE call_id = 'settle-once'`
    const [released] = await client`SELECT status, actual_credits FROM agent_objective_model_calls WHERE call_id = 'release-once'`
    expect(session).toMatchObject({ spent_credits: '0.500000', reserved_credits: '0.000000' })
    expect(objective).toMatchObject({ spent_credits: '0.500000', reserved_credits: '0.000000' })
    expect(settled).toMatchObject({ status: 'settled', actual_credits: '0.500000' })
    expect(released).toMatchObject({ status: 'released', actual_credits: null })
  })

  test('objective usage sums the cache reads its traces recorded, and ignores a call that never settled', async () => {
    const f = await fixture()
    const trace = async (callId: string, diagnostics: Record<string, unknown>) => client`INSERT INTO agent_llm_calls (id, run_id, thread_id, account_id, message_id, step_id, purpose, request_system,
      request_messages, response_text, finish_reason, input_tokens, output_tokens, total_tokens, duration_ms, started_at, finished_at, diagnostics)
      VALUES (${callId}, ${f.runId}, ${f.threadId}, ${f.accountId}, ${f.assistantMessageId}, ${`agent.step.${callId}`}, 'generate', '', '[]', '', 'stop', 40, 3, 43, 10, now(), now(), ${JSON.stringify(diagnostics)}::text::jsonb)`
    for (const [callId, diagnostics] of [['cached-a', { cacheReadTokens: 30 }], ['cached-b', { cacheReadTokens: 12, cacheWriteTokens: 4 }], ['uncached', {}], ['unsettled', { cacheReadTokens: 99 }]] as const) {
      expect(await reserve(f, callId)).toBe('reserved')
      await trace(callId, diagnostics)
      if (callId !== 'unsettled') await budget.settle({ callId, status: 'settled', inputTokens: 40, outputTokens: 3 })
    }
    expect(await budget.objectiveUsage(f.objectiveId)).toMatchObject({ calls: 4, inputTokens: 120, cacheReadTokens: 42, outputTokens: 9 })
  })

  test('unknown usage stays reserved until a late receipt settles it; a stale held call is marked unknown', async () => {
    const f = await fixture({ objective: 2 })
    expect(await reserve(f, 'unknown-result')).toBe('reserved')
    expect(await reserve(f, 'stale-result')).toBe('reserved')
    await budget.settle({ callId: 'unknown-result', status: 'unknown' })
    expect(await budget.unknownUsage(f.sessionId)).toEqual({ count: 1, reservedCredits: 0.6, unpricedCount: 0 })
    expect(Array.from(await client`SELECT call_id, status FROM agent_objective_model_calls WHERE session_id = ${f.sessionId} ORDER BY call_id`)).toEqual([
      { call_id: 'stale-result', status: 'held' }, { call_id: 'unknown-result', status: 'unknown' },
    ])
    expect(await budget.markStaleUnknown({ before: new Date(Date.now() + 120_000), limit: 10 })).toBeGreaterThanOrEqual(1)
    await budget.settle({ callId: 'unknown-result', status: 'settled', inputTokens: 1, outputTokens: 2 })
    const [session] = await client`SELECT spent_credits, reserved_credits FROM agent_sessions WHERE id = ${f.sessionId}`
    const [objective] = await client`SELECT spent_credits, reserved_credits FROM agent_objectives WHERE id = ${f.objectiveId}`
    const [call] = await client`SELECT status, actual_credits FROM agent_objective_model_calls WHERE call_id = 'unknown-result'`
    expect(session).toMatchObject({ spent_credits: '0.300000', reserved_credits: '0.600000' })
    expect(objective).toMatchObject({ spent_credits: '0.300000', reserved_credits: '0.600000' })
    expect(call).toMatchObject({ status: 'settled', actual_credits: '0.300000' })
  })

  test('maintenance reconciles only terminal traces with usage or proof that the provider did not accept the request', async () => {
    const f = await fixture({ objective: 2 })
    const callId = 'trace-recovery'
    expect(await reserve(f, callId, { runId: f.runId })).toBe('reserved')
    await client`INSERT INTO agent_llm_calls (id, run_id, thread_id, account_id, message_id, step_id, purpose, request_system,
      request_messages, response_text, finish_reason, input_tokens, output_tokens, total_tokens, duration_ms, started_at, finished_at)
      VALUES (${callId}, ${f.runId}, ${f.threadId}, ${f.accountId}, ${f.assistantMessageId}, 'agent.step.1', 'generate', '', '[]', '', 'stop', 2, 3, 5, 10, now(), now())`

    expect(await budget.reconcileSettledTraces({ limit: 10 })).toBe(1)
    expect(await budget.reconcileSettledTraces({ limit: 10 })).toBe(0)
    const [settled] = await client`SELECT status, actual_credits FROM agent_objective_model_calls WHERE call_id = ${callId}`
    const [balance] = await client`SELECT spent_credits, reserved_credits FROM agent_objectives WHERE id = ${f.objectiveId}`
    expect(settled).toMatchObject({ status: 'settled', actual_credits: '0.500000' })
    expect(balance).toMatchObject({ spent_credits: '0.500000', reserved_credits: '0.000000' })

    const pendingId = 'trace-still-pending'
    expect(await reserve(f, pendingId, { runId: f.runId })).toBe('reserved')
    await budget.settle({ callId: pendingId, status: 'unknown' })
    await client`INSERT INTO agent_llm_calls (id, run_id, thread_id, account_id, message_id, step_id, purpose, request_system,
      request_messages, response_text, finish_reason, duration_ms, started_at, finished_at)
      VALUES (${pendingId}, ${f.runId}, ${f.threadId}, ${f.accountId}, ${f.assistantMessageId}, 'agent.step.2', 'generate', '', '[]', '', 'pending', 0, now(), now())`
    expect(await budget.reconcileSettledTraces({ limit: 10 })).toBe(0)
    expect(await budget.unknownUsage(f.sessionId)).toEqual({ count: 1, reservedCredits: 0.6, unpricedCount: 0 })
  })

  test('maintenance releases an objective reservation when the trace proves no provider request was sent', async () => {
    const f = await fixture({ objective: 2 })
    const callId = 'trace-not-sent'
    expect(await reserve(f, callId, { runId: f.runId })).toBe('reserved')
    await client`INSERT INTO agent_llm_calls (id, run_id, thread_id, account_id, message_id, step_id, purpose, request_system,
      request_messages, response_text, diagnostics, error_code, duration_ms, started_at, finished_at)
      VALUES (${callId}, ${f.runId}, ${f.threadId}, ${f.accountId}, ${f.assistantMessageId}, 'agent.step.3', 'generate', '', '[]', '',
        '{"providerRequestStarted":false}', 'AI_PROVIDER_NETWORK', 1, now(), now())`

    expect(await budget.reconcileSettledTraces({ limit: 10 })).toBe(1)
    const [released] = await client`SELECT status, actual_credits FROM agent_objective_model_calls WHERE call_id = ${callId}`
    const [balance] = await client`SELECT spent_credits, reserved_credits FROM agent_objectives WHERE id = ${f.objectiveId}`
    expect(released).toMatchObject({ status: 'released', actual_credits: null })
    expect(balance).toMatchObject({ spent_credits: '0.000000', reserved_credits: '0.000000' })
  })

  test('finite budgets fail closed without pricing; calls without a task budget do not change conversation behavior', async () => {
    const finite = await fixture({ objective: 2 })
    expect(await reserve(finite, 'unpriced', {}, true)).toBe('unpriced')
    expect(await reserve(finite, 'over-budget', { estimatedCredits: 3 })).toBe('exceeded')
    const unlimited = await fixture()
    expect(await reserve(unlimited, 'unbudgeted', {}, true)).toBe('reserved')
    const [count] = await client`SELECT count(*)::int AS count FROM agent_objective_model_calls WHERE session_id IN (${finite.sessionId}, ${unlimited.sessionId})`
    expect(count?.count).toBe(1)
    await budget.settle({ callId: 'unbudgeted', status: 'settled', inputTokens: 7, outputTokens: 9 })
    const [unpriced] = await client`SELECT status, priced, actual_input_tokens, actual_output_tokens, actual_credits FROM agent_objective_model_calls WHERE call_id = 'unbudgeted'`
    expect(unpriced).toMatchObject({ status: 'settled', priced: false, actual_input_tokens: 7, actual_output_tokens: 9, actual_credits: null })
    await expect(reserve(unlimited, 'unknown-unpriced', {}, true)).resolves.toBe('reserved')
    await budget.settle({ callId: 'unknown-unpriced', status: 'unknown' })
    // An unpriced call reserved nothing: its unknown outcome has nothing to reconcile and is released.
    expect(await budget.unknownUsage(unlimited.sessionId)).toEqual({ count: 0, reservedCredits: 0, unpricedCount: 0 })
    const [released] = await client`SELECT status FROM agent_objective_model_calls WHERE call_id = 'unknown-unpriced'`
    expect(released?.status).toBe('released')
    // The same when its worker vanished: a stale unpriced call is released, a priced one marked unknown.
    await expect(reserve(unlimited, 'stale-unpriced', { leaseUntil: new Date(Date.now() - 1_000) }, true)).resolves.toBe('reserved')
    await budget.markStaleUnknown({ before: new Date(), limit: 50 })
    const [stale] = await client`SELECT status FROM agent_objective_model_calls WHERE call_id = 'stale-unpriced'`
    expect(stale?.status).toBe('released')
  })

  test('BYOK remains usage-only with exhausted platform budgets and even a matching platform price', async () => {
    const f = await fixture({ session: 0.6, objective: 0.6 })
    expect(await reserve(f, 'platform-spend')).toBe('reserved')
    await budget.settle({ callId: 'platform-spend', status: 'settled', inputTokens: 3, outputTokens: 3 })
    expect(await reserve(f, 'platform-exhausted')).toBe('exceeded')
    expect(await reserve(f, 'byok-priced', { platformBilled: false })).toBe('reserved')
    expect(await reserve(f, 'byok-priced', { platformBilled: false })).toBe('reserved')
    await budget.settle({ callId: 'byok-priced', status: 'settled', inputTokens: 100, outputTokens: 50 })
    const [call] = await client`SELECT priced, estimated_credits, actual_credits, status FROM agent_objective_model_calls WHERE call_id = 'byok-priced'`
    expect(call).toMatchObject({ priced: false, estimated_credits: '0.000000', actual_credits: null, status: 'settled' })
    const [session] = await client`SELECT spent_credits, reserved_credits FROM agent_sessions WHERE id = ${f.sessionId}`
    const [objective] = await client`SELECT spent_credits, reserved_credits FROM agent_objectives WHERE id = ${f.objectiveId}`
    expect(session).toMatchObject({ spent_credits: '0.600000', reserved_credits: '0.000000' })
    expect(objective).toMatchObject({ spent_credits: '0.600000', reserved_credits: '0.000000' })
    expect(await budget.objectiveUsage(f.objectiveId)).toMatchObject({ calls: 2, inputTokens: 103, outputTokens: 53 })
    expect(await reserve(f, 'platform-still-exhausted')).toBe('exceeded')
  })

  test('BYOK needs no platform quote but still honors pause, ownership and call identity', async () => {
    const f = await fixture({ session: 0, objective: 0 })
    expect(await reserve(f, 'byok-no-price', { platformBilled: false }, true)).toBe('reserved')
    expect(await reserve(f, 'byok-no-price', { platformBilled: false, runId: 'different-run' }, true)).toBe('not_reusable')
    expect(await reserve(f, 'byok-other-account', { platformBilled: false, accountId: 'other-account' }, true)).toBe('not_applicable')
    await client`UPDATE agent_sessions SET paused = true WHERE id = ${f.sessionId}`
    expect(await reserve(f, 'byok-paused', { platformBilled: false }, true)).toBe('not_active')
    await client`UPDATE agent_sessions SET paused = false WHERE id = ${f.sessionId}`
    await budget.settle({ callId: 'byok-no-price', status: 'unknown' })
    expect(await budget.unknownUsage(f.sessionId)).toEqual({ count: 0, reservedCredits: 0, unpricedCount: 0 })
  })

  test('a model call whose usage is unknown holds its reservation, not the task: the due retry still finds the session', async () => {
    const f = await fixture()
    expect(await reserve(f, 'lost-usage')).toBe('reserved')
    await budget.settle({ callId: 'lost-usage', status: 'unknown' })
    expect((await budget.unknownUsage(f.sessionId)).count).toBe(1)
    const past = new Date(Date.now() - 120_000)
    await client`UPDATE agent_sessions SET active_run = null, work_status = 'working', last_activity_at = ${past.toISOString()}::timestamptz, check_at = ${past.toISOString()}::timestamptz WHERE id = ${f.sessionId}`
    const due = await repository.listSessionsNeedingObjectiveRecovery(new Date().toISOString(), 100)
    expect(due.map(session => session.id)).toContain(f.sessionId)
    expect(await repository.hasUnsettledCalls(f.sessionId)).toBe(false)
    // A call still in flight does hold it.
    await client`UPDATE agent_sessions SET active_run = ${JSON.stringify({ runId: f.runId, messageId: f.assistantMessageId,
      objectiveId: f.objectiveId, objectiveRevision: 1, controlRevision: 1 })}::jsonb WHERE id = ${f.sessionId}`
    expect(await reserve(f, 'in-flight')).toBe('reserved')
    await client`UPDATE agent_sessions SET active_run = null WHERE id = ${f.sessionId}`
    expect((await repository.listSessionsNeedingObjectiveRecovery(new Date().toISOString(), 100)).map(session => session.id)).not.toContain(f.sessionId)
  })

  test('long objectives continue after 200 calls and 24 hours without losing accounting', async () => {
    const f = await fixture()
    for (let index = 0; index < 201; index += 1) {
      const callId = `long-${index}`
      expect(await reserve(f, callId)).toBe('reserved')
      await budget.settle({ callId, status: 'released' })
    }
    await client`UPDATE agent_objective_model_calls SET created_at = now() - interval '25 hours' WHERE objective_id = ${f.objectiveId}`
    const recreated = new DrizzleObjectiveModelBudget(db)
    expect(await recreated.reserve({ callId: 'long-next', runId: f.runId, accountId: f.accountId, threadId: f.threadId,
      provider: 'test', model: 'priced-model', estimatedCredits: 0.6, inputUnitPrice: 0.1, outputUnitPrice: 0.1,
      estimatedInputTokens: 3, estimatedOutputTokens: 3, leaseUntil: new Date(Date.now() + 60_000),
    })).toBe('reserved')
    expect((await recreated.objectiveUsage(f.objectiveId)).calls).toBe(202)
  })

  test('paused objectives reject a late queued model segment, and a call id cannot be reused for another run', async () => {
    const f = await fixture({ objective: 2 })
    expect(await reserve(f, 'same-call')).toBe('reserved')
    await client`UPDATE agent_sessions SET paused = true WHERE id = ${f.sessionId}`
    expect(await reserve(f, 'new-call')).toBe('not_active')
    await client`UPDATE agent_sessions SET paused = false WHERE id = ${f.sessionId}`
    expect(await reserve(f, 'same-call', { runId: 'different-run' })).toBe('not_reusable')
  })

  test('objective metrics increment atomically and a transaction rollback leaves the prior counters intact', async () => {
    const f = await fixture()
    expect((await repository.findObjective(f.objectiveId))?.metrics).toMatchObject({ progressCount: 0, modelCallCount: 0, approvalAcceptedCount: 0 })
    await Promise.all(Array.from({ length: 8 }, () => repository.incrementObjectiveMetrics(f.objectiveId, { progressCount: 1, modelCallCount: 2 })))
    const [afterConcurrent] = await client`SELECT metrics FROM agent_objectives WHERE id = ${f.objectiveId}`
    expect(afterConcurrent?.metrics).toMatchObject({ progressCount: 8, modelCallCount: 16 })

    await expect(db.transaction(async tx => {
      await repository.incrementObjectiveMetrics(f.objectiveId, { progressCount: 10 }, tx)
      throw new Error('rollback metrics')
    })).rejects.toThrow('rollback metrics')
    const [afterRollback] = await client`SELECT metrics FROM agent_objectives WHERE id = ${f.objectiveId}`
    expect(afterRollback?.metrics).toMatchObject({ progressCount: 8, modelCallCount: 16 })
  })
})
