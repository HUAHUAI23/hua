import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import {
  createAgentConversationDomain,
  createChainRunObserver,
  createMaterialReader,
  createTranscript,
  createTurnRunner,
} from './conversation'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { FakeMediaObjectRepository, FakeObjectStorage } from '../../test/doubles'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { InMemoryChatEventBus } from '../../modules/chat/chat-event-bus'
import { DrizzleChatRepository } from '../../modules/chat/chat.drizzle-repository'
import { ChatService } from '../../modules/chat/chat.service'
import { MediaObjectService } from '../../modules/media/media-object.service'
import { createAgentKernel, type AgentKernel } from '../../modules/agent-kernel/agent-kernel'
import { DrizzleAgentKernelRepository } from '../../modules/agent-kernel/agent-kernel.drizzle-repository'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `agent_kernel_${crypto.randomUUID().replaceAll('-', '')}`
const tables = [
  'chat_threads',
  'chat_messages',
  'chat_message_parts',
  'chat_message_versions',
  'chat_message_attachments',
  'chat_run_steps',
  'chat_assistant_runs',
  'agent_sessions',
  'agent_objectives',
  'agent_objective_model_calls',
  'agent_objective_steps',
  'agent_tool_calls',
  'agent_outbox',
  'agent_session_items',
  'agent_session_jobs',
  'agent_job_targets',
  'agent_session_gates',
  'tasks',
  'workflow_run_node_tasks',
  'media_objects',
  'canvas_media_references',
]

import { createRoomPort } from './editroom'
import { createCapabilityPacks, type ProductionPorts } from '../../modules/agent-capabilities'
import { createAgentCatalog } from '../../modules/agent-apps/catalog'

describe.skipIf(!url)('two kernels sharing the real conversation and outbox runtime', () => {
  let client: ReturnType<typeof postgres>, admin: ReturnType<typeof postgres>
  let chat: ChatService, parent: AgentKernel, editor: AgentKernel, repository: DrizzleAgentKernelRepository
  const seen: string[][] = []
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(url!), { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(normalizePostgresUrl(url!))
    scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 6, onnotice: () => {} })
    await createSchemaTables(client, tables)
    const db = drizzle({ client }) as MinaDbClient
    const chatRepository = new DrizzleChatRepository(db)
    const bus = new InMemoryChatEventBus()

    repository = new DrizzleAgentKernelRepository(db)
    chat = new ChatService(
      chatRepository,
      new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), {
        fetch: async () => {
          throw new Error('unused')
        },
      }),
      bus,
      {
        isEnabled: () => true,
        streamAssistantMessage: async (input, onDelta) => {
          if (input.conversation?.kind !== 'tool_loop') throw new Error('missing loop')
          const session = input.conversation.session
          await session.entries()
          const names = session.tools.map((t) => t.name)
          seen.push(names)
          const calls = names.includes('handoff_editroom')
            ? [{ name: 'handoff_editroom', args: {} }]
            : [
                { name: 'read_room', args: {} },
                { name: 'write_requirements', args: { baseVersion: 1, text: 'Keep the original ending. Use both versions.' } },
              ]
          for (const call of calls) {
            await session.entries()
            const advance = await session.advance({ text: '', calls: [{ ...call, id: crypto.randomUUID() }] })
            if (!advance.continue) break
          }
          await onDelta({ text: 'OK', delta: 'OK' })
          await session.advance({ text: 'OK', calls: [] })
          return { status: 'sent', parts: [{ type: 'text', text: 'OK' }] }
        },
      },
      {
        conversationDomains: {
          agent_session: createAgentConversationDomain({
            kernel: () => parent,
            chatRepository,
            runsPerAccount: () => 2,
            owner: async (thread) => ((await repository.findSessionByThread(thread))?.agentKey === 'editroom' ? editor : parent),
          }),
        },
        runObservers: [createChainRunObserver(() => parent)],
      },
    )
    const runner = createTurnRunner(chat, db)
    const room = createRoomPort(db, {
      repository, runner,
      overview: async () => ({ shots: [{ status: 'succeeded', videoMediaObjectId: 'video' }] }),
    })
    const packs = createCapabilityPacks({ room, production: {} as ProductionPorts })
    const catalog = createAgentCatalog(packs.map(pack => ({
      ...pack,
      facts: { read: async () => ({ text: 'Workspace', fingerprint: 'wf', artifacts: [], describeChange: () => undefined }) },
    })))
    const deps = { repository, catalog, runner, transcript: createTranscript(chat), materials: createMaterialReader(chat) }
    parent = createAgentKernel(deps)
    editor = createAgentKernel(deps)
  })
  afterAll(async () => {
    chat?.stop()
    await client?.end()
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`)
      await admin.end()
    }
  })
  test('a production tool creates an editor, which wakes and writes requirements on its own thread', async () => {
    const { session } = await parent.sessions.create(
      { accountId: 'acct', userId: 'user' },
      { agentKey: 'aigc', mode: 'conversation', settings: { editing: 'advanced' } },
      'en',
    )
    await repository.updateSession(session.id, {
      workspaces: { production: { ref: { workflowId: 'wf', episodeId: 'ep', projectId: 'pr' } } },
    })
    await parent.sessions.send('acct', session.id, { parts: [{ type: 'text', text: 'Keep the original ending' }] }, 'en')
    await chat.drain()
    await parent.drain()
    expect(seen[0]).toContain('handoff_editroom')
    expect(seen[0]).not.toContain('write_edit')
    expect(seen[0]).not.toContain('render_final_cut')
    const [child] = await client`select id from agent_sessions where parent_session_id=${session.id}`
    expect(child).toBeDefined()
    await parent.maintenance.advance()
    await chat.drain()
    await editor.drain()
    expect(seen[1]).toContain('write_edit')
    expect(seen[1]).toContain('render_final_cut')
    expect(seen[1]).not.toContain('generate_shot_videos')
    const items = await repository.listItems(child!.id, 0)
    expect(items.some((i) => (i.payload.room as { version?: number })?.version === 2)).toBe(true)
  })
})

test('relay recovery refreshes only active local subscriptions once per listener', () => {
  const bus = new InMemoryChatEventBus()
  const ids: string[] = []
  const stop = bus.subscribe('editor', (event) => ids.push(event.threadId))
  bus.subscribe('producer', (event) => ids.push(event.threadId))
  bus.resynchronize('agent')
  stop()
  bus.resynchronize('agent')
  expect(ids).toEqual(['editor', 'producer', 'producer'])
})
