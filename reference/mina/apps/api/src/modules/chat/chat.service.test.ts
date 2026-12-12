import { describe, expect, test } from 'bun:test'
import type { StoryDocument } from '@mina/contracts/modules/series/story-document'
import type { ChatEvent, ChatMessagePart } from '@mina/contracts/modules/chat'
import { appendQualityReview } from '../agent/core/runtime/quality-review'
import type { AiCredentialResolver } from '../ai-credentials/credential-resolver'

import type {
  AssistantChatResponder,
  GenerateAssistantMessageInput,
  GenerateAssistantMessageResult,
  StreamAssistantMessageDelta,
} from './assistant-responder'
import { ClassifiedChatAssistantError, toClassification } from './chat-error-classifier'
import { InMemoryChatEventBus } from './chat-event-bus'
import { ChatService } from './chat.service'
import { InMemoryChatLiveStreamStore } from './chat-live-stream-store'
import { BridgedEventBus } from '../../lib/realtime/bridged-event-bus'
import { InMemoryRealtimeHub } from '../../lib/realtime/realtime-bridge'
import { MediaObjectService } from '../media/media-object.service'
import {
  FakeChatRepository,
  FakeMediaObjectRepository,
  FakeObjectStorage,
} from '../../test/doubles'

class FakeAssistantResponder implements AssistantChatResponder {
  calls: GenerateAssistantMessageInput[] = []
  deltas = ['Assistant ', 'reply ', 'from fake AI.']

  isEnabled(): boolean {
    return true
  }

  async streamAssistantMessage(
    input: GenerateAssistantMessageInput,
    onDelta: (delta: StreamAssistantMessageDelta) => void | Promise<void>,
  ): Promise<GenerateAssistantMessageResult> {
    this.calls.push(input)
    let text = ''
    for (const delta of this.deltas) {
      text += delta
      await onDelta({ delta, text })
    }
    return {
      parts: [{ type: 'text', text: text.trim() } satisfies ChatMessagePart],
      status: 'sent',
    }
  }
}

class StepPublishingAssistantResponder implements AssistantChatResponder {
  calls: GenerateAssistantMessageInput[] = []

  isEnabled(): boolean {
    return true
  }

  async streamAssistantMessage(
    input: GenerateAssistantMessageInput,
    onDelta: (delta: StreamAssistantMessageDelta) => void | Promise<void>,
  ): Promise<GenerateAssistantMessageResult> {
    this.calls.push(input)
    input.publishStep?.({
      data: { chainKey: 'assets.extract', concurrency: 4, index: 1, total: 2 },
      kind: 'llm',
      status: 'start',
      stepId: 'asset.1.prompt.generate',
    })
    input.publishStep?.({
      data: { chainKey: 'assets.extract', concurrency: 4, index: 1, total: 2 },
      kind: 'llm',
      preview: '{"prompt":"partial"}',
      status: 'delta',
      stepId: 'asset.1.prompt.generate',
    })
    input.publishStep?.({
      data: { chainKey: 'assets.extract', concurrency: 4, index: 1, total: 2 },
      kind: 'llm',
      status: 'complete',
      stepId: 'asset.1.prompt.generate',
    })
    input.publishStep?.({
      data: { chainKey: 'assets.extract', planned: 1 },
      kind: 'persist',
      status: 'complete',
      stepId: 'plan.persist',
    })
    const text = 'Step publishing response.'
    await onDelta({ delta: text, text })
    return {
      parts: [{ type: 'text', text }],
      status: 'sent',
    }
  }
}

class DeferredAssistantResponder implements AssistantChatResponder {
  calls: GenerateAssistantMessageInput[] = []
  readonly #resolvers: Array<() => void> = []

  get pendingCount(): number {
    return this.#resolvers.length
  }

  isEnabled(): boolean {
    return true
  }

  async streamAssistantMessage(
    input: GenerateAssistantMessageInput,
    onDelta: (delta: StreamAssistantMessageDelta) => void | Promise<void>,
  ): Promise<GenerateAssistantMessageResult> {
    this.calls.push(input)
    const responseIndex = this.calls.length
    await new Promise<void>((resolve) => {
      this.#resolvers.push(resolve)
    })
    const text = `Assistant reply ${responseIndex}.`
    await onDelta({ delta: text, text })
    return {
      parts: [{ type: 'text', text } satisfies ChatMessagePart],
      status: 'sent',
    }
  }

  releaseNext(): void {
    const resolve = this.#resolvers.shift()
    if (!resolve) {
      throw new Error('No pending assistant response to release.')
    }
    resolve()
  }
}

class ThrowingAssistantResponder implements AssistantChatResponder {
  calls: GenerateAssistantMessageInput[] = []

  isEnabled(): boolean {
    return true
  }

  async streamAssistantMessage(
    input: GenerateAssistantMessageInput,
    _onDelta: (delta: StreamAssistantMessageDelta) => void | Promise<void>,
  ): Promise<GenerateAssistantMessageResult> {
    this.calls.push(input)
    throw new Error('Unexpected assistant transport failure.')
  }
}

class PartialThrowingAssistantResponder implements AssistantChatResponder {
  isEnabled(): boolean {
    return true
  }

  async streamAssistantMessage(
    _input: GenerateAssistantMessageInput,
    onDelta: (delta: StreamAssistantMessageDelta) => void | Promise<void>,
  ): Promise<GenerateAssistantMessageResult> {
    await onDelta({ delta: 'sensitive partial output', text: 'sensitive partial output' })
    throw new Error('sensitive upstream response body')
  }
}

class BillingFailureAfterDeltaResponder implements AssistantChatResponder {
  isEnabled(): boolean {
    return true
  }

  async streamAssistantMessage(
    _input: GenerateAssistantMessageInput,
    onDelta: (delta: StreamAssistantMessageDelta) => void | Promise<void>,
  ): Promise<GenerateAssistantMessageResult> {
    const text = 'Unbilled assistant response.'
    await onDelta({ delta: text, text })
    throw new ClassifiedChatAssistantError(toClassification(
      'AI_BILLING_FAILED',
      'Insufficient account credits.',
    ))
  }
}

class FailingCompleteAssistantMessageRepository extends FakeChatRepository {
  completeCalls = 0

  override async completeAssistantMessage(
    input: Parameters<FakeChatRepository['completeAssistantMessage']>[0],
  ): ReturnType<FakeChatRepository['completeAssistantMessage']> {
    this.completeCalls += 1
    throw new Error(`simulated complete failure for ${input.id}`)
  }
}

class FlakyAssistantResponder implements AssistantChatResponder {
  calls: GenerateAssistantMessageInput[] = []
  failuresRemaining: number

  constructor(failures: number) {
    this.failuresRemaining = failures
  }

  isEnabled(): boolean {
    return true
  }

  async streamAssistantMessage(
    input: GenerateAssistantMessageInput,
    onDelta: (delta: StreamAssistantMessageDelta) => void | Promise<void>,
  ): Promise<GenerateAssistantMessageResult> {
    this.calls.push(input)
    if (this.failuresRemaining > 0) {
      this.failuresRemaining -= 1
      throw new Error('fetch failed')
    }
    const text = `Recovered assistant response ${this.calls.length}.`
    await onDelta({ delta: text, text })
    return {
      parts: [{ type: 'text', text } satisfies ChatMessagePart],
      status: 'sent',
    }
  }
}

class UnconfiguredAssistantResponder implements AssistantChatResponder {
  isEnabled(): boolean {
    return false
  }

  async streamAssistantMessage(): Promise<GenerateAssistantMessageResult> {
    throw new ClassifiedChatAssistantError(toClassification(
      'AI_NOT_CONFIGURED',
      'AI is not configured for this Mina instance.',
    ))
  }
}


const waitFor = async (predicate: () => boolean | Promise<boolean>): Promise<void> => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await predicate()) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('Condition was not met.')
}

const createChatServiceHarness = () => {
  const repository = new FakeChatRepository()
  const mediaObjectService = new MediaObjectService(
    new FakeMediaObjectRepository(),
    new FakeObjectStorage(),
    {
      fetch: async () => {
        throw new Error('fetcher not configured')
      },
    },
  )
  return {
    repository,
    service: new ChatService(
      repository,
      mediaObjectService,
      new InMemoryChatEventBus(),
    ),
  }
}

