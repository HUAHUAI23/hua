import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import type { MinaDbClient } from '../../db/client'
import { DrizzleChatRepository } from './chat.drizzle-repository'
import { appendQualityReview } from '../agent/core/runtime/quality-review'
import { DrizzleAgentLlmCallsRepository } from '../agent/repositories/drizzle-llm-calls.repository'
import { LlmTraceService } from '../agent/services/llm-trace.service'
import { ChatService } from './chat.service'
import { InMemoryChatEventBus } from './chat-event-bus'
import { MediaObjectService } from '../media/media-object.service'
import { FakeMediaObjectRepository, FakeObjectStorage } from '../../test/doubles'
import { SupersededAssistantRunError } from './superseded-assistant-run'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `chat_run_steps_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('assistant run step writes in PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, repository: DrizzleChatRepository
  const step = (patch: Partial<Parameters<DrizzleChatRepository['recordRunStep']>[0]> = {}) => ({
    attempt: 1, eventSequence: 1, kind: 'llm' as const, messageId: 'assistant', runId: 'run', sequence: 1,
    startedAt: '2026-10-03T10:00:00.000Z', state: 'running' as const, stepId: 'node_form_revise', threadId: 'thread',
    timestamp: '2026-10-03T10:00:01.000Z', ...patch,
  })
  const stepRow = async () => (await client`select state, preview, data, last_event_sequence, finished_at is not null as finished
    from chat_run_steps where run_id = 'run'`)[0]
  const runUpdatedAt = async () => (await client`select to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as at
    from chat_assistant_runs where id = 'run'`)[0]!.at as string

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 2, onnotice: () => {} })
    await createSchemaTables(client, ['chat_threads', 'chat_messages', 'chat_message_parts', 'chat_message_attachments', 'chat_run_steps', 'chat_assistant_runs', 'agent_llm_calls', 'agent_llm_call_payloads', 'agent_llm_call_results'])
    repository = new DrizzleChatRepository(drizzle({ client }) as MinaDbClient)
    await client`insert into chat_threads (id, account_id) values ('thread', 'account')`
    await client`insert into chat_messages (id, account_id, thread_id, role, status, order_index) values
      ('user', 'account', 'thread', 'user', 'sent', 1), ('assistant', 'account', 'thread', 'assistant', 'streaming', 2)`
    await client`insert into chat_assistant_runs (id, account_id, thread_id, user_id, user_message_id, assistant_message_id, status, attempt_count, updated_at)
      values ('run', 'account', 'thread', 'user', 'user', 'assistant', 'running', 1, '2026-10-03T09:00:00Z')`
  })
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end({ timeout: 1 }) }
  })

  test('inserts a step and advances run liveness in one statement', async () => {
    await repository.recordRunStep(step({ preview: 'Drafting', data: { chainKey: 'production.node_form_revise' } }))
    expect(await stepRow()).toMatchObject({ state: 'running', preview: 'Drafting', data: { chainKey: 'production.node_form_revise' }, last_event_sequence: 1, finished: false })
    expect(await runUpdatedAt()).toBe('2026-10-03T10:00:01.000Z')
  })

  test('a newer event updates the step, keeps omitted preview/data, and a late older event changes nothing', async () => {
    await repository.recordRunStep(step({ eventSequence: 3, state: 'complete', timestamp: '2026-10-03T10:00:03.000Z' }))
    expect(await stepRow()).toMatchObject({ state: 'complete', preview: 'Drafting', data: { chainKey: 'production.node_form_revise' }, last_event_sequence: 3 })
    expect((await stepRow())?.finished).toBe(true)
    await repository.recordRunStep(step({ eventSequence: 2, preview: 'Stale', timestamp: '2026-10-03T10:00:02.000Z' }))
    expect(await stepRow()).toMatchObject({ state: 'complete', preview: 'Drafting', last_event_sequence: 3 })
    // Liveness never moves backwards for a delayed write.
    expect(await runUpdatedAt()).toBe('2026-10-03T10:00:03.000Z')
  })

  test('committing the reply settles a step that never reported its outcome', async () => {
    await client`insert into chat_threads (id, account_id) values ('thread_2', 'account')`
    await client`insert into chat_messages (id, account_id, thread_id, role, status, order_index) values
      ('user_2', 'account', 'thread_2', 'user', 'sent', 1), ('assistant_2', 'account', 'thread_2', 'assistant', 'streaming', 2)`
    await client`insert into chat_assistant_runs (id, account_id, thread_id, user_id, user_message_id, assistant_message_id, status, attempt_count)
      values ('run_2', 'account', 'thread_2', 'user', 'user_2', 'assistant_2', 'running', 1)`
    const write = (stepId: string, state: 'running' | 'complete') => repository.recordRunStep(step({
      messageId: 'assistant_2', runId: 'run_2', stepId, state, threadId: 'thread_2' }))
    await write('plan.persist', 'complete')
    // An advisory review cut off by its own deadline never sends a terminal event.
    await write('quality.review', 'running')
    await repository.completeAssistantMessage({ assistantRunId: 'run_2', attempt: 1, id: 'assistant_2',
      parts: [{ type: 'text', text: 'Done.' }], status: 'sent', threadId: 'thread_2', timestamp: '2026-10-03T10:00:05.000Z' })
    const rows = await client`select step_id, state, finished_at is not null as finished from chat_run_steps where run_id = 'run_2' order by step_id`
    expect(rows.map(row => ({ ...row }))).toEqual([
      { step_id: 'plan.persist', state: 'complete', finished: true },
      { step_id: 'quality.review', state: 'failed', finished: true },
    ])
  })

  test.each([
    ['assets', 'assets.extract'], ['storyboard', 'writing.storyboard'], ['video_prompts', 'production.storyboard_to_video'],
  ] as const)('%s review reserves a real call while the task is running and finishes before the reply commits', async (subject, chainKey) => {
    const gate = Promise.withResolvers<void>(), started = Promise.withResolvers<void>()
    const model = new MockLanguageModelV3({ doStream: async () => {
      started.resolve()
      await gate.promise
      return { stream: simulateReadableStream({ chunks: [
        { type: 'text-start' as const, id: 'review' },
        { type: 'text-delta' as const, id: 'review', delta: JSON.stringify({ summary: 'Fine.', findings: [] }) },
        { type: 'text-end' as const, id: 'review' },
        { type: 'finish' as const, finishReason: { raw: 'stop', unified: 'stop' } as const,
          usage: { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 1, text: 1, reasoning: undefined } } },
      ], initialDelayInMs: null, chunkDelayInMs: null }) }
    } })
    const llmTrace = new LlmTraceService(new DrizzleAgentLlmCallsRepository(drizzle({ client }) as MinaDbClient))
    const service = new ChatService(repository, new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), {
      fetch: async () => { throw new Error('unused') },
    }),
      new InMemoryChatEventBus(), { isEnabled: () => true, streamAssistantMessage: async input => appendQualityReview({
        qualityReview: { settings: () => ({ enabled: true, firstOutputTimeoutMs: 90_000, idleTimeoutMs: 30_000, totalTimeoutMs: 180_000 }) },
        timeoutMs: 120_000, llmTrace, modelFactory: { createModel: () => model, isConfigured: () => true, providerName: () => 'test' },
      }, input, { status: 'sent', parts: [{ type: 'text', text: 'Done.' }] }, {
        subject, scope: 'full', targets: [{ id: 'target', label: 'Candidate', text: 'A enters.' }],
        references: [{ id: 'script', label: 'Script', text: 'A enters.' }],
      }) })
    try {
      const thread = await service.createThread('account', {})
      const userMessage = await service.createMessage('account', 'user', thread.id, { chainKey, parts: [{ type: 'text', text: 'Generate.' }] })
      // A wrong commit order rejects the reservation before the mock provider starts.
      await Promise.race([started.promise, Bun.sleep(2_000).then(() => { throw new Error('Review never reached the provider') })])
      const run = await repository.findAssistantRun({ accountId: 'account', userMessageId: userMessage.id })
      expect(run?.status).toBe('running')
      expect((await repository.findMessageById({ messageId: run!.assistantMessageId, threadId: thread.id }))?.status).toBe('streaming')
      const [pending] = await client`select finish_reason, diagnostics from agent_llm_calls where run_id = ${run!.id}`
      expect(pending?.finish_reason).toBe('pending')
      expect(pending?.diagnostics.estimatedInputTokens).toBeGreaterThan(0)
      expect(pending?.diagnostics.runCallLimit).toBeUndefined()
      gate.resolve()
      let completed = await repository.findAssistantRun({ accountId: 'account', runId: run!.id })
      for (let attempt = 0; attempt < 200 && completed?.status === 'running'; attempt++) {
        await Bun.sleep(10)
        completed = await repository.findAssistantRun({ accountId: 'account', runId: run!.id })
      }
      expect(completed?.status).toBe('succeeded')
      const message = await repository.findMessageById({ messageId: run!.assistantMessageId, threadId: thread.id })
      expect(message?.parts).toMatchObject([{ type: 'text', text: 'Done.' }, { type: 'quality_review', subject, status: 'completed' }])
      expect(message?.runTimeline?.steps.find(step => step.stepId === 'quality.review')?.state).toBe('complete')
      const [call] = await client`select finish_reason, error_code, diagnostics from agent_llm_calls where run_id = ${run!.id}`
      expect(call?.finish_reason).toBe('stop')
      expect(call?.error_code).toBeNull()
      expect(call?.diagnostics.providerRequestStarted).toBe(true)
      expect(model.doStreamCalls).toHaveLength(1)
    } finally {
      gate.resolve()
      service.stop()
      await service.drain()
    }
  })

  test('a superseded attempt cannot write a step', async () => {
    await expect(repository.recordRunStep(step({ attempt: 2, eventSequence: 9, stepId: 'other' }))).rejects.toBeInstanceOf(SupersededAssistantRunError)
    await client`update chat_assistant_runs set status = 'failed' where id = 'run'`
    await expect(repository.recordRunStep(step({ eventSequence: 10, stepId: 'other' }))).rejects.toBeInstanceOf(SupersededAssistantRunError)
    expect((await client`select count(*)::int as n from chat_run_steps where step_id = 'other'`)[0]!.n).toBe(0)
  })

  test('pruning removes old steps of finished runs in conversations of one purpose, and nothing else', async () => {
    const seed = async (id: string, purpose: string, status: string, createdAt: string) => {
      await client`insert into chat_threads (id, account_id, purpose) values (${`pt_${id}`}, 'account', ${purpose})`
      await client`insert into chat_messages (id, account_id, thread_id, role, status, order_index) values
        (${`pu_${id}`}, 'account', ${`pt_${id}`}, 'user', 'sent', 1), (${`pa_${id}`}, 'account', ${`pt_${id}`}, 'assistant', 'sent', 2)`
      await client`insert into chat_assistant_runs (id, account_id, thread_id, user_id, user_message_id, assistant_message_id, status, attempt_count)
        values (${`pr_${id}`}, 'account', ${`pt_${id}`}, 'user', ${`pu_${id}`}, ${`pa_${id}`}, ${status}, 1)`
      await client`insert into chat_run_steps (id, run_id, thread_id, message_id, step_id, kind, state, sequence, last_event_sequence, started_at, created_at)
        values (${`ps_${id}`}, ${`pr_${id}`}, ${`pt_${id}`}, ${`pa_${id}`}, 'tool', 'tool', 'complete', 1, 1, ${createdAt}::timestamptz, ${createdAt}::timestamptz)`
    }
    await seed('old', 'agent_session', 'succeeded', '2026-08-01T00:00:00Z')
    await seed('old_failed', 'agent_session', 'failed', '2026-08-01T00:00:00Z')
    await seed('running', 'agent_session', 'running', '2026-08-01T00:00:00Z')
    await seed('recent', 'agent_session', 'succeeded', '2026-10-20T00:00:00Z')
    await seed('other', 'free_chat', 'succeeded', '2026-08-01T00:00:00Z')
    const left = async () => (await client`select id from chat_run_steps where id like 'ps_%' order by id`).map(row => row.id)
    // Bounded per call: one row at a time until nothing old is left.
    expect(await repository.pruneRunSteps({ purpose: 'agent_session', before: '2026-10-01T00:00:00.000Z', limit: 1 })).toBe(1)
    expect(await repository.pruneRunSteps({ purpose: 'agent_session', before: '2026-10-01T00:00:00.000Z', limit: 10 })).toBe(1)
    expect(await repository.pruneRunSteps({ purpose: 'agent_session', before: '2026-10-01T00:00:00.000Z', limit: 10 })).toBe(0)
    expect(await left()).toEqual(['ps_other', 'ps_recent', 'ps_running'])
    // The messages and runs the steps belonged to are untouched.
    expect((await client`select count(*)::int as n from chat_assistant_runs where id in ('pr_old', 'pr_old_failed')`)[0]!.n).toBe(2)
    expect((await client`select count(*)::int as n from chat_messages where id in ('pa_old', 'pa_old_failed')`)[0]!.n).toBe(2)
  })
})
