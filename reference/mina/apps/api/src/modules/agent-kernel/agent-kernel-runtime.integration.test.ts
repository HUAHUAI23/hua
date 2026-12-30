import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { z } from 'zod'

import { createAgentConversationDomain, createChainRunObserver, createMaterialReader, createTranscript, createTurnRunner } from '../../app/agent-adapters/conversation'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { FakeMediaObjectRepository, FakeObjectStorage } from '../../test/doubles'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import type { GenerateAssistantMessageInput } from '../chat/assistant-responder'
import { InMemoryChatEventBus } from '../chat/chat-event-bus'
import { DrizzleChatRepository } from '../chat/chat.drizzle-repository'
import { ChatService } from '../chat/chat.service'
import { MediaObjectService } from '../media/media-object.service'
import { OpenAiCompatibleChatModelFactory } from '../chat/ai-chat-provider'
import { createAgentTurnExecutor } from '../agent/chains/agent/turn/chain'
import type { ChainExecutor } from '../agent/core/chain-module'
import { ChatAttachmentReader } from '../chat/chat-attachment-reader'
import { createAgentKernel, type AgentKernel } from './agent-kernel'
import { DrizzleAgentKernelRepository } from './agent-kernel.drizzle-repository'
import type { AgentTool, CapabilityPack } from './public/capability'
import { resolveAgent, type AgentManifest } from './public/manifest'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `agent_kernel_${crypto.randomUUID().replaceAll('-', '')}`
const tables = ['chat_threads', 'chat_messages', 'chat_message_parts', 'chat_message_versions', 'chat_message_attachments', 'chat_run_steps',
  'chat_assistant_runs', 'agent_sessions', 'agent_objectives', 'agent_objective_model_calls', 'agent_objective_steps', 'agent_tool_calls', 'agent_outbox', 'agent_session_items', 'agent_session_jobs', 'agent_job_targets', 'agent_session_gates']

type Step = { text?: string; calls?: Array<{ name: string; args?: unknown }> }

/**
 * The kernel on a real database behind the real chat runtime, with a scripted model in place of
 * the `agent.turn` chain: sessions are chat threads, reasoning segments are durable runs, a
 * finished job wakes the session through a system-triggered run.
 */