describe('ChatService task quality review', () => {
  test('the run remains active until review settles and commits the result together with its report', async () => {
    const gate = Promise.withResolvers<void>()
    const { repository } = createChatServiceHarness()
    let reviewStarted = false
    let runId = ''
    const responder: AssistantChatResponder = {
      isEnabled: () => true,
      streamAssistantMessage: async (input, onDelta) => {
        runId = input.run!.id
        await onDelta({ delta: '抽取完成。', text: '抽取完成。' })
        return appendQualityReview({ qualityReview: { settings: () => ({ enabled: true, firstOutputTimeoutMs: 90_000,
          idleTimeoutMs: 30_000, totalTimeoutMs: 180_000 }) }, timeoutMs: 120_000,
          modelFactory: { createModel: () => undefined, isConfigured: () => true, providerName: () => 'test' },
          llmTrace: { record: async () => {} },
        }, input, { status: 'sent', parts: [{ type: 'text', text: '抽取完成。' }] }, {
          subject: 'assets', scope: 'full', targets: [{ id: 'char_1', label: '陈尘', text: '陈尘' }],
          references: [{ id: 'script', label: '剧本', text: '陈尘走进考场。' }],
        }, async (_deps, reviewInput) => {
          expect(reviewInput.run?.id).toBe(runId)
          expect((await repository.findAssistantRun({ accountId: input.accountId, runId }))?.status).toBe('running')
          reviewInput.publishStep?.({ stepId: 'quality.review', kind: 'llm', status: 'start' })
          reviewStarted = true
          await gate.promise
          await reviewInput.control?.assertActive()
          reviewInput.publishStep?.({ stepId: 'quality.review', kind: 'llm', status: 'complete' })
          return JSON.stringify({ summary: '没有发现问题。', findings: [] })
        })
      },
    }
    const media = new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('unused') } })
    const service = new ChatService(repository, media, new InMemoryChatEventBus(), responder)
    const thread = await service.createThread('account_1', {})
    await service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: '抽取资产' }] })
    const reply = async () => (await service.listMessages('account_1', thread.id, { limit: 10 })).items.find(message => message.role === 'assistant')
    await waitFor(() => reviewStarted)
    const activeRun = await repository.findAssistantRun({ accountId: 'account_1', runId })
    // The task must have room beyond a single slow call and its inline review.
    expect(Date.parse(activeRun!.deadlineAt!) - Date.parse(activeRun!.startedAt!)).toBe(3_600_000)
    expect((await reply())?.status).toBe('streaming')
    expect((await repository.findAssistantRun({ accountId: 'account_1', runId }))?.status).toBe('running')
    gate.resolve()
    await waitFor(async () => (await reply())?.status === 'sent')
    const settled = (await reply())?.parts.find(part => part.type === 'quality_review')
    expect(settled).toMatchObject({ status: 'completed', summary: '没有发现问题。' })
    expect(settled).not.toHaveProperty('deadlineAt')
    expect((await repository.findAssistantRun({ accountId: 'account_1', runId }))?.status).toBe('succeeded')
    expect((await reply())?.parts[0]).toEqual({ type: 'text', text: '抽取完成。' })
    service.stop()
  })
})

