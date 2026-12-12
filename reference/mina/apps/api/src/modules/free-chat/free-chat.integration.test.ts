import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import type { ChatThread } from '@mina/contracts/modules/chat'

import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleChatRepository } from '../chat/chat.drizzle-repository'
import type { ChatAssistantRun } from '../chat/chat.repository'
import { FreeChatContextAssembler } from './context/assemble'
import { FreeChatCaches } from './context/caches'
import { DrizzleFreeChatRepository } from './free-chat.drizzle-repository'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `free_chat_${crypto.randomUUID().replaceAll('-', '')}`
const tables = ['chat_threads', 'chat_messages', 'chat_message_parts', 'chat_message_versions', 'chat_message_attachments', 'chat_run_steps',
  'chat_assistant_runs', 'free_chat_packs', 'free_chat_presets', 'free_chat_preset_revisions', 'free_chat_conversations', 'free_chat_lanes',
  'free_chat_lane_references', 'free_chat_lane_compactions', 'free_chat_outputs', 'free_chat_output_revisions', 'free_chat_settings', 'free_chat_projects']
const now = () => new Date().toISOString()

describe.skipIf(!url)('free chat persistence in PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>
  let chat: DrizzleChatRepository, repository: DrizzleFreeChatRepository
  const thread: ChatThread = { id: 'thread', accountId: 'acct', purpose: 'free_chat', status: 'active', createdAt: now(), updatedAt: now() }

  /** One user question and its finished answer in a lane, through the chat runtime's own writes. */
  const turn = async (laneId: string, index: number, text: string, answer = `answer ${index}`) => {
    const created = await chat.createMessageWithAssistantRun({ accountId: 'acct', threadId: 'thread', userId: 'user', laneId, chainKey: 'conversation.free',
      assistantMessageId: `a${index}`, assistantRunId: `r${index}`, userMessageId: `u${index}`, maxAttempts: 3, parts: [{ type: 'text', text }], timestamp: now() })
    await client`update chat_assistant_runs set status = 'running', attempt_count = 1 where id = ${created.assistantRun.id}`
    await chat.completeAssistantMessage({ assistantRunId: created.assistantRun.id, id: created.assistantMessage.id, threadId: 'thread',
      parts: [{ type: 'text', text: answer }], status: 'sent', timestamp: now() })
    return created
  }

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(url!); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 4, onnotice: () => {} })
    await createSchemaTables(client, tables)
    const db = drizzle({ client }) as MinaDbClient
    chat = new DrizzleChatRepository(db)
    repository = new DrizzleFreeChatRepository(db)
    await client`insert into chat_threads (id, account_id, purpose) values ('thread', 'acct', 'free_chat')`
    await repository.ensureDefaultPack('acct', { id: 'pack', name: 'Mine', description: '' })
    await repository.createPreset({ id: 'writer', accountId: 'acct', packId: 'pack', name: 'Writer', summary: '', systemPrompt: 'You write.' })
    await repository.createPreset({ id: 'critic', accountId: 'acct', packId: 'pack', name: 'Critic', summary: '', systemPrompt: 'You criticize.' })
    await repository.createConversation({ threadId: 'thread', accountId: 'acct', userId: 'user', lane: {
      id: 'L1', name: 'Writer', presetId: 'writer', presetRevision: 1, carry: { mode: 'none' }, seed: [], seedTokenEstimate: 0, status: 'ready', references: [] } })
  })
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end({ timeout: 1 }) }
  })

  test('presets keep immutable revisions and only bump on content changes', async () => {
    await repository.updatePreset('acct', 'writer', { summary: 'quiet' })
    expect((await repository.findPreset('acct', 'writer'))?.revision).toBe(1)
    await repository.updatePreset('acct', 'writer', { systemPrompt: 'You write tightly.' })
    expect((await repository.findPreset('acct', 'writer'))?.revision).toBe(2)
    expect(await repository.findPresetRevision('writer', 1)).toMatchObject({ systemPrompt: 'You write.' })
    expect(await repository.countLanesOnOlderRevision('acct', 'writer', 2)).toBe(1)
  })

  test('messages carry lane, preview and token estimate; metas, outline and stats read them without parts', async () => {
    await turn('L1', 0, 'first question')
    await turn('L1', 1, '第二个问题')
    const metas = await repository.listMessageMetas({ threadId: 'thread', lanes: [{ laneId: 'L1' }], limit: 10 })
    expect(metas.map(meta => meta.orderIndex)).toEqual([3, 2, 1, 0])
    expect(metas.find(meta => meta.id === 'u1')).toMatchObject({ laneId: 'L1', preview: '第二个问题', firstPartType: 'text', tokenEstimate: 5 })
    expect((await repository.outline('thread', undefined, 10)).items.map(item => item.preview)).toEqual(['first question', '第二个问题'])
    expect(await repository.laneStats('thread')).toEqual([{ laneId: 'L1', messages: 4, firstOrder: 0, lastOrder: 3 }])
  })

  test('a second lane with a frozen seed and a reference block assembles the right context', async () => {
    await repository.createLane({ accountId: 'acct', threadId: 'thread', userId: 'user', activate: true, lane: {
      id: 'L2', name: 'Critic', presetId: 'critic', presetRevision: 1, carry: { mode: 'recent', sourceLaneId: 'L1', turns: 1 },
      seed: [{ laneId: 'L1', fromOrder: 2, toOrder: 3 }], seedTokenEstimate: 0, status: 'ready',
      references: [{ position: 0, kind: 'transcript', sourceLaneId: 'L1', sourceLabel: '#1 · Writer', content: '<reference_transcript>…</reference_transcript>',
        contentMode: 'both', turnCount: 1, omittedTurns: 0, sourceUserOrders: [0], tokenEstimate: 10 }] } })
    expect((await repository.findConversation('acct', 'thread'))).toMatchObject({ activeLaneId: 'L2', laneCount: 2 })
    await turn('L1', 2, 'writer only')
    const asked = await chat.createMessageWithAssistantRun({ accountId: 'acct', threadId: 'thread', userId: 'user', laneId: 'L2', chainKey: 'conversation.free',
      assistantMessageId: 'a3', assistantRunId: 'r3', userMessageId: 'u3', maxAttempts: 3, parts: [{ type: 'text', text: 'critique it' }], timestamp: now() })
    const assembler = new FreeChatContextAssembler({ repository, caches: new FreeChatCaches(repository), windows: { windowTokens: async () => undefined },
      accountSettings: async () => undefined, onCompaction: () => {} })
    const context = await assembler.assemble(asked.assistantRun as ChatAssistantRun, thread)
    expect(context.kind).toBe('reply')
    if (context.kind !== 'reply') return
    expect(context.system).toBe('You criticize.')
    expect(context.references).toEqual(['<reference_transcript>…</reference_transcript>'])
    // The seeded turn of lane 1, then the question; lane 1's later turn is not this lane's.
    expect(context.history.map(message => message.id)).toEqual(['u1', 'a1', 'u3'])
  })

  test('outputs are unique by name per conversation and keep revisions', async () => {
    const output = await repository.createOutput({ id: 'o1', accountId: 'acct', threadId: 'thread', userId: 'user', name: 'Bio', content: 'v1', sourceMessageId: 'a0' })
    await expect(repository.createOutput({ id: 'o2', accountId: 'acct', threadId: 'thread', userId: 'user', name: 'bio', content: 'x', sourceMessageId: 'a0' }))
      .rejects.toMatchObject({ code: 'FREE_CHAT_OUTPUT_NAME_TAKEN' })
    const updated = await repository.updateOutput('thread', output.id, { content: 'v2', keepRevisions: 50 })
    expect(updated).toMatchObject({ revision: 2, content: 'v2' })
    expect(await repository.findOutputRevision('o1', 1)).toBe('v1')
    expect((await repository.findConversation('acct', 'thread'))?.outputCount).toBe(1)
  })

  test('compaction checkpoints append, keep the newest and revert', async () => {
    await repository.insertCompaction({ laneId: 'L1', accountId: 'acct', upToOrder: 1, foldedTurns: 1, summary: 's1', tokenEstimate: 1, trigger: 'auto', keep: 2 })
    await repository.insertCompaction({ laneId: 'L1', accountId: 'acct', upToOrder: 3, foldedTurns: 2, summary: 's2', tokenEstimate: 1, trigger: 'auto', keep: 2 })
    await repository.insertCompaction({ laneId: 'L1', accountId: 'acct', upToOrder: 3, foldedTurns: 2, summary: 's3', tokenEstimate: 1, trigger: 'edit', keep: 2 })
    expect((await repository.listCompactions('L1')).map(item => item.seq)).toEqual([3, 2])
    await repository.revertLatestCompaction('L1')
    expect((await repository.latestCompactions(['L1']))[0]?.summary).toBe('s2')
  })

  test('regenerating keeps the earlier answer as a selectable version', async () => {
    // The question left queued by the context test would hold the conversation.
    await client`update chat_assistant_runs set status = 'cancelled' where id = 'r3'`
    const result = await chat.requeueAssistantVersion({ accountId: 'acct', threadId: 'thread', userId: 'user', assistantMessageId: 'a2', runId: 'r2b',
      maxAttempts: 3, keepVersions: 10, timestamp: now() })
    expect(result.message).toMatchObject({ status: 'streaming', versions: { count: 2, selected: 2 } })
    await client`update chat_assistant_runs set status = 'cancelled' where id = 'r2b'`
    const [switched] = await chat.selectMessageVersion({ accountId: 'acct', threadId: 'thread', messageId: 'a2', version: 1, timestamp: now() })
    expect(switched).toMatchObject({ parts: [{ type: 'text', text: 'answer 2' }], versions: { count: 2, selected: 1 } })
  })

  test('the account allowance holds back a conversation run while others run', async () => {
    await client`insert into chat_threads (id, account_id, purpose) values ('busy', 'acct', 'free_chat'), ('waiting', 'acct', 'free_chat')`
    await client`insert into chat_messages (id, account_id, thread_id, role, status, order_index) values
      ('bu', 'acct', 'busy', 'user', 'sent', 0), ('ba', 'acct', 'busy', 'assistant', 'streaming', 1),
      ('wu', 'acct', 'waiting', 'user', 'sent', 0), ('wa', 'acct', 'waiting', 'assistant', 'streaming', 1)`
    await client`insert into chat_assistant_runs (id, account_id, thread_id, user_id, user_message_id, assistant_message_id, status, chain_key) values
      ('busy-run', 'acct', 'busy', 'user', 'bu', 'ba', 'running', 'conversation.free'),
      ('wait-run', 'acct', 'waiting', 'user', 'wu', 'wa', 'queued', 'conversation.free')`
    const limit = { chainKeys: ['conversation.free' as const], max: 1 }
    expect(await chat.claimNextAssistantRun({ threadId: 'waiting', timestamp: now(), accountLimit: limit })).toBeUndefined()
    expect(await chat.listQueuedThreadIdsForAccount({ accountId: 'acct', chainKeys: ['conversation.free'], limit: 5 })).toEqual(['waiting'])
    await client`update chat_assistant_runs set status = 'succeeded' where id = 'busy-run'`
    expect((await chat.claimNextAssistantRun({ threadId: 'waiting', timestamp: now(), accountLimit: limit }))?.id).toBe('wait-run')
  })

  test('the list pages by recency, puts pinned ones aside and hides deleted ones', async () => {
    await client`insert into chat_threads (id, account_id, purpose, last_message_at) values ('t2', 'acct', 'free_chat', now() - interval '1 day'), ('t3', 'acct', 'free_chat', now() - interval '2 day')`
    await client`insert into free_chat_conversations (thread_id, account_id, active_lane_id) values ('t2', 'acct', 'x'), ('t3', 'acct', 'y')`
    await repository.updateConversation('acct', 't2', { pinnedAt: now() })
    await repository.updateConversation('acct', 't3', { deletedAt: now() })
    const list = await repository.listConversations({ accountId: 'acct', limit: 10 })
    expect(list.map(item => item.threadId)).toEqual(['thread'])
    expect((await repository.listPinnedConversations('acct')).map(item => item.threadId)).toEqual(['t2'])
    expect(await repository.listDeletedConversations(new Date(Date.now() + 1000).toISOString(), 10)).toEqual(['t3'])
  })
})