describe.skipIf(!url)('agent kernel on the chat runtime', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>
  let chat: ChatService
  let kernel: AgentKernel
  let agentRepository: DrizzleAgentKernelRepository
  const script: Step[][] = []
  const seen: GenerateAssistantMessageInput[] = []
  const executed: string[] = []
  const signals: string[] = []
  let nativeExecutor: ChainExecutor | undefined
  let contextTokenBudget = 60_000

  const tools: AgentTool[] = [
    { name: 'choose_material', kind: 'instant', sideEffect: 'draft', local: true, requires: ['doc'], produces: [],
      description: () => 'Ask about missing inputs.', parameters: z.object({ reply: z.boolean().optional() }),
      onAnswer: async (_session, answer) => ({ answered: answer.gateId, choice: answer.optionId, subject: answer.subject }),
      execute: async (context, args) => {
        if (!args.reply) return { status: 'ask', question: 'Missing input?', subject: 'visual-v1',
          options: [{ id: 'upload', label: 'Choose an image', action: 'attach_image' }, { id: 'ignore', label: 'Continue without this' }] }
        const person = await context.latestInput?.()
        await context.updatePackState!(stored => ({ ...stored, message: person?.id, response: person?.text, original: person?.question }))
        return { status: 'ok', summary: 'Stored the evidence.' }
      } },
    { name: 'draft', kind: 'instant', sideEffect: 'draft', requires: [], produces: ['doc'], description: () => 'Writes the doc.', parameters: z.object({}),
      execute: async context => { await context.workspace(); executed.push(`draft:${context.callId}`); return { status: 'ok', summary: 'Doc written.', artifacts: [{ pack: 'demo', kind: 'doc', version: 1 }] } } },
    { name: 'render', kind: 'job', execution: { kind: 'external', version: 1, plan: 'none', query: 'none', cancellable: false, targets: [] }, sideEffect: 'spend', requires: ['doc'], produces: ['clip'], description: () => 'Renders.', parameters: z.object({}),
      estimate: async () => ({ credits: 12.5 }), describe: () => ({ title: 'Render the clip' }),
      execute: async context => { executed.push(`render:${context.callId}`); return { status: 'started', summary: 'Rendering.', job: { title: 'Clip', targets: [{ kind: 'clip', refId: `clip:${context.callId}` }] } } },
      complete: async () => ({ status: 'succeeded', summary: 'Clip ready.', costCredits: 10 }) },
  ]
  const pack: CapabilityPack = {
    key: 'demo', tools, domainNote: () => 'doc → clip', artifacts: [{ kind: 'doc', titleMessageKey: 'doc', panel: 'demo.doc' }],
    workspace: { provision: async session => ({ id: session.sessionId }), dispose: async () => undefined },
    facts: { read: async reference => ({ text: reference ? 'doc: v1' : 'doc: none', fingerprint: reference ? 'v1' : '', describeChange: () => undefined,
      artifacts: [{ kind: 'doc', exists: Boolean(reference) }] }) },
    probes: {},
  }
  const manifest: AgentManifest = { key: 'demo', version: 1, titleMessageKey: 't', descriptionMessageKey: 'd', highlights: [], starters: [], packs: ['demo'],
    identity: () => 'Demo agent.', guides: [], defaults: { autonomy: 'checkpoint' } }

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(url!), { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(normalizePostgresUrl(url!)); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 6, onnotice: () => {} })
    await createSchemaTables(client, tables)
    const db = drizzle({ client }) as MinaDbClient
    const chatRepository = new DrizzleChatRepository(db)
    const bus = new InMemoryChatEventBus()
    const agent = resolveAgent(manifest, [pack])
    chat = new ChatService(chatRepository, new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('unused') } }), {
      publish: event => { if (event.type === 'chat.signal') signals.push(event.kind); bus.publish(event) },
    }, {
      isEnabled: () => true,
      // Stands in for the agent.turn chain: one scripted reply per model step.
      streamAssistantMessage: async (input, onDelta) => {
        seen.push(input)
        if (nativeExecutor) return nativeExecutor(input, onDelta)
        if (input.conversation?.kind !== 'tool_loop') throw new Error('expected a tool loop')
        const steps = script.shift() ?? [{ text: 'ok' }]
        let text = ''
        for (const step of steps) {
          await input.conversation.session.entries()
          if (step.text) { text += step.text; await onDelta({ delta: step.text, text }) }
          const advance = await input.conversation.session.advance({ text: step.text ?? '', calls: (step.calls ?? []).map(call => ({ name: call.name, args: call.args ?? {} })) })
          if (!advance.continue) break
        }
        return { status: 'sent', parts: [{ type: 'text', text }] }
      },
    }, {
      conversationDomains: { agent_session: createAgentConversationDomain({ kernel: () => kernel, chatRepository, runsPerAccount: () => 2 }) },
      runObservers: [createChainRunObserver(() => kernel)],
    })
    agentRepository = new DrizzleAgentKernelRepository(db)
    kernel = createAgentKernel({
      repository: agentRepository, catalog: { list: () => [agent], get: key => key === 'demo' ? agent : undefined },
      runner: createTurnRunner(chat, db), transcript: createTranscript(chat), materials: createMaterialReader(chat),
      limits: () => ({ contextTokenBudget }),
    })
  })
  afterAll(async () => {
    chat?.stop()
    await kernel?.drain()
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end({ timeout: 1 }) }
  })

  const settled = async () => { await chat.drain(); await kernel.drain(); await chat.drain(); await kernel.drain() }

  test('a user insertion during generation commits its inbox and fences stale actions before the next queued reply', async () => {
    const requested = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const releaseInterrupts = Promise.withResolvers<void>()
    const requests: Record<string, unknown>[] = []
    let sessionId: string | undefined
    const interruptCommitted = kernel.turns.interruptCommitted.bind(kernel.turns)
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      requests.push(await request.json() as Record<string, unknown>)
      const first = requests.length === 1
      if (first) { requested.resolve(); await release.promise }
      const delta = { role: 'assistant', tool_calls: [{ index: 0, id: first ? 'stale-steering-call' : 'updated-steering-call', type: 'function',
        function: { name: first ? 'draft' : 'finish_work', arguments: first ? '{}' : JSON.stringify({ summary: 'Updated answer delivered.', artifactRefs: [] }) } }] }
      const chunk = (data: object, finish_reason: string | null) => `data: ${JSON.stringify({
        id: 'steering', object: 'chat.completion.chunk', created: 1, model: 'local-stream', choices: [{ index: 0, delta: data, finish_reason }],
      })}\n\n`
      return new Response(chunk(delta, null) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    } })
    nativeExecutor = createAgentTurnExecutor({
      modelFactory: new OpenAiCompatibleChatModelFactory({ apiKey: 'local-test', baseUrl: `${server.url}v1`, model: 'local-stream', providerName: 'local-fixture', supportsToolCalling: true }),
      llmTrace: { record: async () => {} },
      attachmentReader: new ChatAttachmentReader({ readBody: async () => { throw new Error('Unused attachment') } }),
    })
    try {
      const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, {
        agentKey: 'demo', mode: 'task', autonomy: 'auto', budgetCredits: 100, workGoal: 'Answer the current request',
        message: { parts: [{ type: 'text', text: 'Write a draft.' }] },
      }, 'en')
      sessionId = created.session.id
      const chatRecoveryRepository = new DrizzleChatRepository(drizzle({ client }) as MinaDbClient)
      const firstRun = await chatRecoveryRepository.findAssistantRun({ accountId: 'acct', userMessageId: created.messageId! })
      await Promise.race([requested.promise, new Promise((_, reject) => setTimeout(() => reject(new Error('Model request did not start')), 5_000))])
      kernel.turns.interruptCommitted = async (...args) => { await releaseInterrupts.promise; await interruptCommitted(...args) }
      const firstSend = kernel.sessions.send('acct', sessionId, {
        parts: [{ type: 'text', text: 'Change of plan: answer in Chinese and do not write the draft.' }], clientMessageId: 'steering-message',
      }, 'en')
      const waitForPending = async (previous?: string) => {
        const deadline = Date.now() + 5_000
        while (Date.now() < deadline) {
          const pending = (await agentRepository.findSessionById(sessionId!))?.pendingUserTurn
          if (pending && pending.messageId !== previous) return pending
          await new Promise(resolve => setTimeout(resolve, 10))
        }
        throw new Error('The user turn did not reach the durable inbox.')
      }
      const firstPending = await waitForPending(created.messageId)
      const secondSend = kernel.sessions.send('acct', sessionId, {
        parts: [{ type: 'text', text: 'Add that the answer should be concise.' }], clientMessageId: 'steering-message-latest',
      }, 'en')
      const newestPending = await waitForPending(firstPending.messageId)
      releaseInterrupts.resolve()
      const [sent, newest] = await Promise.all([firstSend, secondSend])
      expect(newestPending.messageId).toBe(newest.messageId)
      // Inspection from a newly constructed repository sees the message before the old model
      // request finishes. Browser notification timing and the old worker's memory are irrelevant.
      const restarted = new DrizzleAgentKernelRepository(drizzle({ client }) as MinaDbClient)
      expect((await restarted.listItems(sessionId, 0)).filter(item => item.kind === 'user' && [sent.messageId, newest.messageId].includes(item.refId ?? ''))).toHaveLength(2)
      expect((await restarted.findSessionById(sessionId))?.pendingUserTurn?.messageId).toBe(newest.messageId)
      expect((await chatRecoveryRepository.findAssistantRun({ accountId: 'acct', runId: firstRun!.id }))?.status).toBe('cancelled')
      release.resolve()
      await settled()
      expect(executed).not.toContain('draft:stale-steering-call')
      expect(await restarted.findToolCall(sessionId, 'stale-steering-call')).toBeUndefined()
      expect(requests).toHaveLength(2)
      expect(JSON.stringify(requests[1]?.messages)).toContain('answer in Chinese')
      expect(JSON.stringify(requests[1]?.messages)).toContain('answer should be concise')
      expect((await chatRecoveryRepository.findAssistantRun({ accountId: 'acct', userMessageId: sent.messageId }))?.status).toBe('cancelled')
      expect((await kernel.sessions.get('acct', sessionId)).workStatus).toBe('completed')
      expect((await restarted.findOpenObjective(sessionId))?.metrics.noProgressCorrectionCount ?? 0).toBe(0)
    } finally {
      releaseInterrupts.resolve()
      kernel.turns.interruptCommitted = interruptCommitted
      release.resolve()
      await settled()
      nativeExecutor = undefined
      if (sessionId) await kernel.sessions.remove('acct', sessionId)
      await server.stop(true)
    }
  }, 30_000)

  test('an inbox delivery failure rolls back the user message, queued run and interruption marker together', async () => {
    const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, {
      agentKey: 'demo', mode: 'task', workGoal: 'Keep the current work unchanged',
    }, 'en')
    const id = created.session.id
    const objective = (await agentRepository.findOpenObjective(id))!
    const receive = kernel.turns.receive.bind(kernel.turns)
    try {
      await agentRepository.updateObjective(objective.id, { status: 'stalled', stopReason: 'previous_stall' })
      await agentRepository.updateSession(id, { activeRun: { runId: 'still-running', messageId: 'old-assistant' },
        workStatus: 'stalled', workStopReason: 'previous_stall' })
      kernel.turns.receive = async (...args) => { await receive(...args); throw new Error('Injected inbox failure') }
      await expect(kernel.sessions.send('acct', id, { parts: [{ type: 'text', text: 'This must be atomic.' }] }, 'en')).rejects.toThrow('Injected inbox failure')
      expect((await chat.listMessages('acct', created.session.threadId, { limit: 20 })).items).toHaveLength(0)
      expect(await agentRepository.listItems(id, 0)).toHaveLength(0)
      expect(await agentRepository.findSessionById(id)).toMatchObject({ activeRun: { runId: 'still-running', messageId: 'old-assistant' },
        workStatus: 'stalled', workStopReason: 'previous_stall' })
      expect(await agentRepository.findObjective(objective.id)).toMatchObject({ status: 'stalled', stopReason: 'previous_stall', controlRevision: objective.controlRevision })
    } finally {
      kernel.turns.receive = receive
      await agentRepository.updateSession(id, { activeRun: null })
      await kernel.sessions.remove('acct', id)
    }
  })

  test('the first task message becomes its durable objective in the same admission transaction', async () => {
    let sessionId: string | undefined
    try {
      const goal = 'Investigate the current project and report findings.'
      const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, {
        agentKey: 'demo', mode: 'task', autonomy: 'auto', budgetCredits: 100,
        message: { parts: [{ type: 'text', text: goal }] },
      }, 'en')
      sessionId = created.session.id
      const stored = await agentRepository.findSessionById(sessionId)
      const objective = stored?.activeObjectiveId ? await agentRepository.findObjective(stored.activeObjectiveId) : undefined
      expect(stored?.workGoal).toBe(goal)
      expect(objective).toMatchObject({ goal, status: 'active' })
      expect((await agentRepository.listItems(sessionId, 0)).some(item => item.kind === 'user' && item.refId === created.messageId)).toBe(true)
    } finally {
      if (sessionId) {
        await kernel.sessions.remove('acct', sessionId)
        await settled()
      }
    }
  })

  test('a million-character task survives the chat inbox and the agent can page through its middle', async () => {
    const first = '原文'.padEnd(499_999, '字')
    const text = first + '🎥中间段'.padEnd(500_001 - 6, '文') + '请总结全文。'
    expect(text.length).toBe(1_000_000)
    script.push([
      { calls: [{ name: 'read_session_history', args: { messageSeq: 1, offset: 492_000 } }] },
      { calls: [{ name: 'read_session_history', args: { messageSeq: 1, offset: 499_999 } }] },
      { calls: [{ name: 'finish_work', args: { summary: 'Done', artifactRefs: [] } }] },
    ])
    const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, {
      agentKey: 'demo', mode: 'task', message: { parts: [{ type: 'text', text }] },
    }, 'zh-Hans')
    try {
      await settled()
      const { id, threadId } = created.session
      const original = await chat.getMessage('acct', threadId, created.messageId!)
      expect(original.parts[0]?.type === 'text' && original.parts[0].text === text).toBe(true)
      const items = await agentRepository.listItems(id, 0)
      expect(items.find(item => item.kind === 'user')?.payload.text === text).toBe(true)
      const goal = (await agentRepository.findSessionById(id))?.workGoal
      expect(goal).toContain('请总结全文。')
      expect(goal!.length).toBeLessThanOrEqual(4_000)
      const pages = items.filter(item => item.kind === 'tool_result' && item.payload.name === 'read_session_history')
        .map(item => item.payload.data as { text: string; nextOffset: number })
      expect(pages[0]?.nextOffset).toBe(499_999)
      expect(pages[1]?.text.startsWith('🎥中间段')).toBe(true)
    } finally {
      await kernel.sessions.remove('acct', created.session.id)
      await settled()
    }
  }, 20_000)

  test('a pause after inbox commit fences the queued user run and keeps the task paused', async () => {
    const requested = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const releaseInterrupt = Promise.withResolvers<void>()
    const interruptEntered = Promise.withResolvers<void>()
    let requests = 0
    let sessionId: string | undefined
    const interruptCommitted = kernel.turns.interruptCommitted.bind(kernel.turns)
    let blockInterrupt = true
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch() {
      requests += 1
      if (requests === 1) { requested.resolve(); await release.promise }
      const delta = { role: 'assistant', tool_calls: [{ index: 0, id: 'pause-fence-call', type: 'function',
        function: { name: 'finish_work', arguments: JSON.stringify({ summary: 'Should not run after pause.', artifactRefs: [] }) } }] }
      const chunk = (data: object, finish_reason: string | null) => `data: ${JSON.stringify({ id: 'pause-fence', object: 'chat.completion.chunk', created: 1,
        model: 'local-stream', choices: [{ index: 0, delta: data, finish_reason }] })}\n\n`
      return new Response(chunk(delta, null) + chunk({}, 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    } })
    nativeExecutor = createAgentTurnExecutor({
      modelFactory: new OpenAiCompatibleChatModelFactory({ apiKey: 'local-test', baseUrl: `${server.url}v1`, model: 'local-stream', providerName: 'local-fixture', supportsToolCalling: true }),
      llmTrace: { record: async () => {} },
      attachmentReader: new ChatAttachmentReader({ readBody: async () => { throw new Error('Unused attachment') } }),
    })
    try {
      const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, {
        agentKey: 'demo', mode: 'task', autonomy: 'auto', budgetCredits: 100, workGoal: 'Finish the requested work',
        message: { parts: [{ type: 'text', text: 'Start the work.' }] },
      }, 'en')
      sessionId = created.session.id
      const chatRecoveryRepository = new DrizzleChatRepository(drizzle({ client }) as MinaDbClient)
      await Promise.race([requested.promise, new Promise((_, reject) => setTimeout(() => reject(new Error('Model request did not start')), 5_000))])
      kernel.turns.interruptCommitted = async (...args) => {
        if (blockInterrupt) {
          blockInterrupt = false
          interruptEntered.resolve()
          await releaseInterrupt.promise
        }
        await interruptCommitted(...args)
      }
      const pendingSend = kernel.sessions.send('acct', sessionId, {
        parts: [{ type: 'text', text: 'Please change the result.' }], clientMessageId: 'pause-fence-message',
      }, 'en')
      await Promise.race([interruptEntered.promise, new Promise((_, reject) => setTimeout(() => reject(new Error('Inbox commit callback did not start')), 5_000))])
      await kernel.sessions.update('acct', sessionId, { paused: true })
      releaseInterrupt.resolve()
      const sent = await pendingSend
      release.resolve()
      await settled()
      expect(requests).toBe(1)
      expect((await chatRecoveryRepository.findAssistantRun({ accountId: 'acct', userMessageId: sent.messageId }))?.status).toBe('cancelled')
      expect(await agentRepository.findToolCall(sessionId, 'pause-fence-call')).toBeUndefined()
      expect(await agentRepository.findSessionById(sessionId)).toMatchObject({ paused: true, workStatus: 'paused' })
      expect((await agentRepository.findSessionById(sessionId))?.pendingUserTurn).toBeUndefined()
    } finally {
      releaseInterrupt.resolve()
      kernel.turns.interruptCommitted = interruptCommitted
      release.resolve()
      await settled()
      nativeExecutor = undefined
      if (sessionId) await kernel.sessions.remove('acct', sessionId)
      await server.stop(true)
    }
  }, 30_000)

  const streamDelivery = async (failAfterDraft: boolean) => {
    const requests: Record<string, unknown>[] = []
    let unavailable = failAfterDraft
    let failures = 0
    let sessionId: string | undefined
    const summary = 'Verified delivery 已交付。'
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const body = await request.json() as Record<string, unknown>
      if (unavailable && requests.length) {
        failures++
        return Response.json({ error: { message: 'Bad gateway' } }, { status: 502 })
      }
      requests.push(body)
      const index = requests.length
      const name = index === 1 ? 'draft' : 'finish_work'
      const args = index === 1 ? '{}' : JSON.stringify({ summary, artifactRefs: ['demo:doc'] })
      const chunk = (delta: Record<string, unknown>, finish_reason: string | null) => `data: ${JSON.stringify({
        id: `completion-${index}`, object: 'chat.completion.chunk', created: 1, model: 'local-stream', choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`
      const wire = chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `native-call-${index}`, type: 'function', function: { name, arguments: args.slice(0, 2) } }] }, null)
        + chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(2) } }] }, null)
        + chunk({}, 'tool_calls') + 'data: [DONE]\n\n'
      const bytes = new TextEncoder().encode(wire)
      return new Response(new ReadableStream({ start(controller) {
        // Split both SSE records and multibyte UTF-8 characters at arbitrary transport offsets.
        for (let start = 0; start < bytes.length; start += 7) controller.enqueue(bytes.slice(start, start + 7))
        controller.close()
      } }), { headers: { 'content-type': 'text/event-stream' } })
    } })
    nativeExecutor = createAgentTurnExecutor({
      modelFactory: new OpenAiCompatibleChatModelFactory({ apiKey: 'local-test', baseUrl: `${server.url}v1`, model: 'local-stream', providerName: 'local-fixture', supportsToolCalling: true }),
      llmTrace: { record: async () => {} },
      attachmentReader: new ChatAttachmentReader({ readBody: async () => { throw new Error('Unused attachment') } }),
      // Agent turns own their context; history/attachments are empty in this fixture. All model
      // calls still pass through the real SDK, stream parser and chain executor.
    })
    try {
      const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, {
        agentKey: 'demo', mode: 'task', workGoal: 'Write and deliver the doc', autonomy: 'auto', budgetCredits: 100,
        message: { parts: [{ type: 'text', text: 'Write and deliver the doc' }], clientMessageId: 'native-stream-message' },
      }, 'en')
      sessionId = created.session.id
      await settled()
      if (failAfterDraft) {
        const retrying = await kernel.sessions.get('acct', sessionId)
        expect(retrying.objective?.retryAt).toBeDefined()
        const firstFailures = failures
        expect(firstFailures).toBeGreaterThan(0)
        // Make the scheduled retry due without waiting a minute.
        const due = new Date(Date.now() - 120_000).toISOString()
        await agentRepository.updateSession(sessionId, { lastActivityAt: due, checkAt: due })
        await kernel.maintenance.advance()
        await settled()
        const failed = await kernel.sessions.get('acct', sessionId)
        expect(failures).toBeGreaterThan(firstFailures)
        expect(failed).toMatchObject({ workStatus: 'failed', workStopReason: 'AI_PROVIDER_UNAVAILABLE', objective: { status: 'failed' } })
        unavailable = false
        await kernel.sessions.update('acct', sessionId, { resume: true, expected: failed.control! })
        await settled()
        const recovered = await kernel.sessions.get('acct', sessionId)
        expect(recovered.objective).toMatchObject({ id: failed.objective!.id, revision: failed.objective!.revision, metrics: { resumeCount: 1 } })
        expect(JSON.stringify(requests[1]?.messages)).toContain('AI_PROVIDER_UNAVAILABLE')
      }
      const session = await kernel.sessions.get('acct', created.session.id)
      expect(session.workStatus).toBe('completed')
      expect(requests).toHaveLength(2)
      expect(requests[0]?.stream).toBe(true)
      const messages = requests[1]!.messages as Array<{ role: string; tool_call_id?: string; tool_calls?: Array<{ id: string }> }>
      const recorded = (await agentRepository.listItems(session.id, 0)).filter(item => item.kind === 'assistant')
        .flatMap(item => item.payload.calls as Array<{ id: string; providerCallId?: string }>)
      expect(recorded.map(call => call.providerCallId)).toEqual(['native-call-1', 'native-call-2'])
      expect(messages.some(message => message.role === 'assistant' && message.tool_calls?.some(call => call.id === recorded[0]!.id))).toBe(true)
      expect(messages.some(message => message.role === 'tool' && message.tool_call_id === recorded[0]!.id)).toBe(true)
      expect((await agentRepository.findToolCall(session.id, recorded[0]!.id))?.status).toBe('succeeded')
      expect((await agentRepository.findToolCall(session.id, recorded[1]!.id))?.status).toBe('succeeded')
      const assistant = (await chat.listMessages('acct', session.threadId, { limit: 50 })).items.findLast(message => message.role === 'assistant')!
      expect(assistant.status).toBe('sent')
      expect(assistant.parts).toContainEqual({ type: 'text', text: summary })
    } finally {
      nativeExecutor = undefined
      if (sessionId) await kernel.sessions.remove('acct', sessionId)
      await server.stop(true)
    }
  }

  test('the actual streaming chain preserves tool ids and consumes results, then delivers without a third model call',
    () => streamDelivery(false), 30_000)
  test('after repeated HTTP 502s an explicit resume delivers from the saved draft without replaying the tool',
    () => streamDelivery(true), 30_000)

  const summaryServer = (requests: Record<string, unknown>[], summary: string) => {
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      const body = await request.json() as Record<string, unknown>
      requests.push(body)
      const compacting = !Array.isArray(body.tools)
      const delta = compacting ? { role: 'assistant', content: summary } : {
        role: 'assistant', tool_calls: [{ index: 0, id: 'handoff-delivery', type: 'function', function: {
          name: 'finish_work', arguments: JSON.stringify({ summary: 'Current facts verified and delivered.', artifactRefs: [] }),
        } }],
      }
      const chunk = (data: object, reason: string | null) => `data: ${JSON.stringify({ id: 'handoff', object: 'chat.completion.chunk', created: 1,
        model: 'local-stream', choices: [{ index: 0, delta: data, finish_reason: reason }] })}\n\n`
      return new Response(chunk(delta, null) + chunk({}, compacting ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
    } })
    nativeExecutor = createAgentTurnExecutor({
      modelFactory: new OpenAiCompatibleChatModelFactory({ apiKey: 'local-test', baseUrl: `${server.url}v1`, model: 'local-stream', providerName: 'local-fixture', supportsToolCalling: true }),
      llmTrace: { record: async () => {} }, attachmentReader: new ChatAttachmentReader({ readBody: async () => { throw new Error('Unused') } }),
    })
    return server
  }

  test('the first long request gets an AI goal before action and keeps the original message after recovery', async () => {
    const requests: Record<string, unknown>[] = []
    const goal = 'Adapt the source into a 60-episode drama without changing the ending.'
    const text = '原文'.repeat(3_000) + '改成60集短剧，保留结局。' + '原文'.repeat(3_000)
    const server = summaryServer(requests, goal)
    let sessionId: string | undefined
    try {
      const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, {
        agentKey: 'demo', mode: 'task', message: { parts: [{ type: 'text', text }] },
      }, 'en')
      sessionId = created.session.id
      await settled()
      expect(requests).toHaveLength(2)
      expect(requests[0]?.tools).toBeUndefined()
      expect(JSON.stringify(requests[0]?.messages)).toContain('改成60集短剧，保留结局。')
      expect(JSON.stringify(requests[1]?.messages)).toContain('goal: ' + goal)
      const restarted = new DrizzleAgentKernelRepository(drizzle({ client }) as MinaDbClient)
      const stored = (await restarted.findSessionById(sessionId))!
      expect(stored).toMatchObject({ workGoal: goal, workStatus: 'completed' })
      expect(await restarted.findObjective(stored.activeObjectiveId!)).toMatchObject({ goal, revision: 1 })
      expect((await restarted.findItemByRef(sessionId, 'user', created.messageId!))?.payload.text).toBe(text)
    } finally {
      await settled()
      nativeExecutor = undefined
      if (sessionId) await kernel.sessions.remove('acct', sessionId)
      await server.stop(true)
    }
  }, 30_000)

  test('the streaming chain persists a rolling handoff before delivery and a rebuilt kernel reads it', async () => {
    const requests: Record<string, unknown>[] = []
    let sessionId: string | undefined
    const summary = 'User requires preserving the original source and forbids resetting the database. The earlier reads are diagnostic evidence, not completion. Check current facts before delivery.'
    const server = summaryServer(requests, summary)
    contextTokenBudget = 3_000
    try {
      const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, {
        agentKey: 'demo', mode: 'task', workGoal: 'Verify the current facts and deliver', autonomy: 'auto', budgetCredits: 100,
      }, 'en')
      sessionId = created.session.id
      const session = (await agentRepository.findSessionById(sessionId))!
      await agentRepository.appendItems(session, [{ kind: 'user', refId: 'original-requirements', payload: {
        text: 'Preserve the original source. Do not reset the database.',
      } }])
      for (let index = 0; index < 16; index += 1) await agentRepository.appendItems(session, [
        { kind: 'assistant', runId: 'prior', payload: { text: '', calls: [{ id: `history-${index}`, name: 'read_demo', args: {} }] } },
        { kind: 'tool_result', runId: 'prior', refId: `history-${index}`, payload: { callId: `history-${index}`, name: 'read_demo',
          status: 'ok', summary: `Read evidence ${index}`, data: { detail: 'Prior diagnostic facts. '.repeat(100) } } },
      ])
      await kernel.sessions.send('acct', sessionId, { parts: [{ type: 'text', text: 'Continue from these facts and deliver.' }] }, 'en')
      await settled()
      expect(requests).toHaveLength(2)
      expect(requests[0]?.tools).toBeUndefined()
      expect(JSON.stringify(requests[0]?.messages)).toContain('Do not reset the database')
      expect(requests[0]?.max_tokens).toBe(4_000)
      expect(JSON.stringify(requests[1]?.messages)).toContain(summary)
      expect(JSON.stringify(requests[1]?.messages)).toContain('Continue from these facts and deliver')
      const restarted = new DrizzleAgentKernelRepository(drizzle({ client }) as MinaDbClient)
      expect(await restarted.findSessionById(sessionId)).toMatchObject({ workStatus: 'completed', summary })
      expect((await restarted.findSessionById(sessionId))!.summaryThroughSeq).toBeGreaterThan(0)
      expect(await restarted.findItemByRef(sessionId, 'user', 'original-requirements')).toBeDefined()
      const agent = resolveAgent(manifest, [pack])
      const rebuilt = createAgentKernel({ repository: restarted, catalog: { list: () => [agent], get: () => agent },
        runner: createTurnRunner(chat, drizzle({ client }) as MinaDbClient), transcript: createTranscript(chat), limits: () => ({ contextTokenBudget }) })
      const entries = await rebuilt.turns.entries(sessionId, agent)
      expect(entries.filter(entry => entry.role === 'context' && entry.text.includes('<summary>'))).toHaveLength(1)
      expect(JSON.stringify(entries)).toContain(summary)
    } finally {
      await settled()
      nativeExecutor = undefined; contextTokenBudget = 60_000
      if (sessionId) await kernel.sessions.remove('acct', sessionId)
      await server.stop(true)
    }
  }, 30_000)

  test('text actions execute only in the explicitly selected envelope compatibility mode', async () => {
    for (const native of [true, false]) {
      const requests: Record<string, unknown>[] = []
      let sessionId: string | undefined
      const example = 'Example: <actions>[{"tool":"draft","args":{}}]</actions>'
      const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
        requests.push(await request.json() as Record<string, unknown>)
        const chunk = (delta: Record<string, unknown>, finish_reason: string | null) => `data: ${JSON.stringify({
          id: 'text-probe', object: 'chat.completion.chunk', created: 1, model: 'local-stream', choices: [{ index: 0, delta, finish_reason }],
        })}\n\n`
        return new Response(chunk({ role: 'assistant', content: requests.length === 1 ? example : 'Draft delivered.' }, null)
          + chunk({}, 'stop') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } })
      } })
      nativeExecutor = createAgentTurnExecutor({
        modelFactory: new OpenAiCompatibleChatModelFactory({ apiKey: 'local-test', baseUrl: `${server.url}v1`, model: 'local-stream', providerName: 'local-fixture', supportsToolCalling: native }),
        llmTrace: { record: async () => {} },
        attachmentReader: new ChatAttachmentReader({ readBody: async () => { throw new Error('Unused attachment') } }),
      })
      try {
        const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, {
          agentKey: 'demo', autonomy: 'auto', message: { parts: [{ type: 'text', text: 'Show the action example' }] },
        }, 'en')
        sessionId = created.session.id
        await settled()
        const session = await kernel.sessions.get('acct', sessionId)
        expect(requests).toHaveLength(native ? 1 : 2)
        expect(Boolean(requests[0]!.tools)).toBe(native)
        expect(session.artifacts.some(artifact => artifact.kind === 'doc' && artifact.exists)).toBe(!native)
        const assistant = (await chat.listMessages('acct', session.threadId, { limit: 50 })).items.find(message => message.role === 'assistant')!
        expect(assistant.status).toBe('sent')
        expect(assistant.parts).toContainEqual({ type: 'text', text: native ? example : 'Example:\n\nDraft delivered.' })
      } finally {
        nativeExecutor = undefined
        if (sessionId) await kernel.sessions.remove('acct', sessionId)
        await server.stop(true)
      }
    }
  }, 30_000)

  test('a session runs from the first message to a finished background job', async () => {
    script.push([{ text: 'Writing.', calls: [{ name: 'draft' }] }, { text: ' Rendering next.', calls: [{ name: 'render' }] }])
    const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, { agentKey: 'demo', message: { parts: [{ type: 'text', text: 'make it' }], clientMessageId: 'm1' } }, 'en')
    await settled()
    let session = await kernel.sessions.get('acct', created.session.id)
    expect(seen[0]?.run?.chainKey).toBe('agent.turn')
    expect(session.status).toBe('waiting_user')
    expect(session.title).toBe('make it')
    expect(session.workspaces.demo).toEqual({ id: session.id })
    const gate = session.gates.find(entry => entry.status === 'open')!
    expect(gate).toMatchObject({ kind: 'approval', tool: 'render', payload: { title: 'Render the clip', estimate: { credits: 12.5 } } })
    expect(executed.filter(entry => entry.startsWith('render'))).toHaveLength(0)
    // The assistant reply carries the narration and the gate card; the model-facing log has the calls and their results.
    const { items: messages } = await chat.listMessages('acct', session.threadId, { limit: 50 })
    const reply = messages.find(message => message.role === 'assistant')!
    expect(reply.parts[0]).toEqual({ type: 'text', text: 'Writing. Rendering next.' })

    await kernel.gates.resolve('acct', 'user', session.id, gate.id, { decision: 'approve' })
    await settled()
    session = await kernel.sessions.get('acct', session.id)
    expect(session.status).toBe('waiting_jobs')
    expect(session.budget).toEqual({ spent: 0, reserved: 12.5 })
    const job = session.jobs[0]!
    expect(job).toMatchObject({ status: 'running', progress: { done: 0, failed: 0, total: 1 } })
    const posted = (await chat.listMessages('acct', session.threadId, { limit: 50 })).items.filter(message => message.role === 'system')
    expect(posted.at(-1)?.parts[0]).toMatchObject({ type: 'ref', namespace: 'agent', kind: 'job', id: job.id })

    // The clip finishes: the job is read once and the session is woken with a system-triggered run.
    script.push([{ text: 'The clip is ready.' }])
    const renderCall = executed.find(entry => entry.startsWith('render'))!.split(':')[1]!
    await kernel.signals.targetSettled('clip', `clip:${renderCall}`, 'succeeded')
    await kernel.signals.targetSettled('clip', `clip:${renderCall}`, 'succeeded')
    await settled()
    session = await kernel.sessions.get('acct', session.id)
    expect(session.status).toBe('idle')
    expect(session.jobs[0]).toMatchObject({ status: 'succeeded', summary: 'Clip ready.' })
    expect(session.budget).toEqual({ spent: 10, reserved: 0 })
    const woken = seen.at(-1)!
    expect(woken.history).toEqual([])
    const entries = woken.conversation?.kind === 'tool_loop' ? await woken.conversation.session.entries() : []
    expect(entries.some(entry => entry.role === 'context' && entry.text.includes('Background work finished: render'))).toBe(true)
    expect(entries.some(entry => entry.role === 'context' && entry.text.includes('The person approved render'))).toBe(true)
    const final = (await chat.listMessages('acct', session.threadId, { limit: 50 })).items
    expect(final.at(-1)).toMatchObject({ role: 'assistant', status: 'sent', parts: [{ type: 'text', text: 'The clip is ready.' }] })
    expect(signals).toContain('session')
    expect(signals).toContain('job')
  }, 30_000)

  test('sessions are listed newest first, belong to their account, and disappear when removed', async () => {
    script.push([{ text: 'Hello.' }])
    const second = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, { agentKey: 'demo', message: { parts: [{ type: 'text', text: 'another' }] } }, 'en')
    await settled()
    const listed = await kernel.sessions.list('acct', { limit: 1 })
    expect(listed.items.map(item => item.id)).toEqual([second.session.id])
    expect(listed.nextCursor).toBeDefined()
    const next = await kernel.sessions.list('acct', { limit: 5, cursor: listed.nextCursor! })
    expect(next.items).toHaveLength(1)
    expect(next.items[0]?.openGates).toBe(0)
    await expect(kernel.sessions.get('other', second.session.id)).rejects.toMatchObject({ code: 'AGENT_SESSION_NOT_FOUND' })
    await kernel.sessions.remove('acct', second.session.id)
    expect((await kernel.sessions.list('acct', { limit: 5 })).items).toHaveLength(1)
  })

  test('task plans are persisted as editable objective steps', async () => {
    script.push([{ text: 'I will plan this.', calls: [{ name: 'update_plan', args: { items: [{ id: 'draft', title: 'Draft the clip', status: 'active' }] } }] }, { text: 'The plan is recorded.' }])
    const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, {
      agentKey: 'demo', mode: 'task', message: { parts: [{ type: 'text', text: 'Finish the clip plan' }] },
    }, 'en')
    await settled()
    const session = await kernel.sessions.get('acct', created.session.id)
    const durable = await agentRepository.findSession('acct', created.session.id)
    const objective = durable?.activeObjectiveId ? await agentRepository.findObjective(durable.activeObjectiveId) : undefined
    const steps = objective ? await agentRepository.listObjectiveSteps(objective.id) : []
    expect(session.workMode).toBe('task')
    expect(session.planItems).toEqual([{ id: 'draft', title: 'Draft the clip', status: 'active' }])
    expect(steps).toMatchObject([{ stepKey: 'draft', title: 'Draft the clip', status: 'active', revision: 1 }])
  }, 30_000)

  test('objective settlement and its outbox event are durable and idempotent', async () => {
    const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, { agentKey: 'demo', mode: 'task', workGoal: 'Settle this objective' }, 'en')
    let durable = await agentRepository.findSession('acct', created.session.id)
    let objective = durable?.activeObjectiveId ? await agentRepository.findObjective(durable.activeObjectiveId) : undefined
    expect(objective).toBeDefined()
    const gate = await agentRepository.insertGate({ id: `gate_${crypto.randomUUID()}`, sessionId: created.session.id, accountId: 'acct', kind: 'question',
      objectiveId: objective!.id, objectiveRevision: objective!.revision, controlRevision: objective!.controlRevision, payload: { title: 'Choose' } })
    expect(await agentRepository.settleObjective(objective!.id, {
      status: 'completed', stopReason: 'model_finished', expectedRevision: objective!.revision, expectedControlRevision: objective!.controlRevision,
      expectedSessionRevision: durable!.revision, requireNoPendingWork: true, sessionPatch: { workStatus: 'completed' },
      eventKey: `${objective!.id}:blocked-settlement`, eventKind: 'objective.completed', eventPayload: {},
    })).toBeUndefined()
    await agentRepository.resolveGate(gate.gate.id, { status: 'superseded', timestamp: new Date().toISOString() })
    const unknownCallId = `unknown_${crypto.randomUUID()}`
    const now = Date.now()
    await agentRepository.recordToolIntent({ id: `intent_${crypto.randomUUID()}`, sessionId: created.session.id, objectiveId: objective!.id, objectiveRevision: objective!.revision,
      callId: unknownCallId, name: 'render', args: {}, argsHash: 'unknown-test', idempotencyKey: `${created.session.id}:${unknownCallId}`, timestamp: new Date(now - 5 * 60_000).toISOString() })
    expect((await agentRepository.markToolCallUnknown(created.session.id, unknownCallId, {
      timestamp: new Date(now).toISOString(), intentStaleBefore: new Date(now - 2 * 60_000).toISOString(),
    }))?.status).toBe('unknown_outcome')
    expect(await agentRepository.findSession('acct', created.session.id)).toMatchObject({ workStatus: 'reconciling', wakePending: false })
    expect((await agentRepository.findObjective(objective!.id))?.status).toBe('reconciling')
    expect((await agentRepository.findObjective(objective!.id))?.nextWakeAt).toBeUndefined()
    expect((await agentRepository.ensureObjective({ sessionId: created.session.id, accountId: 'acct', goal: objective!.goal })).id).toBe(objective!.id)
    expect(await agentRepository.settleObjective(objective!.id, {
      status: 'completed', stopReason: 'model_finished', expectedRevision: objective!.revision, expectedControlRevision: objective!.controlRevision,
      expectedSessionRevision: durable!.revision, requireNoPendingWork: true, requireNoUnknownOutcomes: true, sessionPatch: { workStatus: 'completed' },
      eventKey: `${objective!.id}:unknown-outcome`, eventKind: 'objective.completed', eventPayload: {},
    })).toBeUndefined()
    await agentRepository.settleToolCall(created.session.id, unknownCallId, { expectedStatus: 'unknown_outcome', status: 'succeeded', timestamp: new Date().toISOString() })
    expect(await agentRepository.findSession('acct', created.session.id)).toMatchObject({ workStatus: 'working', wakePending: true })
    expect((await agentRepository.listItems(created.session.id, 0)).some(item => item.refId === `tool-reconciled:${unknownCallId}`)).toBe(true)
    durable = await agentRepository.findSession('acct', created.session.id)
    objective = await agentRepository.findObjective(objective!.id)
    const settled = await agentRepository.settleObjective(objective!.id, {
      status: 'completed', stopReason: 'model_finished', eventKey: `${objective!.id}:completed:${objective!.revision}`,
      expectedRevision: objective!.revision, expectedControlRevision: objective!.controlRevision, expectedSessionRevision: durable!.revision,
      requireNoPendingWork: true, requireNoUnknownOutcomes: true,
      sessionPatch: { workStatus: 'completed', workStopReason: 'model_finished', wakePending: false },
      eventKind: 'objective.completed', eventPayload: { summary: 'done', controlRevision: objective!.controlRevision + 1 },
    })
    expect(settled).toMatchObject({ id: objective!.id, status: 'completed', controlRevision: objective!.controlRevision + 1 })
    expect(await agentRepository.findSession('acct', created.session.id)).toMatchObject({ workStatus: 'completed', workStopReason: 'model_finished', wakePending: false })
    expect(await agentRepository.settleObjective(objective!.id, {
      status: 'completed', stopReason: 'model_finished', eventKey: `${objective!.id}:completed:${objective!.revision}`,
      expectedRevision: objective!.revision, expectedControlRevision: objective!.controlRevision, expectedSessionRevision: durable!.revision,
      sessionPatch: { workStatus: 'completed', workStopReason: 'model_finished', wakePending: false },
      eventKind: 'objective.completed', eventPayload: { summary: 'done', controlRevision: objective!.controlRevision + 1 },
    })).toBeUndefined()
    const eventKey = `${objective!.id}:completed:${objective!.revision}`
    const claims = await Promise.all([1, 2].map(index => agentRepository.claimOutboxEvent(eventKey, `integration-fast-${index}`, new Date().toISOString(), 60_000)))
    expect(claims.filter(Boolean)).toHaveLength(1)
    expect((await agentRepository.claimOutbox('integration-scheduler', new Date().toISOString(), 60_000, 20)).some(event => event.eventKey === eventKey)).toBe(false)
  }, 30_000)

  test('concurrent receipts wait for all unknown calls and commit one wake and credit settlement', async () => {
    const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, { agentKey: 'demo', mode: 'task', workGoal: 'Recover unknown calls', budgetCredits: 20 }, 'en')
    const session = created.session
    const objective = (await agentRepository.findOpenObjective(session.id))!
    const timestamp = new Date().toISOString()
    for (const callId of ['receipt-one', 'receipt-two']) {
      await agentRepository.recordToolIntent({ id: `${session.id}:${callId}`, sessionId: session.id, objectiveId: objective.id, objectiveRevision: 1,
        callId, name: 'draft', args: {}, argsHash: callId, idempotencyKey: `${session.id}:${callId}`, timestamp: '2026-01-01T00:00:00.000Z' })
      await agentRepository.markToolCallUnknown(session.id, callId, { timestamp, intentStaleBefore: timestamp })
    }
    await agentRepository.reserveCredits({ sessionId: session.id, objectiveId: objective.id, amount: 6 })
    const claim = await agentRepository.recordToolIntent({ id: `${session.id}:new`, sessionId: session.id, objectiveId: objective.id, objectiveRevision: 1,
      callId: 'new', name: 'draft', args: {}, argsHash: 'new', idempotencyKey: `${session.id}:new`, timestamp })
    expect(await agentRepository.startToolCall(session.id, claim.call.callId, { timestamp, workerId: 'new-worker', leaseMs: 120_000 })).toBeUndefined()
    await agentRepository.settleToolCall(session.id, 'receipt-one', { expectedStatus: 'unknown_outcome', status: 'succeeded', timestamp,
      result: { status: 'ok', summary: 'First provider receipt' }, creditSettlement: { objectiveId: objective.id, reserved: 3, spent: 3 } })
    expect((await agentRepository.findObjective(objective.id))?.status).toBe('reconciling')
    const receipts = await Promise.all([1, 2].map(() => agentRepository.settleToolCall(session.id, 'receipt-two', {
      expectedStatus: 'unknown_outcome', status: 'succeeded', timestamp, result: { status: 'ok', summary: 'Final provider receipt' },
      creditSettlement: { objectiveId: objective.id, reserved: 3, spent: 3 },
    })))
    expect(receipts.filter(Boolean)).toHaveLength(1)
    expect(await agentRepository.findSession('acct', session.id)).toMatchObject({ workStatus: 'working', wakePending: true, spentCredits: 6, reservedCredits: 0 })
    expect(await agentRepository.findObjective(objective.id)).toMatchObject({ status: 'active', spentCredits: 6, reservedCredits: 0 })
    const eventKey = `${session.id}:reconciled:${session.id}:receipt-two`
    const claimAt = new Date().toISOString()
    expect(await agentRepository.claimOutboxEvent(eventKey, 'recovery-worker', claimAt, 60_000)).toBeDefined()
    expect(await agentRepository.claimOutboxEvent(eventKey, 'second-worker', claimAt, 60_000)).toBeUndefined()
    expect((await agentRepository.listItems(session.id, 0)).some(item => String(item.payload.text).includes('Final provider receipt'))).toBe(true)
  }, 30_000)

  test('a paused or corrected session fences a stale completion transaction', async () => {
    const paused = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, { agentKey: 'demo', mode: 'task', workGoal: 'Finish the old goal' }, 'en')
    const pausedSession = (await agentRepository.findSession('acct', paused.session.id))!
    const pausedObjective = (await agentRepository.findOpenObjective(paused.session.id))!
    await agentRepository.updateSession(paused.session.id, { paused: true, workStatus: 'paused' })
    await agentRepository.updateObjective(pausedObjective.id, { status: 'paused', stopReason: 'user_paused', controlRevision: pausedObjective.controlRevision + 1 })
    expect(await agentRepository.settleObjective(pausedObjective.id, {
      status: 'completed', stopReason: 'model_finished', expectedRevision: pausedObjective.revision,
      expectedControlRevision: pausedObjective.controlRevision, expectedSessionRevision: pausedSession.revision,
      sessionPatch: { workStatus: 'completed' }, eventKey: `${pausedObjective.id}:stale-complete`, eventKind: 'objective.completed', eventPayload: {},
    })).toBeUndefined()
    expect((await agentRepository.findObjective(pausedObjective.id))?.status).toBe('paused')
    expect((await agentRepository.findSession('acct', paused.session.id))?.paused).toBe(true)

    const corrected = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, { agentKey: 'demo', mode: 'task', workGoal: 'Original goal' }, 'en')
    const correctedSession = (await agentRepository.findSession('acct', corrected.session.id))!
    const correctedObjective = (await agentRepository.findOpenObjective(corrected.session.id))!
    await agentRepository.updateSession(corrected.session.id, { workGoal: 'Revised goal', workStatus: 'working' })
    expect(await agentRepository.settleObjective(correctedObjective.id, {
      status: 'completed', stopReason: 'model_finished', expectedRevision: correctedObjective.revision,
      expectedControlRevision: correctedObjective.controlRevision, expectedSessionRevision: correctedSession.revision,
      sessionPatch: { workStatus: 'completed' }, eventKey: `${correctedObjective.id}:stale-complete`, eventKind: 'objective.completed', eventPayload: {},
    })).toBeUndefined()
    expect((await agentRepository.findObjective(correctedObjective.id))?.status).toBe('active')
    expect((await agentRepository.findSession('acct', corrected.session.id))?.workGoal).toBe('Revised goal')
  }, 30_000)

  test('approval resolution checks the pinned objective under locks and only one concurrent decision wins', async () => {
    const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, { agentKey: 'demo', mode: 'task', workGoal: 'Review this render' }, 'en')
    const objective = (await agentRepository.findOpenObjective(created.session.id))!
    const scope = { objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: objective.controlRevision }
    const { gate } = await agentRepository.insertGate({ id: `gate_${crypto.randomUUID()}`, sessionId: created.session.id, accountId: 'acct', kind: 'approval', tool: 'render', ...scope, payload: { title: 'Render' } })
    const decisions = await Promise.all([1, 2].map(() => agentRepository.resolveGate(gate.id, { status: 'approved', timestamp: new Date().toISOString(), expectedScope: scope })))
    expect(decisions.filter(Boolean)).toHaveLength(1)

    const stale = await agentRepository.insertGate({ id: `gate_${crypto.randomUUID()}`, sessionId: created.session.id, accountId: 'acct', kind: 'approval', tool: 'render', ...scope, payload: { title: 'Old render' } })
    await agentRepository.ensureObjective({ sessionId: created.session.id, accountId: 'acct', goal: 'A different goal' })
    expect(await agentRepository.resolveGate(stale.gate.id, { status: 'approved', timestamp: new Date().toISOString(), expectedScope: scope })).toBeUndefined()
    expect((await agentRepository.findGate(created.session.id, stale.gate.id))?.status).toBe('open')
  }, 30_000)

  test('a tool claim cannot cross an objective correction after its approval', async () => {
    const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, { agentKey: 'demo', mode: 'task', workGoal: 'Render the old goal' }, 'en')
    const objective = (await agentRepository.findOpenObjective(created.session.id))!
    const callId = `call_${crypto.randomUUID()}`
    await agentRepository.recordToolIntent({ id: `intent_${crypto.randomUUID()}`, sessionId: created.session.id, objectiveId: objective.id, objectiveRevision: objective.revision,
      callId, name: 'render', args: {}, argsHash: 'test', idempotencyKey: `${created.session.id}:${callId}`, timestamp: new Date().toISOString() })
    await agentRepository.ensureObjective({ sessionId: created.session.id, accountId: 'acct', goal: 'Changed before execution' })
    expect(await agentRepository.startToolCall(created.session.id, callId, { workerId: 'old-worker', timestamp: new Date().toISOString(), leaseMs: 60_000,
      objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: objective.controlRevision })).toBeUndefined()
    expect((await agentRepository.findToolCall(created.session.id, callId))?.status).toBe('intent')
  }, 30_000)

  test('tool lease renewal and expiry fencing are atomic in PostgreSQL', async () => {
    const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, { agentKey: 'demo', mode: 'task', workGoal: 'Keep the render call alive', budgetCredits: 20 }, 'en')
    const objective = (await agentRepository.findOpenObjective(created.session.id))!
    const callId = `lease_${crypto.randomUUID()}`
    const now = Date.now()
    const iso = (time: number) => new Date(time).toISOString()
    await agentRepository.recordToolIntent({ id: `intent_${crypto.randomUUID()}`, sessionId: created.session.id, objectiveId: objective.id, objectiveRevision: objective.revision,
      callId, name: 'render', args: {}, argsHash: 'lease-test', idempotencyKey: `${created.session.id}:${callId}`, timestamp: iso(now - 10 * 60_000), estimateCredits: 10 })
    const workerId = `worker_${crypto.randomUUID()}`
    expect((await agentRepository.startToolCall(created.session.id, callId, { workerId, timestamp: iso(now), leaseMs: 120_000,
      objectiveId: objective.id, objectiveRevision: objective.revision, controlRevision: objective.controlRevision }))?.claimed).toBe(true)
    expect(await agentRepository.reserveCredits({ sessionId: created.session.id, objectiveId: objective.id, amount: 10 })).toBe(true)
    expect(await agentRepository.renewToolCallLease(created.session.id, callId, { workerId: 'other-worker', timestamp: iso(now + 60_000), leaseMs: 120_000 })).toBe(false)
    expect(await agentRepository.renewToolCallLease(created.session.id, callId, { workerId, timestamp: iso(now + 60_000), leaseMs: 120_000 })).toBe(true)
    expect((await agentRepository.listStaleToolCalls(iso(now + 120_000), iso(now), 20)).some(call => call.callId === callId)).toBe(false)

    const expiredAt = now + 181_000
    expect((await agentRepository.listStaleToolCalls(iso(expiredAt), iso(now + 1), 20)).map(call => call.callId)).toContain(callId)
    expect((await agentRepository.markToolCallUnknown(created.session.id, callId, { timestamp: iso(expiredAt), intentStaleBefore: iso(now + 1) }))?.status).toBe('unknown_outcome')
    expect(await agentRepository.settleToolCall(created.session.id, callId, { workerId, status: 'succeeded', timestamp: iso(expiredAt + 1_000), result: { status: 'ok' } })).toBeUndefined()
    expect((await agentRepository.findToolCall(created.session.id, callId))?.status).toBe('unknown_outcome')
    expect(await agentRepository.findSession('acct', created.session.id)).toMatchObject({ reservedCredits: 10, spentCredits: 0 })
    expect((await agentRepository.listStaleToolCalls(iso(expiredAt + 121_000), iso(expiredAt + 1), 20)).map(call => call.callId)).toContain(callId)
    expect((await agentRepository.settleToolCall(created.session.id, callId, { expectedStatus: 'unknown_outcome', status: 'succeeded', timestamp: iso(expiredAt + 122_000),
      creditSettlement: { objectiveId: objective.id, reserved: 10, spent: 10 }, result: { status: 'ok' } }))?.status).toBe('succeeded')
    expect(await agentRepository.findSession('acct', created.session.id)).toMatchObject({ reservedCredits: 0, spentCredits: 10 })
  }, 30_000)

  test('a task with no plan persists its goal and reaches stalled after one automatic continuation', async () => {
    script.push([{ text: 'I will continue.' }], [{ text: 'I still have no action.' }])
    const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, {
      agentKey: 'demo', mode: 'task', message: { parts: [{ type: 'text', text: 'Finish the clip' }] },
    }, 'en')
    await settled()
    const session = await kernel.sessions.get('acct', created.session.id)
    expect(session).toMatchObject({ status: 'idle', workMode: 'task', workStatus: 'stalled', workGoal: 'Finish the clip', noProgressCount: 2 })
    expect(session.workStopReason).toContain('without making progress')
    expect((await kernel.sessions.list('acct', { limit: 10 })).items.find(item => item.id === session.id)?.workStatus).toBe('stalled')
  }, 30_000)

  test('a scoped answer survives a fresh read; picking a file cannot settle it and a message closes it without an automatic choice', async () => {
    script.push([{ text: 'A draft.', calls: [{ name: 'draft' }] }, { text: 'Missing.', calls: [{ name: 'choose_material' }] }])
    const created = await kernel.sessions.create({ accountId: 'acct', userId: 'user' }, {
      agentKey: 'demo', message: { parts: [{ type: 'text', text: 'New draft' }] },
    }, 'en')
    await settled()
    const id = created.session.id
    const open = async () => (await kernel.sessions.get('acct', id)).gates.find(gate => gate.status === 'open')!
    const first = await open()
    expect(first.payload.options?.[0]?.action).toBe('attach_image')
    await expect(kernel.gates.resolve('acct', 'user', id, first.id, { decision: 'answer', optionId: 'upload' }))
      .rejects.toMatchObject({ code: 'AGENT_GATE_DECISION_INVALID' })
    expect((await open()).id).toBe(first.id)
    script.push([{ text: 'Understood.' }])
    await kernel.gates.resolve('acct', 'user', id, first.id, { decision: 'answer', optionId: 'ignore' })
    await settled()
    const state = async () => (await agentRepository.findSessionById(id))?.workspaces.demo?.state
    expect(await state()).toEqual({ answered: first.id, choice: 'ignore', subject: 'visual-v1' })
    script.push([{ text: 'Another gap.', calls: [{ name: 'choose_material' }] }])
    await kernel.sessions.send('acct', id, { parts: [{ type: 'text', text: 'Another subject' }] }, 'en')
    await settled()
    const second = await open()
    script.push([{ text: 'Read.', calls: [{ name: 'choose_material', args: { reply: true } }] }, { text: 'Done.' }])
    await kernel.sessions.send('acct', id, { parts: [{ type: 'text', text: 'Only ignore that item' }] }, 'en')
    await settled()
    const source = await agentRepository.findLatestUserItem(id)
    expect(await state()).toMatchObject({ answered: first.id, message: source?.refId, response: 'Only ignore that item',
      original: { id: second.id, tool: 'choose_material', subject: 'visual-v1' } })
    expect((await agentRepository.findGate(id, second.id))?.status).toBe('superseded')
    expect(await open()).toBeUndefined()
    expect((await kernel.sessions.get('acct', id)).workspaces.demo).toEqual({ id })
    await expect(kernel.gates.resolve('acct', 'user', id, second.id, { decision: 'answer', optionId: 'ignore' }))
      .rejects.toMatchObject({ code: 'AGENT_GATE_SETTLED' })
  }, 30_000)
})
