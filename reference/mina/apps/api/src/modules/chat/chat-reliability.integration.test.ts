import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { eq } from 'drizzle-orm'
import { normalizePostgresUrl } from '../../db/database-url'
import type { MinaDbClient } from '../../db/client'
import { chatAssistantRuns, chatMessages, chatThreads } from '../../db/schema'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleChatRepository } from './chat.drizzle-repository'
import { DrizzleAgentLlmCallsRepository } from '../agent/repositories/drizzle-llm-calls.repository'
import type { InsertLlmCallInput } from '../agent/repositories/llm-calls.repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ?? (process.env.MINA_SCRIPT_CHECK_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `chat_reliability_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!databaseUrl)('chat result and metadata recovery in isolated PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  const timestamp = new Date()
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!)); scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 2, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['chat_threads', 'chat_messages', 'chat_assistant_runs', 'agent_llm_calls', 'agent_llm_call_payloads', 'agent_llm_call_results',
      'chat_message_parts', 'chat_message_attachments', 'chat_run_steps'])
    db = drizzle({ client }) as MinaDbClient
    await db.insert(chatThreads).values({ id: 'thread', accountId: 'account' })
    await db.insert(chatMessages).values([{ id: 'user-message', accountId: 'account', threadId: 'thread', role: 'user', orderIndex: 0 },
      { id: 'assistant-message', accountId: 'account', threadId: 'thread', role: 'assistant', orderIndex: 1 }])
    await db.insert(chatAssistantRuns).values({ id: 'run', accountId: 'account', userId: 'user', threadId: 'thread',
      userMessageId: 'user-message', assistantMessageId: 'assistant-message', status: 'running', attemptCount: 2 })
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() }
  })

  test('complete replies survive a new repository, while account mismatch and superseded attempts cannot save', async () => {
    const repository = new DrizzleChatRepository(db)
    const input = { accountId: 'account', runId: 'run', attempt: 2, timestamp: timestamp.toISOString(),
      response: { status: 'sent' as const, parts: [{ type: 'text' as const, text: '完整答复，保留原文😀' }] } }
    await repository.saveGeneratedAssistantResponse(input)
    expect((await new DrizzleChatRepository(db).findAssistantRun({ accountId: 'account', runId: 'run' }))?.generatedResponse).toEqual(input.response)
    await expect(repository.saveGeneratedAssistantResponse({ ...input, accountId: 'other-account' })).rejects.toThrow()
    await expect(repository.saveGeneratedAssistantResponse({ ...input, attempt: 1 })).rejects.toThrow()
    await db.update(chatAssistantRuns).set({ status: 'cancelled' }).where(eq(chatAssistantRuns.id, 'run'))
    await expect(repository.saveGeneratedAssistantResponse(input)).rejects.toThrow()
  })

  test('completed metadata is scoped to the account and thread and preserves diagnostic fields', async () => {
    const repository = new DrizzleAgentLlmCallsRepository(db)
    const hash = 'a'.repeat(64)
    await repository.insert({ id: 'call', accountId: 'account', runId: 'run', threadId: 'thread', messageId: 'assistant-message',
      stepId: 'source.metadata.1.repair', purpose: 'repair', attempt: 1, providerName: 'test', requestSystem: 'protocol', requestMessages: [],
      responseText: '{"reply":"已完成"}', finishReason: 'stop', durationMs: 100, startedAt: timestamp, finishedAt: timestamp,
      diagnostics: { requestHash: 'b'.repeat(64), resumeHash: hash, protocolMode: 'json', rawFinishReason: 'stop', queueWaitMs: 12, usageKnown: false } })
    const [hot] = await client`SELECT request_system,response_text FROM agent_llm_calls WHERE id = 'call'`
    const [payload] = await client`SELECT request_system,response_text FROM agent_llm_call_payloads WHERE call_id = 'call'`
    expect(hot).toEqual({ request_system: '', response_text: '' })
    expect(payload).toEqual({ request_system: 'protocol', response_text: '' })
    expect((await client`SELECT response_text FROM agent_llm_call_results WHERE call_id = 'call'`)[0]?.response_text).toBe('{"reply":"已完成"}')
    expect(await repository.findCompleted({ accountId: 'account', runId: 'new-run', threadId: 'thread', requestHash: hash })).toBe('{"reply":"已完成"}')
    expect(await repository.findCompleted({ accountId: 'other-account', runId: 'run', threadId: 'thread', requestHash: hash })).toBeUndefined()
    expect(await repository.findCompleted({ accountId: 'account', runId: 'new-run', threadId: 'other-thread', requestHash: hash })).toBeUndefined()
    const [trace] = await repository.listByMessage({ accountId: 'account', messageId: 'assistant-message', threadId: 'thread' })
    expect(trace?.diagnostics).toMatchObject({ resumeHash: hash, queueWaitMs: 12, usageKnown: false })
    expect(trace?.inputTokens).toBeUndefined()
  })

  async function budgetRun(id: string) {
    await db.insert(chatThreads).values({ id: `${id}-thread`, accountId: 'account' })
    await db.insert(chatMessages).values([
      { id: `${id}-user`, accountId: 'account', threadId: `${id}-thread`, role: 'user', orderIndex: 0 },
      { id: `${id}-message`, accountId: 'account', threadId: `${id}-thread`, role: 'assistant', orderIndex: 1 },
    ])
    await db.insert(chatAssistantRuns).values({ id, accountId: 'account', userId: 'user', threadId: `${id}-thread`,
      userMessageId: `${id}-user`, assistantMessageId: `${id}-message`, status: 'running', attemptCount: 1 })
    return (call: string): InsertLlmCallInput => ({ id: `${id}-${call}`, accountId: 'account', runId: id, threadId: `${id}-thread`, messageId: `${id}-message`,
      stepId: call, purpose: 'generate', attempt: 1, providerName: 'test', requestSystem: '', requestMessages: [], responseText: '',
      finishReason: 'pending', durationMs: 0, startedAt: timestamp, finishedAt: timestamp,
      diagnostics: { runCallLimit: 2, runTokenLimit: 10000, estimatedInputTokens: 400, maxOutputTokens: 400, providerRequestStarted: false } })
  }

  test('stale sweeps have a bounded batch and fence unknown attempts under concurrent recovery', async () => {
    const ids = ['stale-budget-a', 'stale-budget-b', 'stale-budget-c']
    for (const id of ids) {
      await budgetRun(id)
      await db.update(chatAssistantRuns).set({ startedAt: new Date(0), updatedAt: new Date(0), deadlineAt: new Date(1) }).where(eq(chatAssistantRuns.id, id))
    }
    const input = { staleBefore: new Date().toISOString(), timestamp: new Date().toISOString(), limit: 1 }
    const sweeps = await Promise.all(ids.map(() => new DrizzleChatRepository(db).requeueStaleAssistantRuns(input)))
    expect(sweeps.every(ids => ids.length <= 1)).toBe(true)
    expect(new Set(sweeps.flat()).size).toBe(3)
    const repository = new DrizzleChatRepository(db)
    for (const id of ids) {
      expect(await repository.findAssistantRun({ accountId: 'account', runId: id })).toMatchObject({ status: 'failed', errorCode: 'CHAT_RUN_INTERRUPTED', attemptCount: 1 })
      expect(await repository.claimNextAssistantRun({ threadId: `${id}-thread`, timestamp: input.timestamp })).toBeUndefined()
      await expect(repository.completeAssistantMessage({ assistantRunId: id, attempt: 1, id: `${id}-message`,
        threadId: `${id}-thread`, status: 'sent', parts: [{ type: 'text', text: 'late' }], timestamp: input.timestamp })).rejects.toThrow('superseded')
    }
  })

  test('saved responses resume after the generation deadline but local recovery stays attempt-bounded', async () => {
    const repository = new DrizzleChatRepository(db)
    for (const attempts of [1, 3]) {
      const id = `saved-expired-${attempts}`
      await budgetRun(id)
      await db.update(chatAssistantRuns).set({ attemptCount: attempts, maxAttempts: 3, startedAt: new Date(0), updatedAt: new Date(0), deadlineAt: new Date(1),
        generatedResponse: { status: 'sent', parts: [{ type: 'text', text: 'Stored reply' }] } }).where(eq(chatAssistantRuns.id, id))
      await repository.requeueStaleAssistantRuns({ staleBefore: new Date().toISOString(), timestamp: new Date().toISOString() })
      const run = await repository.findAssistantRun({ accountId: 'account', runId: id })
      expect(run).toMatchObject({ status: attempts === 1 ? 'queued' : 'failed', errorCode: 'AI_RESPONSE_PERSIST_FAILED',
        generatedResponse: { status: 'sent', parts: [{ type: 'text', text: 'Stored reply' }] } })
      if (attempts === 1) {
        expect(run?.deadlineAt).toBeUndefined()
        const claimed = await repository.claimNextAssistantRun({ threadId: `${id}-thread`, timeoutMs: 1000, timestamp: new Date().toISOString() })
        expect(Date.parse(claimed!.deadlineAt!)).toBeGreaterThan(Date.now())
        await db.update(chatAssistantRuns).set({ status: 'succeeded' }).where(eq(chatAssistantRuns.id, id))
      }
    }
  })

  test('legacy queued unknown outcomes cannot be claimed; explicit manual retry can start a new attempt', async () => {
    const repository = new DrizzleChatRepository(db)
    for (const recovery of ['claim', 'sweep']) {
      const id = `legacy-queued-${recovery}`
      await budgetRun(id)
      await db.update(chatAssistantRuns).set({ status: 'queued', errorCode: 'AI_PROVIDER_NETWORK',
        nextRetryAt: recovery === 'sweep' ? new Date(Date.now() + 60_000) : null }).where(eq(chatAssistantRuns.id, id))
      const now = new Date().toISOString()
      if (recovery === 'sweep') await repository.requeueStaleAssistantRuns({ staleBefore: now, timestamp: now })
      expect(await repository.claimNextAssistantRun({ threadId: `${id}-thread`, timestamp: now })).toBeUndefined()
      expect(await repository.findAssistantRun({ accountId: 'account', runId: id }))
        .toMatchObject({ status: 'failed', errorCode: 'CHAT_RUN_INTERRUPTED', attemptCount: 1 })
      const retried = await repository.retryAssistantMessage({ messageId: `${id}-message`, threadId: `${id}-thread`, timestamp: now })
      expect(retried?.run).toMatchObject({ status: 'queued', attemptCount: 1 })
      expect(await repository.claimNextAssistantRun({ threadId: `${id}-thread`, timestamp: now }))
        .toMatchObject({ status: 'running', attemptCount: 2 })
    }
  })

  test('claim skips legacy unknown retries and preserves fresh work in the same thread', async () => {
    const repository = new DrizzleChatRepository(db)
    const id = 'legacy-with-fresh'
    await budgetRun(id)
    await db.update(chatAssistantRuns).set({ status: 'queued', errorCode: 'AI_PROVIDER_TIMEOUT', createdAt: new Date(0) })
      .where(eq(chatAssistantRuns.id, id))
    await db.insert(chatMessages).values([
      { id: `${id}-fresh-user`, accountId: 'account', threadId: `${id}-thread`, role: 'user', orderIndex: 2 },
      { id: `${id}-fresh-reply`, accountId: 'account', threadId: `${id}-thread`, role: 'assistant', orderIndex: 3 },
    ])
    await db.insert(chatAssistantRuns).values({ id: `${id}-fresh`, accountId: 'account', userId: 'user', threadId: `${id}-thread`,
      userMessageId: `${id}-fresh-user`, assistantMessageId: `${id}-fresh-reply`, status: 'queued', attemptCount: 0 })
    expect(await repository.claimNextAssistantRun({ threadId: `${id}-thread`, timestamp: new Date().toISOString() }))
      .toMatchObject({ id: `${id}-fresh`, status: 'running', attemptCount: 1 })
    expect(await repository.findAssistantRun({ accountId: 'account', runId: id }))
      .toMatchObject({ status: 'failed', errorCode: 'CHAT_RUN_INTERRUPTED', attemptCount: 1 })
  })

  test('parallel receipts ignore historical quotas while replay and run ownership remain fenced', async () => {
    const call = await budgetRun('budget-parallel')
    const reservations = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => new DrizzleAgentLlmCallsRepository(db).insert(call(String(index)))))
    // Legacy diagnostics remain readable, but do not impose a cumulative quota.
    expect(reservations.filter(result => result.status === 'fulfilled')).toHaveLength(8)
    const repository = new DrizzleAgentLlmCallsRepository(db)
    const rows = await repository.listByMessage({ accountId: 'account', messageId: 'budget-parallel-message', threadId: 'budget-parallel-thread' })
    await repository.insert(call(rows[0]!.stepId))
    expect(await repository.listByMessage({ accountId: 'account', messageId: 'budget-parallel-message', threadId: 'budget-parallel-thread' })).toHaveLength(8)
    await db.update(chatAssistantRuns).set({ attemptCount: 2 }).where(eq(chatAssistantRuns.id, 'budget-parallel'))
    await expect(repository.insert(call('old-owner'))).rejects.toMatchObject({ name: 'SupersededAssistantRunError' })
    await repository.insert({ ...call('new-owner'), attempt: 2 })
    expect(await repository.listByMessage({ accountId: 'account', messageId: 'budget-parallel-message', threadId: 'budget-parallel-thread' })).toHaveLength(9)
    await db.update(chatAssistantRuns).set({ status: 'cancelled' }).where(eq(chatAssistantRuns.id, 'budget-parallel'))
    await expect(repository.insert({ ...call('cancelled-owner'), attempt: 2 })).rejects.toMatchObject({ name: 'SupersededAssistantRunError' })
  }, 20000)

  test('known, cancelled and pending traces retain their outcomes without becoming a lifetime token quota', async () => {
    const make = await budgetRun('budget-tokens')
    const call = (id: string) => { const value = make(id); value.diagnostics = { ...value.diagnostics, runCallLimit: 10, runTokenLimit: 1200 }; return value }
    const repository = new DrizzleAgentLlmCallsRepository(db)
    await repository.insert(call('first'))
    await repository.insert(call('second'))
    await repository.insert({ ...call('first'), finishReason: 'stop', totalTokens: 100,
      diagnostics: { ...call('first').diagnostics, providerRequestStarted: true } })
    await repository.insert(call('second'))
    await repository.insert({ ...call('second'), finishReason: 'error', errorCode: 'CHAT_RUN_CANCELLED' })
    await repository.insert(call('third'))
    await new DrizzleAgentLlmCallsRepository(db).insert(call('fourth'))
    const rows = await repository.listByMessage({ accountId: 'account', messageId: 'budget-tokens-message', threadId: 'budget-tokens-thread' })
    expect(rows).toHaveLength(4)
    expect(rows.find(row => row.stepId === 'first')).toMatchObject({ finishReason: 'stop', totalTokens: 100 })
    expect(rows.find(row => row.stepId === 'second')).toMatchObject({ finishReason: 'error', errorCode: 'CHAT_RUN_CANCELLED' })
    expect(rows.find(row => row.stepId === 'third')).toMatchObject({ finishReason: 'pending' })
    await expect(repository.insert({ ...call('foreign'), accountId: 'other-account' })).rejects.toMatchObject({ name: 'SupersededAssistantRunError' })
  })
})