describe('ChatService assistant responses', () => {
  test('shutdown finishes the current reply and leaves the next message for a new service', async () => {
    const repository = new FakeChatRepository(), responder = new DeferredAssistantResponder()
    const media = new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('unused') } })
    const service = new ChatService(repository, media, new InMemoryChatEventBus(), responder)
    const thread = await service.createThread('account_1', {})
    await service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: 'First' }] })
    await waitFor(() => responder.pendingCount === 1)
    await service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: 'Second' }] })
    service.stop()
    responder.releaseNext()
    await service.drain()
    expect(responder.calls).toHaveLength(1)
    expect(await service.reconcileAssistantRuns()).toBe(0)
    expect(service.getExecutionState()).toEqual({ accepting: false, pending: 0, retryTimers: 0 })
    const restartedResponder = new FakeAssistantResponder()
    const restarted = new ChatService(repository, media, new InMemoryChatEventBus(), restartedResponder)
    await restarted.reconcileAssistantRuns()
    await restarted.drain()
    expect(restartedResponder.calls).toHaveLength(1)
    const messages = (await service.listMessages('account_1', thread.id, { limit: 10 })).items
    expect(messages.filter(message => message.role === 'assistant').map(message => message.status)).toEqual(['sent', 'sent'])
    restarted.stop()
  })

  test('forced shutdown observes an ignored abort and does not automatically repeat the paid call', async () => {
    const repository = new FakeChatRepository(), responder = new DeferredAssistantResponder()
    const media = new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('unused') } })
    const service = new ChatService(repository, media, new InMemoryChatEventBus(), responder, { assistantRetryBaseMs: 1 })
    const thread = await service.createThread('account_1', {})
    await service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: 'First' }] })
    await waitFor(() => responder.pendingCount === 1)
    service.abort()
    let drained = false
    const drain = service.drain().then(() => { drained = true })
    await waitFor(async () => (await service.listMessages('account_1', thread.id, { limit: 10 })).items.some(message => message.role === 'assistant' && message.status === 'failed'))
    expect(drained).toBe(false)
    responder.releaseNext()
    await drain
    const restarted = new ChatService(repository, media, new InMemoryChatEventBus(), responder)
    await restarted.reconcileAssistantRuns()
    await restarted.drain()
    expect(responder.calls).toHaveLength(1)
    expect(service.getExecutionState().retryTimers).toBe(0)
    restarted.stop()
  })

  test('shutdown waits for a preview write that was already sent when the response was aborted', async () => {
    const repository = new FakeChatRepository()
    const media = new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('unused') } })
    const entered = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>()
    const write = repository.recordRunStep.bind(repository)
    repository.recordRunStep = async input => { entered.resolve(); await finish.promise; return write(input) }
    const service = new ChatService(repository, media, new InMemoryChatEventBus(), new StepPublishingAssistantResponder())
    const thread = await service.createThread('account_1', {})
    await service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: 'Write' }] })
    await entered.promise
    service.abort()
    let drained = false
    const drain = service.drain().then(() => { drained = true })
    try {
      await waitFor(async () => (await service.listMessages('account_1', thread.id, { limit: 10 })).items.some(message => message.status === 'failed'))
      expect(drained).toBe(false)
    } finally { finish.resolve(); await drain }
    expect(service.getExecutionState().pending).toBe(0)
  })

  for (const [text, expectedChain] of [
    ['改写第一镜，增加人物的反应。', 'production.storyboard_to_video'],
    ['改写第二镜的视频提示词。', 'production.storyboard_to_video'],
    ['第三镜不好', 'production.storyboard_to_video'],
  ] as const) test(`episode chat persists the intended chain for: ${text}`, async () => {
    const repository = new FakeChatRepository(), responder = new FakeAssistantResponder()
    const media = new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('unused') } })
    const service = new ChatService(repository, media, new InMemoryChatEventBus(), responder, {
      documentSink: {
        findCurrentDocument: async () => undefined,
        resolveThreadScope: async () => ({ type: 'project', id: 'project_1' }),
        validateTargetForRun: async () => {},
        saveFromRun: async () => { throw new Error('No document should be written by the fake responder') },
      },
    })
    const thread = await service.createThread('account_1', { purpose: 'episode', workflowId: 'workflow_1' })
    await service.createMessage('account_1', 'user_1', thread.id, {
      chainKey: 'production.storyboard_to_video',
      documentTarget: { docType: 'storyboard', episodeId: 'ep_1' },
      runIntent: { mode: 'revise' },
      parts: [{ type: 'text', text }],
    })
    await waitFor(() => responder.calls.length === 1)
    expect(responder.calls[0]?.run).toMatchObject({ chainKey: expectedChain, documentTarget: { docType: 'storyboard', episodeId: 'ep_1' }, runIntent: { mode: 'revise' } })
    await waitFor(async () => (await service.listMessages('account_1', thread.id, { limit: 10 })).items[1]?.status === 'sent')
  })

  test('a shot the canvas kept back at landing leaves the landed list and is named as not generated', async () => {
    const item = (index: number, shotId: string) => ({ key: `shot-${index}`, identity: { kind: 'shot' as const, documentId: 'doc', shotId }, title: `Shot ${index}`,
      status: 'planned' as const, edges: [], report: { adjustments: [], blockedRefs: [], issues: [] },
      nodes: [{ key: `video-${index}`, nodeType: 'video_generation' as const, title: `Shot ${index}`, prompt: 'Prompt', promptMentions: [], mediaSlots: [],
        taskDraft: { kind: 'video_generation' as const, provider: 'dev', model: 'dev-video', params: { durationSeconds: 5 }, prompt: 'Prompt' } }] })
    const content = '#shot 1 [sh_0001]\nduration: 5s\n---\nFirst.\n\n#shot 2 [sh_0002]\nduration: 5s\n---\nSecond.'
    const repository = new FakeChatRepository(), responder = new FakeAssistantResponder()
    responder.streamAssistantMessage = async () => ({ status: 'sent', parts: [{ type: 'document', protocol: 'storyboard', text: content,
      videoSync: { documentId: 'doc', workflowId: 'workflow_1', baseVersion: 1, planId: 'plan', perShot: true, items: [item(1, 'sh_0001'), item(2, 'sh_0002')],
        expectedBindings: [{ shotId: 'sh_0001' }, { shotId: 'sh_0002', nodeId: 'video-2', fingerprint: 'read-before-generation' }] } }] })
    const media = new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('unused') } })
    const document = { id: 'doc', content, version: 1 } as StoryDocument
    const service = new ChatService(repository, media, new InMemoryChatEventBus(), responder, {
      documentSink: {
        findCurrentDocument: async () => document,
        resolveThreadScope: async () => ({ type: 'project', id: 'project_1' }),
        validateTargetForRun: async () => {},
        saveFromRun: async () => ({ kind: 'committed', document, fromVersion: 1, toVersion: 1, skippedShotIds: ['sh_0002'] }),
      },
    })
    const thread = await service.createThread('account_1', { purpose: 'episode', workflowId: 'workflow_1' })
    await service.createMessage('account_1', 'user_1', thread.id, { chainKey: 'production.storyboard_to_video',
      documentTarget: { docType: 'storyboard', episodeId: 'ep_1' }, runIntent: { mode: 'generate' }, parts: [{ type: 'text', text: '把当前分镜表编译成视频节点。' }] })
    await waitFor(async () => (await service.listMessages('account_1', thread.id, { limit: 10 })).items[1]?.status === 'sent')
    const part = (await service.listMessages('account_1', thread.id, { limit: 10 })).items[1]!.parts.find(part => part.type === 'document')!
    expect(part.videoSync?.items.map(item => item.key)).toEqual(['shot-1'])
    expect(part.videoSync?.expectedBindings).toEqual([{ shotId: 'sh_0001' }])
    expect(part.videoFailures).toEqual([{ shot: 2, shotId: 'sh_0002', repairAttempts: 0, reason: expect.any(String), messageKey: 'chat_video_shot_canvas_changed' }])
    // The work log records the same thing on the step that landed the result.
    await waitFor(async () => (await service.listMessages('account_1', thread.id, { limit: 10 })).items[1]?.runTimeline?.steps.some(step => step.stepId === 'document.persist' && step.state === 'complete') === true)
    const persist = (await service.listMessages('account_1', thread.id, { limit: 10 })).items[1]!.runTimeline!.steps.find(step => step.stepId === 'document.persist')
    expect(persist?.data).toMatchObject({ skippedShots: 1 })
  })

  test('a complete response survives service recreation and a manual save retry without calling AI again', async () => {
    const repository = new FakeChatRepository(), assistant = new FakeAssistantResponder()
    const complete = repository.completeAssistantMessage.bind(repository)
    let canSave = false
    repository.completeAssistantMessage = async input => {
      if (!canSave) throw new Error('message database unavailable')
      return complete(input)
    }
    const media = new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('unused') } })
    const options = { assistantRunMaxAttempts: 1 }
    const first = new ChatService(repository, media, new InMemoryChatEventBus(), assistant, options)
    const thread = await first.createThread('account_1', { title: 'Recover saved generation' })
    await first.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: 'Original request' }] })
    await waitFor(async () => (await first.listMessages('account_1', thread.id, { limit: 10 })).items[1]?.status === 'failed')
    const message = (await first.listMessages('account_1', thread.id, { limit: 10 })).items[1]!
    expect((await repository.findAssistantRun({ accountId: 'account_1', messageId: message.id }))?.generatedResponse)
      .toMatchObject({ status: 'sent', parts: [{ type: 'text', text: 'Assistant reply from fake AI.' }] })
    canSave = true
    const nextAssistant = new FakeAssistantResponder()
    const restarted = new ChatService(repository, media, new InMemoryChatEventBus(), nextAssistant, options)
    await restarted.retryAssistantMessage('account_1', thread.id, message.id)
    await waitFor(async () => (await restarted.getMessage('account_1', thread.id, message.id)).status === 'sent')
    expect(assistant.calls).toHaveLength(1)
    expect(nextAssistant.calls).toHaveLength(0)
    expect((await restarted.getMessage('account_1', thread.id, message.id)).parts).toEqual([{ type: 'text', text: 'Assistant reply from fake AI.' }])
  })
  test('local breakdown does not require an LLM credential or billable credit', async () => {
    const repository = new FakeChatRepository(), responder = new FakeAssistantResponder()
    const service = new ChatService(repository, new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), {
      fetch: async () => { throw new Error('unused') },
    }), new InMemoryChatEventBus(), responder, {
      credentialResolver: { resolveActive: async () => { throw new Error('No LLM credential') } } as unknown as AiCredentialResolver,
    })
    const thread = await service.createThread('account_1', { title: 'Local breakdown' })
    await service.createMessage('account_1', 'user_1', thread.id, { chainKey: 'writing.episode_breakdown', parts: [{ type: 'text', text: 'Create episodes' }] })
    await waitFor(() => responder.calls.length === 1)
    expect(responder.calls[0]?.run?.credentialSource).toBe('system')
  })
  test('atomically ensures a node-form thread while explicit new conversations remain available', async () => {
    const { service } = createChatServiceHarness()
    const scope = { ensure: true, nodeId: 'node_1', purpose: 'node_form' as const, workflowId: 'workflow_1' }
    const first = await service.createThread('account_1', scope, 'user_1')
    const ensuredAgain = await service.createThread('account_1', scope, 'user_2')
    const explicitNew = await service.createThread('account_1', {
      nodeId: 'node_1', purpose: 'node_form', workflowId: 'workflow_1',
    }, 'user_1')

    expect(ensuredAgain.id).toBe(first.id)
    expect(explicitNew.id === first.id).toBe(false)
  })

  test('durably carries a server-hashed node form snapshot into the assistant run', async () => {
    const repository = new FakeChatRepository()
    const responder = new FakeAssistantResponder()
    const service = new ChatService(
      repository,
      new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), {
        fetch: async () => { throw new Error('fetcher not configured') },
      }),
      new InMemoryChatEventBus(),
      responder,
    )
    const thread = await service.createThread('account_1', {
      nodeId: 'node_1', purpose: 'node_form', workflowId: 'workflow_1',
    }, 'user_1')
    await service.createMessage('account_1', 'user_1', thread.id, {
      chainKey: 'production.node_form_revise',
      formTarget: {
        baseHash: 'untrusted',
        kind: 'image_generation',
        mediaSlots: [],
        model: 'dev-image',
        nodeId: 'node_1',
        params: { count: 1, size: '1024x1024' },
        prompt: 'current prompt',
        provider: 'dev',
        workflowId: 'workflow_1',
      },
      parts: [{ type: 'text', text: 'Make it more cinematic.' }],
    })
    await waitFor(() => responder.calls.length === 1)
    expect(responder.calls[0]?.run?.formTarget?.baseHash.startsWith('nfs_')).toBe(true)
    expect(responder.calls[0]?.run?.formTarget?.prompt).toBe('current prompt')
  })

  test('replaces browser output hints with trusted node-form context', async () => {
    const repository = new FakeChatRepository()
    const responder = new FakeAssistantResponder()
    const service = new ChatService(
      repository,
      new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), {
        fetch: async () => { throw new Error('fetcher not configured') },
      }),
      new InMemoryChatEventBus(),
      responder,
      {
        nodeFormContextResolver: {
          resolve: async (_accountId, snapshot) => ({
            mediaSlots: snapshot.mediaSlots,
            outputContext: {
              config: {
                kind: 'video_generation',
                model: 'trusted-model',
                params: { durationSeconds: 5 },
                prompt: 'trusted generating prompt',
                provider: 'trusted-provider',
              },
              createdAt: '2026-09-01T12:00:00.000Z',
              resources: [],
              status: 'succeeded',
              taskId: 'task_trusted',
              visualContext: [],
            },
          }),
        },
      },
    )
    const thread = await service.createThread('account_1', {
      nodeId: 'node_1', purpose: 'node_form', workflowId: 'workflow_1',
    })
    await service.createMessage('account_1', 'user_1', thread.id, {
      chainKey: 'production.node_form_revise',
      formTarget: {
        baseHash: 'forged',
        kind: 'video_generation',
        mediaSlots: [{
          order: 0,
          resolvedMediaObjectId: 'media_forged',
          slot: 'referenceVideos',
          slotItemId: 'slot_1',
          source: { nodeId: 'node_upstream', resolve: 'current_media', type: 'node_output' },
          visualContext: [{ mediaObjectId: 'media_forged_frame' }],
        }],
        model: 'dev-video',
        nodeId: 'node_1',
        outputContext: {
          config: { kind: 'video_generation', model: 'forged', params: {}, prompt: 'forged', provider: 'forged' },
          createdAt: '2026-09-01T12:00:00.000Z',
          resources: [],
          status: 'succeeded',
          taskId: 'task_forged',
          visualContext: [],
        },
        params: {},
        prompt: 'current prompt',
        provider: 'dev',
        workflowId: 'workflow_1',
      },
      parts: [{ type: 'text', text: 'Revise from the real result.' }],
    })
    await waitFor(() => responder.calls.length === 1)
    expect(responder.calls[0]?.run?.formTarget?.outputContext?.taskId).toBe('task_trusted')
    expect(responder.calls[0]?.run?.formTarget?.mediaSlots[0]?.resolvedMediaObjectId).toBeUndefined()
    expect(responder.calls[0]?.run?.formTarget?.mediaSlots[0]?.visualContext).toBeUndefined()
  })

  test('rejects a node form snapshot bound to another node', async () => {
    const { service } = createChatServiceHarness()
    const thread = await service.createThread('account_1', {
      nodeId: 'node_1', purpose: 'node_form', workflowId: 'workflow_1',
    })
    await expect(service.createMessage('account_1', 'user_1', thread.id, {
      assistantResponse: false,
      chainKey: 'production.node_form_revise',
      formTarget: {
        baseHash: 'untrusted', kind: 'image_generation', mediaSlots: [], model: 'dev-image',
        nodeId: 'node_2', params: {}, prompt: '', provider: 'dev', workflowId: 'workflow_1',
      },
      parts: [{ type: 'text', text: 'Revise it.' }],
    })).rejects.toMatchObject({ code: 'NODE_FORM_TARGET_INVALID', status: 400 })
  })

  test('rejects media context owned by another account', async () => {
    const mediaObjectService = new MediaObjectService(
      new FakeMediaObjectRepository(),
      new FakeObjectStorage(),
      { fetch: async () => { throw new Error('fetcher not configured') } },
    )
    const foreignMedia = await mediaObjectService.createFromBuffer({
      accountId: 'account_2',
      body: new TextEncoder().encode('foreign image'),
      kind: 'image',
      mimeType: 'image/png',
      origin: 'user_upload',
      purpose: 'workflow_slot',
      retention: 'project_scoped',
    })
    const service = new ChatService(
      new FakeChatRepository(),
      mediaObjectService,
      new InMemoryChatEventBus(),
    )
    const thread = await service.createThread('account_1', {
      nodeId: 'node_1', purpose: 'node_form', workflowId: 'workflow_1',
    })

    await expect(service.createMessage('account_1', 'user_1', thread.id, {
      assistantResponse: false,
      chainKey: 'production.node_form_revise',
      formTarget: {
        baseHash: 'untrusted',
        kind: 'image_generation',
        mediaSlots: [{
          order: 0,
          slot: 'referenceImages',
          slotItemId: 'slot_1',
          source: { mediaObjectId: foreignMedia.id, type: 'media_object' },
        }],
        model: 'dev-image',
        nodeId: 'node_1',
        params: {},
        prompt: '',
        provider: 'dev',
        workflowId: 'workflow_1',
      },
      parts: [{ type: 'text', text: 'Use this reference.' }],
    })).rejects.toMatchObject({ code: 'MEDIA_OBJECT_NOT_FOUND', status: 404 })
  })

  test('rejects malformed thread cursors instead of repeating the first page', async () => {
    const { service } = createChatServiceHarness()

    await expect(service.listThreads('account_1', { cursor: 'not-a-cursor', limit: 2 }))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED', status: 400 })
  })

  test('rejects message cursors that are not in the requested thread', async () => {
    const { service } = createChatServiceHarness()
    const firstThread = await service.createThread('account_1', { title: 'First' })
    const secondThread = await service.createThread('account_1', { title: 'Second' })
    const firstMessage = await service.createMessage('account_1', 'user_1', firstThread.id, {
      assistantResponse: false,
      parts: [{ type: 'text', text: 'First thread message.' }],
    })

    await expect(service.listMessages('account_1', secondThread.id, {
      cursor: firstMessage.id,
      limit: 2,
    })).rejects.toMatchObject({ code: 'VALIDATION_FAILED', status: 400 })
  })

  test('stores an assistant message after creating a user message', async () => {
    const repository = new FakeChatRepository()
    const mediaObjectService = new MediaObjectService(
      new FakeMediaObjectRepository(),
      new FakeObjectStorage(),
      {
        fetch: async () => {
          throw new Error('fetcher not configured')
        },
      },
    )
    const eventBus = new InMemoryChatEventBus()
    const events: ChatEvent[] = []
    const assistant = new FakeAssistantResponder()
    const service = new ChatService(
      repository,
      mediaObjectService,
      eventBus,
      assistant,
    )
    const thread = await service.createThread('account_1', { title: 'AI chat' })
    const unsubscribeThread = eventBus.subscribe(thread.id, (event) => {
      events.push(event)
    })

    try {
      await service.createMessage('account_1', 'user_1', thread.id, {
        assistantResponse: true,
        parts: [{ type: 'text', text: 'Hello Mina.' }],
      })

      await waitFor(() => assistant.calls.length === 1)
      await waitFor(async () => {
        const messages = await service.listMessages('account_1', thread.id, { limit: 10 })
        return messages.items.length === 2 && messages.items[1]?.status === 'sent'
      })
      const messages = await service.listMessages('account_1', thread.id, { limit: 10 })
      expect(messages.items.map((message) => message.role)).toEqual(['user', 'assistant'])
      expect(messages.items[1]?.parts).toEqual([{ type: 'text', text: 'Assistant reply from fake AI.' }])

      const assistantCreated = events.find(
        (event) => event.type === 'chat.message.created' && event.message.role === 'assistant',
      )
      expect(assistantCreated).toMatchObject({
        type: 'chat.message.created',
        message: {
          parts: [{ type: 'text', text: '' }],
          role: 'assistant',
          status: 'streaming',
        },
      })
      const deltas = events.filter((event) => event.type === 'chat.message.delta')
      expect(deltas.length).toBeGreaterThan(0)
      expect(deltas.map((event) => event.delta).join('')).toBe('Assistant reply from fake AI.')
      expect(deltas.map((event) => event.sequence)).toEqual(deltas.map((_event, index) => index + 1))
      expect(deltas.at(-1)).toMatchObject({
        protocol: 2,
        attempt: 1,
      })
      expect(deltas.every(event => !('text' in event))).toBe(true)
      expect(deltas[0]?.offset).toBe(0)
      const assistantUpdated = events.find((event) => event.type === 'chat.message.updated')
      expect(assistantUpdated).toMatchObject({
        type: 'chat.message.updated',
        message: {
          parts: [{ type: 'text', text: 'Assistant reply from fake AI.' }],
          role: 'assistant',
          status: 'sent',
        },
      })
    } finally {
      unsubscribeThread()
    }
  })

  test('records the paying pool on the durable assistant run, not one key from it', async () => {
    const repository = new FakeChatRepository()
    const responder = new FakeAssistantResponder()
    const credentialResolver = {
      async resolveActive() {
        return { source: 'user' as const, billingMode: 'byok' as const, members: [] }
      },
    } as unknown as AiCredentialResolver
    const service = new ChatService(
      repository,
      new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), {
        fetch: async () => { throw new Error('fetcher not configured') },
      }),
      new InMemoryChatEventBus(),
      responder,
      { credentialResolver },
    )
    const thread = await service.createThread('account_1', { title: 'Pinned LLM' })

    await service.createMessage('account_1', 'user_1', thread.id, {
      parts: [{ type: 'text', text: 'Use my model.' }],
    })
    await waitFor(() => responder.calls.length === 1)

    expect(responder.calls[0]?.run).toMatchObject({ credentialSource: 'user' })
    // Each model call picks a connection from the pool; the run does not pin one.
    expect(responder.calls[0]?.run?.credentialVersionId).toBeUndefined()
  })

  test('does not retain partial output after a BYOK assistant failure', async () => {
    const repository = new FakeChatRepository()
    const credentialResolver = {
      async resolveActive() {
        return {
          source: 'user' as const,
          billingMode: 'byok' as const,
          accountId: 'account_1',
          credentialId: 'credential_1',
          credentialVersionId: 'credential_version_1',
          capability: 'llm' as const,
          provider: 'openai_compatible' as const,
          apiKey: 'secret-key',
          baseUrl: 'https://models.example.com/v1',
          providerConfig: {
            provider: 'openai_compatible' as const,
            capability: 'llm' as const,
            baseUrl: 'https://models.example.com/v1',
            mainModel: 'writer-main',
            supportsStructuredOutputs: true,
          },
        }
      },
    } as unknown as AiCredentialResolver
    const service = new ChatService(
      repository,
      new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), {
        fetch: async () => { throw new Error('fetcher not configured') },
      }),
      new InMemoryChatEventBus(),
      new PartialThrowingAssistantResponder(),
      { assistantRunMaxAttempts: 1, credentialResolver },
    )
    const thread = await service.createThread('account_1', { title: 'Secret-safe failure' })

    await service.createMessage('account_1', 'user_1', thread.id, {
      parts: [{ type: 'text', text: 'Use my model.' }],
    })
    await waitFor(async () =>
      (await service.listMessages('account_1', thread.id, { limit: 10 })).items[1]?.status === 'failed')

    const messages = await service.listMessages('account_1', thread.id, { limit: 10 })
    expect(JSON.stringify(messages.items[1])).not.toContain('sensitive')
    expect(messages.items[1]?.parts).toHaveLength(1)
    expect(messages.items[1]?.parts[0]?.type).toBe('error')
  })

  test('persists assistant run steps and returns them with message history', async () => {
    const repository = new FakeChatRepository()
    const mediaObjectService = new MediaObjectService(
      new FakeMediaObjectRepository(),
      new FakeObjectStorage(),
      {
        fetch: async () => {
          throw new Error('fetcher not configured')
        },
      },
    )
    const eventBus = new InMemoryChatEventBus()
    const events: ChatEvent[] = []
    const assistant = new StepPublishingAssistantResponder()
    const service = new ChatService(
      repository,
      mediaObjectService,
      eventBus,
      assistant,
    )
    const thread = await service.createThread('account_1', { title: 'Step chat' })
    const unsubscribeThread = eventBus.subscribe(thread.id, (event) => {
      events.push(event)
    })

    try {
      await service.createMessage('account_1', 'user_1', thread.id, {
        assistantResponse: true,
        parts: [{ type: 'text', text: 'Publish steps.' }],
      })

      await waitFor(async () => {
        const messages = await service.listMessages('account_1', thread.id, { limit: 10 })
        return messages.items[1]?.status === 'sent' && (messages.items[1]?.runTimeline?.steps.length ?? 0) === 2
      })
      const messages = await service.listMessages('account_1', thread.id, { limit: 10 })
      const timeline = messages.items[1]?.runTimeline
      expect(timeline).toMatchObject({
        messageId: messages.items[1]?.id,
        steps: [
          {
            data: { chainKey: 'assets.extract', concurrency: 4, index: 1, total: 2 },
            eventSequence: 3,
            kind: 'llm',
            preview: '{"prompt":"partial"}',
            sequence: 1,
            state: 'complete',
            stepId: 'asset.1.prompt.generate',
          },
          {
            data: { chainKey: 'assets.extract', planned: 1 },
            eventSequence: 4,
            kind: 'persist',
            sequence: 4,
            state: 'complete',
            stepId: 'plan.persist',
          },
        ],
        threadId: thread.id,
      })
      expect(timeline?.steps).toHaveLength(2)
      expect(events.filter((event) => event.type === 'chat.run.step').map((event) => event.sequence)).toEqual([1, 2, 3, 4])
    } finally {
      unsubscribeThread()
    }
  })

  test('serializes queued assistant runs and keeps turn context ordered', async () => {
    const repository = new FakeChatRepository()
    const mediaObjectService = new MediaObjectService(
      new FakeMediaObjectRepository(),
      new FakeObjectStorage(),
      {
        fetch: async () => {
          throw new Error('fetcher not configured')
        },
      },
    )
    const eventBus = new InMemoryChatEventBus()
    const assistant = new DeferredAssistantResponder()
    const service = new ChatService(
      repository,
      mediaObjectService,
      eventBus,
      assistant,
    )
    const thread = await service.createThread('account_1', { title: 'Queued chat' })

    await service.createMessage('account_1', 'user_1', thread.id, {
      parts: [{ type: 'text', text: 'First turn.' }],
    })
    await waitFor(() => assistant.calls.length === 1 && assistant.pendingCount === 1)

    await service.createMessage('account_1', 'user_1', thread.id, {
      parts: [{ type: 'text', text: 'Second turn.' }],
    })
    expect(assistant.calls).toHaveLength(1)
    let messages = await service.listMessages('account_1', thread.id, { limit: 10 })
    expect(messages.items.map((message) => [message.role, message.status])).toEqual([
      ['user', 'sent'],
      ['assistant', 'streaming'],
      ['user', 'sent'],
      ['assistant', 'streaming'],
    ])

    assistant.releaseNext()
    await waitFor(() => assistant.calls.length === 2 && assistant.pendingCount === 1)
    expect(assistant.calls[1]?.history.map((message) => ({
      parts: message.parts,
      role: message.role,
      status: message.status,
    }))).toEqual([
      { parts: [{ type: 'text', text: 'First turn.' }], role: 'user', status: 'sent' },
      { parts: [{ type: 'text', text: 'Assistant reply 1.' }], role: 'assistant', status: 'sent' },
      { parts: [{ type: 'text', text: 'Second turn.' }], role: 'user', status: 'sent' },
    ])

    assistant.releaseNext()
    await waitFor(async () => {
      messages = await service.listMessages('account_1', thread.id, { limit: 10 })
      return messages.items.length === 4 && messages.items.every((message) => message.status === 'sent')
    })
    expect(messages.items.map((message) => message.parts)).toEqual([
      [{ type: 'text', text: 'First turn.' }],
      [{ type: 'text', text: 'Assistant reply 1.' }],
      [{ type: 'text', text: 'Second turn.' }],
      [{ type: 'text', text: 'Assistant reply 2.' }],
    ])
  })

  test('caps runs executing in the process and starts waiting threads in arrival order', async () => {
    const repository = new FakeChatRepository(), assistant = new DeferredAssistantResponder()
    const media = new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('unused') } })
    const service = new ChatService(repository, media, new InMemoryChatEventBus(), assistant, { maxConcurrentRuns: 2 })
    const threads = []
    for (const index of [1, 2, 3, 4]) threads.push(await service.createThread('account_1', { title: `Thread ${index}` }))
    for (const thread of threads) {
      await service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: thread.title ?? '' }] })
    }
    await waitFor(() => assistant.pendingCount === 2)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(assistant.calls.map(call => call.thread?.id)).toEqual([threads[0]!.id, threads[1]!.id])
    // A waiting run is still unclaimed, so its deadline has not started.
    expect((await repository.findAssistantRun({ accountId: 'account_1', messageId: (await service.listMessages('account_1', threads[3]!.id, { limit: 10 })).items[1]!.id }))?.status).toBe('queued')

    assistant.releaseNext()
    await waitFor(() => assistant.calls.length === 3)
    expect(assistant.calls[2]?.thread?.id).toBe(threads[2]!.id)
    assistant.releaseNext()
    await waitFor(() => assistant.calls.length === 4)
    expect(assistant.calls[3]?.thread?.id).toBe(threads[3]!.id)
    assistant.releaseNext()
    assistant.releaseNext()
    await service.drain()
    for (const thread of threads) {
      const messages = (await service.listMessages('account_1', thread.id, { limit: 10 })).items
      expect(messages.map(message => message.status)).toEqual(['sent', 'sent'])
    }
  })

  test('ownership checks within one second reuse the last durable confirmation', async () => {
    const repository = new FakeChatRepository()
    let lookups = 0
    const findAssistantRun = repository.findAssistantRun.bind(repository)
    repository.findAssistantRun = async (input) => { lookups += 1; return findAssistantRun(input) }
    const responder: AssistantChatResponder = {
      isEnabled: () => true,
      async streamAssistantMessage(input, onDelta) {
        for (let check = 0; check < 5; check += 1) await input.control!.assertActive()
        await onDelta({ delta: 'Checked.', text: 'Checked.' })
        return { parts: [{ type: 'text', text: 'Checked.' }], status: 'sent' }
      },
    }
    const media = new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('unused') } })
    const service = new ChatService(repository, media, new InMemoryChatEventBus(), responder)
    const thread = await service.createThread('account_1', {})
    await service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: 'Check' }] })
    await waitFor(async () => (await service.listMessages('account_1', thread.id, { limit: 10 })).items.at(-1)?.status === 'sent')
    // The service checks before streaming and before persisting; the responder's
    // five checks fall inside the same window and add no lookups.
    expect(lookups).toBeLessThanOrEqual(2)
  })

  test('does not replay a whole responder after an ambiguous network failure', async () => {
    const repository = new FakeChatRepository()
    const mediaObjectService = new MediaObjectService(
      new FakeMediaObjectRepository(),
      new FakeObjectStorage(),
      {
        fetch: async () => {
          throw new Error('fetcher not configured')
        },
      },
    )
    const eventBus = new InMemoryChatEventBus()
    const assistant = new FlakyAssistantResponder(1)
    const service = new ChatService(
      repository,
      mediaObjectService,
      eventBus,
      assistant,
      {
        assistantRetryBaseMs: 25,
        assistantRetryMaxMs: 25,
        assistantRunMaxAttempts: 3,
      },
    )
    const thread = await service.createThread('account_1', { title: 'Retry chat' })

    await service.createMessage('account_1', 'user_1', thread.id, {
      parts: [{ type: 'text', text: 'Retry transient failure.' }],
    })

    await waitFor(async () => {
      const messages = await service.listMessages('account_1', thread.id, { limit: 10 })
      return messages.items[1]?.status === 'failed'
    })
    let messages = await service.listMessages('account_1', thread.id, { limit: 10 })
    expect(messages.items[1]).toMatchObject({
      parts: [{
        code: 'AI_PROVIDER_NETWORK',
        messageKey: 'chat_error_ai_provider_network',
        retryState: 'exhausted',
        retryable: true,
        type: 'error',
      }],
      role: 'assistant',
      status: 'failed',
    })

    await service.drain()
    await service.reconcileAssistantRuns()
    await service.drain()
    expect(assistant.calls).toHaveLength(1)
    await service.retryAssistantMessage('account_1', thread.id, messages.items[1]!.id)
    await waitFor(async () => {
      messages = await service.listMessages('account_1', thread.id, { limit: 10 })
      return messages.items[1]?.status === 'sent'
    })
    expect(assistant.calls).toHaveLength(2)
    expect(messages.items[1]?.parts).toEqual([{ type: 'text', text: 'Recovered assistant response 2.' }])
  })

  test('exposes exhausted retryable assistant failures and supports manual retry', async () => {
    const repository = new FakeChatRepository()
    const mediaObjectService = new MediaObjectService(
      new FakeMediaObjectRepository(),
      new FakeObjectStorage(),
      {
        fetch: async () => {
          throw new Error('fetcher not configured')
        },
      },
    )
    const eventBus = new InMemoryChatEventBus()
    const assistant = new FlakyAssistantResponder(1)
    const service = new ChatService(
      repository,
      mediaObjectService,
      eventBus,
      assistant,
      {
        assistantRetryBaseMs: 1,
        assistantRetryMaxMs: 1,
        assistantRunMaxAttempts: 1,
      },
    )
    const thread = await service.createThread('account_1', { title: 'Manual retry chat' })

    await service.createMessage('account_1', 'user_1', thread.id, {
      parts: [{ type: 'text', text: 'Exhaust then retry.' }],
    })
    await waitFor(async () => {
      const messages = await service.listMessages('account_1', thread.id, { limit: 10 })
      return messages.items[1]?.status === 'failed'
    })
    let messages = await service.listMessages('account_1', thread.id, { limit: 10 })
    const failedAssistant = messages.items[1]
    expect(failedAssistant).toMatchObject({
      parts: [{
        code: 'AI_PROVIDER_NETWORK',
        messageKey: 'chat_error_ai_provider_network',
        retryState: 'exhausted',
        retryable: true,
        type: 'error',
      }],
      status: 'failed',
    })

    expect(failedAssistant).toBeDefined()
    await service.retryAssistantMessage('account_1', thread.id, failedAssistant?.id ?? '')
    await waitFor(async () => {
      messages = await service.listMessages('account_1', thread.id, { limit: 10 })
      return messages.items[1]?.status === 'sent'
    })
    expect(assistant.calls).toHaveLength(2)
    expect(messages.items[1]?.parts).toEqual([{ type: 'text', text: 'Recovered assistant response 2.' }])
  })

  test('marks the assistant placeholder failed when non-retryable streaming throws', async () => {
    const repository = new FakeChatRepository()
    const mediaObjectService = new MediaObjectService(
      new FakeMediaObjectRepository(),
      new FakeObjectStorage(),
      {
        fetch: async () => {
          throw new Error('fetcher not configured')
        },
      },
    )
    const eventBus = new InMemoryChatEventBus()
    const events: ChatEvent[] = []
    const assistant = new ThrowingAssistantResponder()
    const service = new ChatService(
      repository,
      mediaObjectService,
      eventBus,
      assistant,
    )
    const thread = await service.createThread('account_1', { title: 'Failure chat' })
    const unsubscribeThread = eventBus.subscribe(thread.id, (event) => {
      events.push(event)
    })

    try {
      await service.createMessage('account_1', 'user_1', thread.id, {
        parts: [{ type: 'text', text: 'Fail this response.' }],
      })
      await waitFor(async () => {
        const messages = await service.listMessages('account_1', thread.id, { limit: 10 })
        return messages.items.length === 2 && messages.items[1]?.status === 'failed'
      })

      const messages = await service.listMessages('account_1', thread.id, { limit: 10 })
      expect(messages.items[1]).toMatchObject({
        parts: [{
          code: 'CHAT_ASSISTANT_RESPONSE_FAILED',
          message: 'The assistant could not complete this response.',
          messageKey: 'chat_error_assistant_response_failed',
          retryState: 'none',
          retryable: false,
          type: 'error',
        }],
        role: 'assistant',
        status: 'failed',
      })
      expect(events.some((event) => event.type === 'chat.error')).toBe(true)
      expect(events.find((event) => event.type === 'chat.message.updated')).toMatchObject({
        message: {
          role: 'assistant',
          status: 'failed',
        },
        type: 'chat.message.updated',
      })
    } finally {
      unsubscribeThread()
    }
  })

  test('does not persist generated text when assistant billing fails after streaming', async () => {
    const repository = new FakeChatRepository()
    const mediaObjectService = new MediaObjectService(
      new FakeMediaObjectRepository(),
      new FakeObjectStorage(),
      {
        fetch: async () => {
          throw new Error('fetcher not configured')
        },
      },
    )
    const service = new ChatService(
      repository,
      mediaObjectService,
      new InMemoryChatEventBus(),
      new BillingFailureAfterDeltaResponder(),
    )
    const thread = await service.createThread('account_1', { title: 'Billing failure chat' })

    await service.createMessage('account_1', 'user_1', thread.id, {
      parts: [{ type: 'text', text: 'Generate an unbilled response.' }],
    })
    await waitFor(async () => {
      const messages = await service.listMessages('account_1', thread.id, { limit: 10 })
      return messages.items.length === 2 && messages.items[1]?.status === 'failed'
    })

    const messages = await service.listMessages('account_1', thread.id, { limit: 10 })
    expect(messages.items[1]).toMatchObject({
      parts: [{
        code: 'AI_BILLING_FAILED',
        messageKey: 'chat_error_ai_billing_failed',
        retryState: 'none',
        retryable: false,
        type: 'error',
      }],
      role: 'assistant',
      status: 'failed',
    })
    expect(messages.items[1]?.parts.some((part) => part.type === 'text')).toBe(false)
  })

  test('does not publish a successful assistant message when final persistence fails', async () => {
    const repository = new FailingCompleteAssistantMessageRepository()
    const mediaObjectService = new MediaObjectService(
      new FakeMediaObjectRepository(),
      new FakeObjectStorage(),
      {
        fetch: async () => {
          throw new Error('fetcher not configured')
        },
      },
    )
    const eventBus = new InMemoryChatEventBus()
    const events: ChatEvent[] = []
    const assistant = new FakeAssistantResponder()
    const service = new ChatService(
      repository,
      mediaObjectService,
      eventBus,
      assistant,
      {
        assistantRetryBaseMs: 1_000,
        assistantRetryMaxMs: 1_000,
        assistantRunMaxAttempts: 1,
      },
    )
    const thread = await service.createThread('account_1', { title: 'Persist failure chat' })
    const unsubscribeThread = eventBus.subscribe(thread.id, (event) => {
      events.push(event)
    })

    try {
      await service.createMessage('account_1', 'user_1', thread.id, {
        parts: [{ type: 'text', text: 'Persist this response.' }],
      })
      await waitFor(async () => {
        const messages = await service.listMessages('account_1', thread.id, { limit: 10 })
        return messages.items.length === 2 && messages.items[1]?.status === 'failed'
      })

      const messages = await service.listMessages('account_1', thread.id, { limit: 10 })
      expect(repository.completeCalls).toBe(1)
      expect(messages.items[1]).toMatchObject({
        parts: [{
          code: 'AI_RESPONSE_PERSIST_FAILED',
          messageKey: 'chat_error_ai_response_persist_failed',
          retryState: 'exhausted',
          retryable: true,
          type: 'error',
        }],
        role: 'assistant',
        status: 'failed',
      })
      expect(messages.items[1]?.parts.some((part) => part.type === 'text')).toBe(false)
      expect(events.some((event) =>
        event.type === 'chat.message.updated' &&
        event.message.status === 'sent'
      )).toBe(false)
      expect(events.some((event) => event.type === 'chat.error' && event.code === 'AI_RESPONSE_PERSIST_FAILED')).toBe(true)
    } finally {
      unsubscribeThread()
    }
  })

  test('shows an assistant error message when AI settings are not configured', async () => {
    const repository = new FakeChatRepository()
    const mediaObjectService = new MediaObjectService(
      new FakeMediaObjectRepository(),
      new FakeObjectStorage(),
      {
        fetch: async () => {
          throw new Error('fetcher not configured')
        },
      },
    )
    const service = new ChatService(
      repository,
      mediaObjectService,
      new InMemoryChatEventBus(),
      new UnconfiguredAssistantResponder(),
    )
    const thread = await service.createThread('account_1', { title: 'Unconfigured chat' })

    await service.createMessage('account_1', 'user_1', thread.id, {
      parts: [{ type: 'text', text: 'Show configuration error.' }],
    })
    await waitFor(async () => {
      const messages = await service.listMessages('account_1', thread.id, { limit: 10 })
      return messages.items.length === 2 && messages.items[1]?.status === 'failed'
    })
    const messages = await service.listMessages('account_1', thread.id, { limit: 10 })

    expect(messages.items[1]).toMatchObject({
      parts: [{
        code: 'AI_NOT_CONFIGURED',
        messageKey: 'chat_error_ai_not_configured',
        retryState: 'none',
        retryable: false,
        type: 'error',
      }],
      role: 'assistant',
      status: 'failed',
    })
  })

  test('reconciles queued assistant runs after a service restart', async () => {
    const repository = new FakeChatRepository()
    const mediaObjectService = new MediaObjectService(
      new FakeMediaObjectRepository(),
      new FakeObjectStorage(),
      {
        fetch: async () => {
          throw new Error('fetcher not configured')
        },
      },
    )
    const assistant = new FakeAssistantResponder()
    const service = new ChatService(
      repository,
      mediaObjectService,
      new InMemoryChatEventBus(),
      assistant,
      { assistantRunStaleMs: 0 },
    )
    const timestamp = '2026-01-01T00:00:00.000Z'
    await repository.createThread({
      accountId: 'account_1',
      id: 'thread_recover_queued',
      timestamp,
      title: 'Recover queued',
    })
    await repository.createMessageWithAssistantRun({
      accountId: 'account_1',
      assistantMessageId: 'message_assistant_queued',
      assistantRunId: 'run_queued',
      maxAttempts: 3,
      parts: [{ type: 'text', text: 'Recover this queued run.' }],
      threadId: 'thread_recover_queued',
      timestamp,
      userId: 'user_1',
      userMessageId: 'message_user_queued',
    })

    await expect(service.reconcileAssistantRuns()).resolves.toBe(1)
    await waitFor(() => assistant.calls.length === 1)
    const messages = await service.listMessages('account_1', 'thread_recover_queued', { limit: 10 })

    expect(messages.items.map((message) => message.role)).toEqual(['user', 'assistant'])
    expect(messages.items[1]?.status).toBe('sent')
  })

  test('only requeues running assistant runs during automatic retry', async () => {
    const repository = new FakeChatRepository()
    const timestamp = '2026-01-01T00:00:00.000Z'
    await repository.createThread({
      accountId: 'account_1',
      id: 'thread_retry_state',
      timestamp,
      title: 'Retry state machine',
    })
    const { assistantRun } = await repository.createMessageWithAssistantRun({
      accountId: 'account_1',
      assistantMessageId: 'message_assistant_retry_state',
      assistantRunId: 'run_retry_state',
      maxAttempts: 3,
      parts: [{ type: 'text', text: 'Create a retryable run.' }],
      threadId: 'thread_retry_state',
      timestamp,
      userId: 'user_1',
      userMessageId: 'message_user_retry_state',
    })

    const retryInput = {
      errorCode: 'AI_PROVIDER_NETWORK' as const,
      errorDebugMessage: 'fetch failed',
      errorMessageKey: 'chat_error_ai_provider_network',
      id: assistantRun.id,
      nextRetryAt: '2026-01-01T00:00:02.000Z',
      threadId: 'thread_retry_state',
      timestamp: '2026-01-01T00:00:01.000Z',
    }
    await expect(repository.retryAssistantRun(retryInput)).rejects.toThrow('Failed to retry assistant run.')

    const claimed = await repository.claimNextAssistantRun({
      threadId: 'thread_retry_state',
      timestamp: '2026-01-01T00:00:01.000Z',
    })
    expect(claimed).toMatchObject({
      attemptCount: 1,
      status: 'running',
    })

    await expect(repository.retryAssistantRun(retryInput)).resolves.toMatchObject({
      errorCode: 'AI_PROVIDER_NETWORK',
      nextRetryAt: '2026-01-01T00:00:02.000Z',
      status: 'queued',
    })
  })

  test('recovers the saved reply of a stale run without starting another generation', async () => {
    const repository = new FakeChatRepository()
    const mediaObjectService = new MediaObjectService(
      new FakeMediaObjectRepository(),
      new FakeObjectStorage(),
      {
        fetch: async () => {
          throw new Error('fetcher not configured')
        },
      },
    )
    const assistant = new FakeAssistantResponder()
    const service = new ChatService(
      repository,
      mediaObjectService,
      new InMemoryChatEventBus(),
      assistant,
      { assistantRunStaleMs: 0 },
    )
    const timestamp = '2026-01-01T00:00:00.000Z'
    await repository.createThread({
      accountId: 'account_1',
      id: 'thread_recover_stale',
      timestamp,
      title: 'Recover stale',
    })
    await repository.createMessageWithAssistantRun({
      accountId: 'account_1',
      assistantMessageId: 'message_assistant_stale',
      assistantRunId: 'run_stale',
      maxAttempts: 3,
      parts: [{ type: 'text', text: 'Recover this stale run.' }],
      threadId: 'thread_recover_stale',
      timestamp,
      userId: 'user_1',
      userMessageId: 'message_user_stale',
    })
    await repository.claimNextAssistantRun({
      threadId: 'thread_recover_stale',
      timestamp: '2026-01-01T00:00:01.000Z',
    })
    await repository.saveGeneratedAssistantResponse({ accountId: 'account_1', runId: 'run_stale', attempt: 1,
      response: { status: 'sent', parts: [{ type: 'text', text: 'Already generated.' }] }, timestamp })

    await expect(service.reconcileAssistantRuns()).resolves.toBe(1)
    await service.drain()
    expect(assistant.calls).toHaveLength(0)
    const messages = await service.listMessages('account_1', 'thread_recover_stale', { limit: 10 })

    expect(messages.items.map((message) => message.role)).toEqual(['user', 'assistant'])
    expect(messages.items[1]?.status).toBe('sent')
  })

})

