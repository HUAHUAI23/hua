/** Real chat queue and kernel over PostgreSQL, with a local responder supplied by the test. */
import { drizzle } from 'drizzle-orm/postgres-js'
import type { Sql } from 'postgres'
import { z } from 'zod'
import { createAgentConversationDomain, createTranscript, createTurnRunner } from '../../app/agent-adapters/conversation'
import type { MinaDbClient } from '../../db/client'
import { createAgentKernel, type AgentKernel } from '../../modules/agent-kernel/agent-kernel'
import { DrizzleAgentKernelRepository } from '../../modules/agent-kernel/agent-kernel.drizzle-repository'
import { resolveAgent, type AgentManifest } from '../../modules/agent-kernel/public/manifest'
import type { AssistantChatResponder } from '../../modules/chat/assistant-responder'
import { DrizzleChatRepository } from '../../modules/chat/chat.drizzle-repository'
import { ChatService } from '../../modules/chat/chat.service'
import { InMemoryChatEventBus } from '../../modules/chat/chat-event-bus'
import { MediaObjectService } from '../../modules/media/media-object.service'
import { FakeMediaObjectRepository, FakeObjectStorage } from '../doubles'
import type { CapabilityPack } from '../../modules/agent-kernel/public/capability'
import type { KernelLimits } from '../../modules/agent-kernel/services/kernel-deps'

export const inboxRuntimeTables = ['chat_threads', 'chat_messages', 'chat_message_parts', 'chat_message_versions', 'chat_message_attachments',
  'chat_run_steps', 'chat_assistant_runs', 'agent_sessions', 'agent_objectives', 'agent_objective_steps', 'agent_objective_model_calls',
  'agent_tool_calls', 'agent_outbox', 'agent_session_items', 'agent_session_jobs', 'agent_job_targets', 'agent_session_gates']

export const createInboxTestRuntime = (client: Sql, responder: AssistantChatResponder, options: {
  pack?: CapabilityPack
  limits?: () => Partial<KernelLimits>
  identity?: string
} = {}) => {
  const db = drizzle({ client }) as MinaDbClient
  const repository = new DrizzleAgentKernelRepository(db)
  const chatRepository = new DrizzleChatRepository(db)
  const manifest: AgentManifest = { key: 'inbox', version: 1, titleMessageKey: 't', descriptionMessageKey: 'd',
    highlights: [], starters: [], packs: [options.pack?.key ?? 'inbox'], identity: () => options.identity ?? 'Local inbox recovery fixture.', guides: [], defaults: { autonomy: 'auto' } }
  const agent = resolveAgent(manifest, [options.pack ?? { key: 'inbox', artifacts: [], probes: {}, domainNote: () => '', tools: [{
    name: 'read_inbox', kind: 'instant', sideEffect: 'read', requires: [], produces: [], parameters: z.object({}),
    description: () => 'Read the workspace.', execute: async () => ({ status: 'ok', summary: 'Workspace read.' }),
  }] }])
  let kernel: AgentKernel
  const chat = new ChatService(chatRepository,
    new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('Unused') } }),
    new InMemoryChatEventBus(), responder, {
      conversationDomains: { agent_session: createAgentConversationDomain({ kernel: () => kernel, chatRepository, runsPerAccount: () => 2 }) },
    })
  kernel = createAgentKernel({ repository, catalog: { list: () => [agent], get: key => key === agent.manifest.key ? agent : undefined },
    runner: createTurnRunner(chat, db), transcript: createTranscript(chat), ...(options.limits ? { limits: options.limits } : {}) })
  return { kernel, chat, repository, chatRepository, settle: async () => {
    await chat.drain(); await kernel.drain(); await chat.drain(); await kernel.drain()
  } }
}