describe('durable assistant leases', () => {
  const harness = (responder: AssistantChatResponder, options: ConstructorParameters<typeof ChatService>[4] = {}) => {
    const repository = new FakeChatRepository()
    const media = new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('unused') } })
    const bus = new InMemoryChatEventBus()
    return { repository, bus, service: new ChatService(repository, media, bus, responder, options) }
  }
  test('recovering an older queued retry does not abort a healthy generation in the same thread', async () => {
    const responder = new DeferredAssistantResponder()
    const { service, repository } = harness(responder)
    const thread = await service.createThread('account_1', {}, 'user_1')
    const timestamp = new Date().toISOString()
    await repository.createMessageWithAssistantRun({ accountId: 'account_1', userId: 'user_1', threadId: thread.id,
      assistantMessageId: 'legacy-reply', assistantRunId: 'legacy-run', userMessageId: 'legacy-user', maxAttempts: 3,
      parts: [{ type: 'text', text: 'Old generation' }], timestamp })
    await repository.claimNextAssistantRun({ threadId: thread.id, timestamp })
    await repository.retryAssistantRun({ id: 'legacy-run', attempt: 1, threadId: thread.id, timestamp,
      errorCode: 'AI_PROVIDER_NETWORK', nextRetryAt: new Date(Date.now() + 60_000).toISOString() })
    await service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: 'Fresh generation' }] })
    await waitFor(() => responder.calls.length === 1)
    try {
      await service.reconcileAssistantRuns()
      expect(await repository.findAssistantRun({ accountId: 'account_1', runId: 'legacy-run' }))
        .toMatchObject({ status: 'failed', errorCode: 'CHAT_RUN_INTERRUPTED' })
      expect(responder.calls[0]?.control?.signal.aborted).toBe(false)
    } finally { responder.releaseNext() }
    await service.drain()
    expect(responder.calls).toHaveLength(1)
    expect((await service.listMessages('account_1', thread.id, { limit: 10 })).items.at(-1)?.status).toBe('sent')
  })
  test('a message arriving during the previous empty claim is drained without a recovery sweep', async () => {
    let generations = 0
    const responder: AssistantChatResponder = { isEnabled: () => true, streamAssistantMessage: async () => {
      generations++
      return { status: 'sent', parts: [{ type: 'text', text: `Synthetic response ${generations}` }] }
    } }
    const { service, repository } = harness(responder)
    const emptyClaim = Promise.withResolvers<void>()
    const releaseClaim = Promise.withResolvers<void>()
    let pauseEmptyClaim = true
    const claim = repository.claimNextAssistantRun.bind(repository)
    repository.claimNextAssistantRun = async input => {
      const result = await claim(input)
      if (!result && pauseEmptyClaim) {
        pauseEmptyClaim = false; emptyClaim.resolve(); await releaseClaim.promise
      }
      return result
    }
    const thread = await service.createThread('account_1', {}, 'user_1')
    await service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: 'First' }] })
    await emptyClaim.promise
    try {
      await service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: 'Second' }] })
    } finally { releaseClaim.resolve() }
    await waitFor(async () => (await service.listMessages('account_1', thread.id, { limit: 10 })).items[3]?.status === 'sent')
    expect(generations).toBe(2)
  })
  test('a burst of previews persists bounded snapshots with the latest final preview', async () => {
    const responder: AssistantChatResponder = { isEnabled: () => true, streamAssistantMessage: async input => {
      input.publishStep?.({ stepId: 'chain.generate', kind: 'llm', status: 'start' })
      for (let i = 0; i < 10_000; i++) input.publishStep?.({ stepId: 'chain.generate', kind: 'llm', status: 'delta', preview: `preview-${i}` })
      input.publishStep?.({ stepId: 'chain.generate', kind: 'llm', status: 'complete' })
      return { status: 'sent', parts: [{ type: 'text', text: 'Synthetic result' }] }
    } }
    const { service, repository, bus } = harness(responder)
    let writes = 0
    const record = repository.recordRunStep.bind(repository)
    repository.recordRunStep = async input => { writes++; await record(input) }
    const thread = await service.createThread('account_1', {}, 'user_1')
    const steps: ChatEvent[] = []
    const unsubscribe = bus.subscribe(thread.id, event => { if (event.type === 'chat.run.step') steps.push(event) })
    await service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: 'Run' }] })
    await waitFor(async () => (await service.listMessages('account_1', thread.id, { limit: 10 })).items[1]?.status === 'sent')
    const message = (await service.listMessages('account_1', thread.id, { limit: 10 })).items[1]!
    expect(writes).toBeLessThanOrEqual(2)
    expect(message.runTimeline?.steps[0]).toMatchObject({ state: 'complete', preview: 'preview-9999', eventSequence: 10_002 })
    expect(steps).toHaveLength(3)
    expect(steps.at(-1)).toMatchObject({ attempt: 1, status: 'complete', preview: 'preview-9999', sequence: 10_002 })
    unsubscribe()
  })

  test('a progress persistence failure retries the saved result without calling the model again', async () => {
    let generations = 0
    const responder: AssistantChatResponder = { isEnabled: () => true, streamAssistantMessage: async input => {
      generations++
      input.publishStep?.({ stepId: 'chain.generate', kind: 'llm', status: 'start' })
      input.publishStep?.({ stepId: 'chain.generate', kind: 'llm', status: 'complete' })
      return { status: 'sent', parts: [{ type: 'text', text: 'Already generated' }] }
    } }
    const { service, repository } = harness(responder, { assistantRetryBaseMs: 1, assistantRetryMaxMs: 1, assistantRunMaxAttempts: 2 })
    let fail = true
    const record = repository.recordRunStep.bind(repository)
    repository.recordRunStep = async input => {
      if (fail) { fail = false; throw new Error('Synthetic progress write failure') }
      await record(input)
    }
    const thread = await service.createThread('account_1', {}, 'user_1')
    await service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: 'Run' }] })
    await waitFor(async () => (await service.listMessages('account_1', thread.id, { limit: 10 })).items[1]?.status === 'sent')
    expect(generations).toBe(1)
    expect((await service.listMessages('account_1', thread.id, { limit: 10 })).items[1]?.parts).toEqual([{ type: 'text', text: 'Already generated' }])
  })

  test('fences a stalled attempt and only starts a second generation after explicit retry', async () => {
    const responder = new DeferredAssistantResponder()
    const { service, repository } = harness(responder, { assistantRunStaleMs: 40, assistantHeartbeatMs: 10_000, assistantRunTimeoutMs: 3_000 })
    const thread = await service.createThread('account_1', {}, 'user_1')
    await service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: 'Run' }] })
    await waitFor(() => responder.calls.length === 1)
    await new Promise(resolve => setTimeout(resolve, 65))
    await service.reconcileAssistantRuns()
    expect(responder.calls[0]?.control?.signal.aborted).toBe(true)
    expect(responder.calls).toHaveLength(1)
    expect(await repository.findAssistantRun({ accountId: 'account_1', runId: responder.calls[0]!.run!.id })).toMatchObject({ status: 'failed', errorCode: 'CHAT_RUN_INTERRUPTED' })
    await service.retryAssistantMessage('account_1', thread.id, responder.calls[0]!.run!.assistantMessageId!)
    await waitFor(() => responder.calls.length === 2)
    expect(responder.calls[1]?.run?.attempt).toBe(2)
    responder.releaseNext()
    await new Promise(resolve => setTimeout(resolve, 15))
    const id = responder.calls[1]!.run!.id
    expect((await repository.findAssistantRun({ accountId: 'account_1', runId: id }))?.status).toBe('running')
    responder.releaseNext()
    await waitFor(async () => (await repository.findAssistantRun({ accountId: 'account_1', runId: id }))?.status === 'succeeded')
    const message = await service.getMessage('account_1', thread.id, responder.calls[1]!.run!.assistantMessageId!)
    expect(message.parts).toEqual([{ type: 'text', text: 'Assistant reply 2.' }])
  })
  test('total deadline ends an uncooperative model and its running step', async () => {
    let call: GenerateAssistantMessageInput | undefined
    const responder: AssistantChatResponder = { isEnabled: () => true, streamAssistantMessage: async input => {
      call = input
      input.publishStep?.({ stepId: 'chain.generate', kind: 'llm', status: 'start' })
      return new Promise(() => {})
    } }
    const { service } = harness(responder, { assistantRunTimeoutMs: 80, assistantHeartbeatMs: 10 })
    const thread = await service.createThread('account_1', {}, 'user_1')
    await service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: 'Run' }] })
    await waitFor(() => Boolean(call))
    await waitFor(async () => (await service.getMessage('account_1', thread.id, call!.run!.assistantMessageId!)).status === 'failed')
    const message = await service.getMessage('account_1', thread.id, call!.run!.assistantMessageId!)
    expect(message.parts.some(part => part.type === 'error' && part.code === 'AI_PROVIDER_TIMEOUT')).toBe(true)
    expect(message.runTimeline?.steps.every(step => step.state !== 'running')).toBe(true)
    expect(call!.control!.signal.aborted).toBe(true)
  })
  test('heartbeat keeps a silent model alive; cancel frees the thread', async () => {
    const responder = new DeferredAssistantResponder()
    const { service, repository } = harness(responder, { assistantRunStaleMs: 40, assistantHeartbeatMs: 5, assistantRunTimeoutMs: 3_000 })
    const thread = await service.createThread('account_1', {}, 'user_1')
    await service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: 'Run' }] })
    await waitFor(() => responder.calls.length === 1)
    await new Promise(resolve => setTimeout(resolve, 65))
    await service.reconcileAssistantRuns()
    expect(responder.calls).toHaveLength(1)
    const run = responder.calls[0]!.run!
    await service.cancelAssistantMessage('account_1', thread.id, run.assistantMessageId!)
    expect((await repository.findAssistantRun({ accountId: 'account_1', runId: run.id }))?.status).toBe('cancelled')
    expect(responder.calls[0]!.control!.signal.aborted).toBe(true)
    await service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: 'Next' }] })
    await waitFor(() => responder.calls.length === 2)
    responder.releaseNext(); responder.releaseNext()
    await waitFor(async () => (await repository.findAssistantRun({ accountId: 'account_1', runId: responder.calls[1]!.run!.id }))?.status === 'succeeded')
  })
})

describe('ChatService across replicas', () => {
  class HoldingResponder implements AssistantChatResponder {
    aborted = false
    release: (() => void) | undefined
    isEnabled(): boolean { return true }
    async streamAssistantMessage(input: GenerateAssistantMessageInput, onDelta: (delta: StreamAssistantMessageDelta) => void | Promise<void>): Promise<GenerateAssistantMessageResult> {
      await onDelta({ delta: 'Half ', text: 'Half ' })
      await onDelta({ delta: 'way', text: 'Half way' })
      await new Promise<void>((resolve, reject) => {
        this.release = resolve
        input.control?.signal.addEventListener('abort', () => { this.aborted = true; reject(input.control?.signal.reason) }, { once: true })
      })
      return { parts: [{ type: 'text', text: 'Half way done.' }], status: 'sent' }
    }
  }
  const createReplicas = () => {
    const repository = new FakeChatRepository(), hub = new InMemoryRealtimeHub(), liveStreams = new InMemoryChatLiveStreamStore()
    const media = new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('unused') } })
    const replica = (responder?: AssistantChatResponder) => {
      const bridge = hub.create()
      const bus = new BridgedEventBus<ChatEvent>(new InMemoryChatEventBus(), bridge, 'chat', event => event.threadId)
      return { bus, service: new ChatService(repository, media, bus, responder, { realtime: { bridge, liveStreams } }) }
    }
    return { replica }
  }

  test('another replica serves the in-flight reply, its events, and a cancel that stops the run at once', async () => {
    const { replica } = createReplicas()
    const responder = new HoldingResponder()
    const a = replica(responder), b = replica()
    const thread = await a.service.createThread('account_1', {})
    const heardOnB: ChatEvent[] = []
    b.bus.subscribe(thread.id, event => heardOnB.push(event))
    await a.service.createMessage('account_1', 'user_1', thread.id, { parts: [{ type: 'text', text: 'Go' }] })
    await waitFor(() => responder.release !== undefined)
    await new Promise(resolve => setTimeout(resolve, 80))

    const assistant = (await b.service.listMessages('account_1', thread.id, { limit: 10 })).items.find(message => message.role === 'assistant')!
    expect(assistant.parts).toEqual([{ type: 'text', text: 'Half way' }])
    expect(assistant.stream).toMatchObject({ length: 8, offset: 0 })
    expect(await b.service.getLiveSnapshot('account_1', thread.id)).toMatchObject({ type: 'chat.message.snapshot', text: 'Half way', messageId: assistant.id })
    expect(await b.service.getLiveSnapshot('account_2', thread.id)).toBeUndefined()
    expect(heardOnB.some(event => event.type === 'chat.message.delta')).toBe(true)

    await b.service.cancelAssistantMessage('account_1', thread.id, assistant.id)
    await waitFor(() => responder.aborted)
    await a.service.drain()
    const after = (await b.service.listMessages('account_1', thread.id, { limit: 10 })).items.find(message => message.role === 'assistant')!
    expect(after.status).toBe('failed')
    a.service.stop(); b.service.stop()
  })
})

describe('ChatService conversation targets', () => {
  const setup = () => {
    const repository = new FakeChatRepository()
    const responder = new FakeAssistantResponder()
    const reads: string[][] = []
    const service = new ChatService(
      repository,
      new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), {
        fetch: async () => { throw new Error('fetcher not configured') },
      }),
      new InMemoryChatEventBus(),
      responder,
      {
        canvasNodeFacts: {
          read: async (_accountId, _workflowId, nodeIds) => {
            reads.push([...nodeIds])
            const nodes = nodeIds.filter(id => id !== 'gone').map(id => ({ id, nodeType: 'text', title: `Title ${id}` }))
            return { nodes, facts: nodes.map(node => `- node ${node.id}\n  text:\n${'完整'.repeat(5000)}`).join('\n') }
          },
        },
        chainAccepts: chainKey => chainKey === 'production.node_form_revise' ? ['node_form'] : chainKey === 'production.review' ? [] : ['canvas'],
      },
    )
    return { repository, reads, responder, service }
  }

  test('a node form thread refuses canvas chains and a canvas thread refuses the node form chain', async () => {
    const { service } = setup()
    const node = await service.createThread('account_1', { nodeId: 'node_1', purpose: 'node_form', workflowId: 'workflow_1' }, 'user_1')
    const canvas = await service.createThread('account_1', { workflowId: 'workflow_1' }, 'user_1')
    await expect(service.createMessage('account_1', 'user_1', node.id, { parts: [{ type: 'text', text: 'hi' }] }))
      .rejects.toMatchObject({ code: 'AGENT_CHAIN_TARGET_MISMATCH' })
    await expect(service.createMessage('account_1', 'user_1', canvas.id, { chainKey: 'production.node_form_revise', parts: [{ type: 'text', text: 'hi' }] }))
      .rejects.toMatchObject({ code: 'AGENT_CHAIN_TARGET_MISMATCH' })
    await expect(service.createMessage('account_1', 'user_1', canvas.id, { chainKey: 'production.review', parts: [{ type: 'text', text: 'hi' }] }))
      .rejects.toMatchObject({ code: 'AGENT_CHAIN_TARGET_MISMATCH' })
  })

  test('referenced canvas nodes are read on send and frozen into the message in full', async () => {
    const { reads, responder, service } = setup()
    const canvas = await service.createThread('account_1', { workflowId: 'workflow_1' }, 'user_1')
    const message = await service.createMessage('account_1', 'user_1', canvas.id, {
      canvasNodeIds: ['a', 'b', 'a', 'gone'],
      parts: [{ type: 'text', text: 'Compare these.' }],
    })
    expect(reads).toEqual([['a', 'b', 'gone']])
    const part = message.parts.find(entry => entry.type === 'canvas_nodes')
    expect(part?.type === 'canvas_nodes' ? part.nodes.map(node => node.id) : []).toEqual(['a', 'b'])
    expect(part?.type === 'canvas_nodes' ? part.facts.length : 0).toBeGreaterThan(20_000)
    await waitFor(() => responder.calls.length === 1)
  })

  test('canvas nodes cannot be referenced outside a canvas conversation', async () => {
    const { service } = setup()
    const node = await service.createThread('account_1', { nodeId: 'node_1', purpose: 'node_form', workflowId: 'workflow_1' }, 'user_1')
    await expect(service.createMessage('account_1', 'user_1', node.id, {
      canvasNodeIds: ['a'], chainKey: 'production.node_form_revise', parts: [{ type: 'text', text: 'hi' }],
    })).rejects.toMatchObject({ code: 'CANVAS_NODE_REFERENCE_INVALID' })
  })
})
