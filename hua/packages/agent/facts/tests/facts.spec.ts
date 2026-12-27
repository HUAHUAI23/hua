import { Context } from '@deepseek-ai/cordis'
import { agentEvents, type Agent, type PreStepDecision } from '@deepseek-ai/dsh-agent'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import {
  createUserMessage,
  LlmAdapter,
  type MessageSourceMap,
  type GenerateOptions,
  type LlmResolvedModelInfo,
  type StreamChunk,
  type ToolCallId,
  type UserMessage,
} from '@deepseek-ai/dsh-llm'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { SessionSeq, type Session, type SessionEvent, type SessionId } from '@deepseek-ai/dsh-session'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { CanvasError, type CanvasChange, type CanvasMeta, type CanvasSnapshot } from '@hua/canvas'
import type { CanvasNode } from '@hua/contracts'
import { newCanvasId, newNodeId, uuidv7, type CanvasId } from '@hua/ids'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { apply, type FactsCanvas } from '../src/index.ts'

declare module '@deepseek-ai/dsh-llm' {
  interface MessageSourceMap {
    'legacy-hua-facts': { kind: 'legacy-hua-facts' }
  }
}

const SESSION_ID = brandString<SessionId>('facts-test-session')

class FactsMockAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  constructor(private readonly replies: readonly (readonly StreamChunk[])[]) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }

  override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const reply = this.replies[this.requests.length - 1]
    if (reply === undefined) throw new Error('FactsMockAdapter: reply script exhausted')
    yield* reply
  }
}

function toolCallReply(id: string, name: string, args: object): StreamChunk[] {
  const callId = brandString<ToolCallId>(id)
  const argumentsJson = JSON.stringify(args)
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: callId, name, argumentsDelta: argumentsJson },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name, arguments: argumentsJson } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
}

function textReply(value: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: value },
    { type: 'block-end', index: 0, block: { type: 'text', text: value } },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: value.length } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

interface FakeCanvasState {
  readonly id: CanvasId
  readonly sessionId: SessionId
  title: string
  seq: number
  fingerprint: string
  nodes: readonly CanvasNode[]
  changes: readonly CanvasChange[]
  failure: Error | undefined
  changeFailure: Error | undefined
  lastSinceSeq: number | undefined
}

class FakeCanvas implements FactsCanvas {
  readonly state: FakeCanvasState = {
    id: newCanvasId(),
    sessionId: SESSION_ID,
    title: 'Storyboard',
    seq: 1,
    fingerprint: 'fp-1',
    nodes: [],
    changes: [],
    failure: undefined,
    changeFailure: undefined,
    lastSinceSeq: undefined,
  }

  canvasForSession(sessionId: SessionId): CanvasId | undefined {
    return sessionId === this.state.sessionId ? this.state.id : undefined
  }

  read(id: CanvasId): CanvasSnapshot {
    this.assert(id)
    this.failIfNeeded()
    return { id, seq: this.state.seq, nodes: this.state.nodes, edges: [] }
  }

  get(id: CanvasId): CanvasMeta {
    this.assert(id)
    this.failIfNeeded()
    return {
      id,
      title: this.state.title,
      sessionId: this.state.sessionId,
      createdAt: 1,
      updatedAt: 1,
    }
  }

  fingerprint(id: CanvasId): string {
    this.assert(id)
    this.failIfNeeded()
    return this.state.fingerprint
  }

  describeChanges(id: CanvasId, sinceSeq: number): readonly CanvasChange[] {
    this.assert(id)
    this.state.lastSinceSeq = sinceSeq
    this.failIfNeeded(this.state.changeFailure)
    return this.state.changes.filter(change => change.seq > sinceSeq)
  }

  private assert(id: CanvasId): void {
    if (id !== this.state.id) throw new CanvasError('Canvas not found.', 'HUA_CANVAS_NOT_FOUND')
  }

  private failIfNeeded(error = this.state.failure): void {
    if (error !== undefined) throw error
  }
}

function text(message: UserMessage): string {
  return message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
}

function messagesOf(decision: PreStepDecision): readonly UserMessage[] {
  return decision.kind === 'enter' ? decision.messages : []
}

function factsMessage(messages: readonly UserMessage[]): UserMessage | undefined {
  return messages.find(message => message.source.kind === 'hua-facts')
}

function eventsOf(session: Session, type: SessionEvent['type']): readonly SessionEvent[] {
  return session.snapshotEvents().filter(event => event.type === type)
}

async function setup(
  seed?: (canvas: FakeCanvas) => readonly SessionEvent[],
  config: { readonly overviewTokenLimit?: number; readonly changesTokenLimit?: number } = {},
): Promise<{
  ctx: Context
  agent: Agent
  canvas: FakeCanvas
}> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const canvas = new FakeCanvas()
  ctx.provide('canvas', canvas as never)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(TokenMeter)
  apply(ctx, {
    overviewTokenLimit: config.overviewTokenLimit ?? 300,
    changesTokenLimit: config.changesTokenLimit ?? 200,
  })
  await mountAgentLoopTestHarness(ctx)
  const events = seed?.(canvas)
  const handle = events === undefined
    ? await ctx.agents.create({ sessionId: SESSION_ID })
    : await ctx.agents.createFromData(
      await ctx.sessionData.create(SESSION_ID, {}, { seed: events }),
      { mode: 'restore' },
    )
  return { ctx, agent: handle.agent, canvas }
}

async function step(
  ctx: Context,
  agent: Agent,
  messages: readonly UserMessage[],
  terminal: () => Promise<PreStepDecision> = () => Promise.resolve({ kind: 'enter', messages: [...messages] }),
  stepNumber = 1,
  signal = new AbortController().signal,
): Promise<PreStepDecision> {
  const decision = await agentEvents(ctx, agent).waterfall(
    'agent/pre-step',
    {
      modelSelection: { provider: 'mock', model: 'mock' },
      messages: [...messages],
      turn: 1,
      step: stepNumber,
      signal,
    },
    terminal,
  )
  if (decision.kind === 'enter') {
    for (const message of decision.messages) {
      if (messages.includes(message)) continue
      agent.session.append('user/message', message, { surfaceOp: 'append' })
    }
  }
  await new Promise<void>(resolve => { queueMicrotask(resolve) })
  return decision
}

function user(textValue: string): UserMessage {
  return createUserMessage({ content: [{ type: 'text', text: textValue }], source: { kind: 'user' } })
}

function userEvent(textValue: string, seq: number): SessionEvent<'user/message'> {
  return {
    type: 'user/message', seq: SessionSeq(seq), time: seq + 1,
    data: user(textValue), surfaceOp: 'append',
  }
}

function factsEvent(canvasId: CanvasId, seq: number, canvasSeq: number, fingerprint: string): SessionEvent<'user/message'> {
  const content = `Recorded overview at ${canvasSeq}`
  const message = createUserMessage({
    content: [{ type: 'text', text: content }],
    source: {
      kind: 'hua-facts', form: 'snapshot', sections: [{ name: 'hua-facts', text: content }],
      canvasId, seq: canvasSeq, fingerprint, factKind: 'overview', includedCount: 1, collapsedCount: 0,
      contentHash: 'recorded',
    },
  })
  return { type: 'user/message', seq: SessionSeq(seq), time: seq + 1, data: message, surfaceOp: 'append' }
}

function minimumFactsMessage(canvasId: CanvasId): UserMessage {
  const content = '1 fact item omitted. Use canvas_read.'
  return createUserMessage({
    content: [{ type: 'text', text: content }],
    source: {
      kind: 'hua-facts', form: 'snapshot', sections: [{ name: 'hua-facts', text: content }],
      canvasId, seq: 1, fingerprint: 'fp-1', factKind: 'overview', includedCount: 0, collapsedCount: 1,
      contentHash: 'a'.repeat(64),
    },
  })
}

function watermarkEvent(canvasId: CanvasId, seq: number, canvasSeq: number, fingerprint: string): SessionEvent<'hua/facts-watermark'> {
  return {
    type: 'hua/facts-watermark', seq: SessionSeq(seq), time: seq + 1,
    data: { sessionId: SESSION_ID, canvasId, seq: canvasSeq, fingerprint }, ignorable: true,
  }
}

function runtime(): UserMessage {
  return createUserMessage({
    content: [{ type: 'text', text: 'runtime context' }],
    source: { kind: 'runtime-context', form: 'snapshot', sections: [{ name: 'runtime', text: 'runtime context' }] },
  })
}

function textNode(textValue: string, id = newNodeId()): CanvasNode {
  return {
    id,
    createdBy: 'person',
    data: { nodeType: 'text', title: 'Note', text: textValue },
    frame: { position: { x: 0, y: 0 }, size: { width: 120, height: 80 } },
  }
}

describe('@hua/facts', () => {
  it('replays a recorded message body when its source kind is unknown to the current reader', async () => {
    const { agent } = await setup()
    const legacy = createUserMessage({
      content: [{ type: 'text', text: 'recorded facts from an older producer' }],
      source: { kind: 'legacy-hua-facts' },
    })
    agent.session.append('user/message', legacy, { surfaceOp: 'append' })

    expect(agent.session.deriveMessages()).toContainEqual(legacy)
  })

  it('injects an overview after user input and before runtime context, then records its source', async () => {
    const { ctx, agent } = await setup()
    const decision = await step(ctx, agent, [user('remember this'), runtime()])
    const messages = messagesOf(decision)
    expect(messages.map(message => message.source.kind)).toEqual(['user', 'hua-facts', 'runtime-context'])
    expect(text(factsMessage(messages)!)).toContain('Current canvas "Storyboard" has 0 nodes.')
    expect(text(factsMessage(messages)!)).toContain('Use canvas_read to inspect node details.')
    const injected = eventsOf(agent.session, 'hua/facts-injected')
    expect(injected).toHaveLength(1)
    expect(injected[0]).toMatchObject({ ignorable: true, data: { seq: 1, factKind: 'overview', includedCount: 1, collapsedCount: 0 } })
  })

  it('counts every canvas node type in the snapshot and first overview', async () => {
    const { ctx, agent, canvas } = await setup()
    const generation = { title: 'Scene', prompt: '', params: {}, mediaView: { versions: [] }, mediaSlots: {} }
    const data: CanvasNode['data'][] = [
      { nodeType: 'image_generation', ...generation },
      { nodeType: 'text', title: 'Note', text: 'Setup' },
      { nodeType: 'local_upload', title: 'Reference' },
      { nodeType: 'video_generation', ...generation },
      { nodeType: 'video_generation', ...generation },
      { nodeType: 'flow_group', title: 'Flow' },
      { nodeType: 'node_group', title: 'Group' },
      { nodeType: 'document_ref', title: 'Script', documentId: brandString<Branded<'HuaDocumentId'>>(uuidv7()) },
    ]
    canvas.state.nodes = data.map(item => ({ ...textNode(''), data: item }))
    const typeCounts = {
      image_generation: 1, text: 1, local_upload: 1, video_generation: 2, flow_group: 1, node_group: 1, document_ref: 1,
    }
    const snapshot = await ctx.huaFacts.snapshot(SESSION_ID)
    expect(snapshot?.overview).toEqual({ title: 'Storyboard', totalNodes: 8, typeCounts })

    const decision = await step(ctx, agent, [user('first')])
    const body = text(factsMessage(messagesOf(decision))!)
    expect(body).toContain('has 8 nodes')
    for (const [kind, count] of Object.entries(typeCounts)) expect(body).toContain(`${kind} ${count}`)
  })

  it('groups unrecognized node types under other in the snapshot and first overview', async () => {
    const { ctx, agent, canvas } = await setup()
    const future = textNode('')
    Object.assign(future.data, { nodeType: 'future_kind' })
    canvas.state.nodes = [future, textNode('note')]
    const snapshot = await ctx.huaFacts.snapshot(SESSION_ID)
    expect(snapshot?.overview.typeCounts).toMatchObject({ text: 1, other: 1 })
    const decision = await step(ctx, agent, [user('first')])
    expect(text(factsMessage(messagesOf(decision))!)).toContain('has 2 nodes (text 1, other 1)')
  })

  it('injects only external changes and advances a watermark for Agent and plan changes', async () => {
    const { ctx, agent, canvas } = await setup()
    await step(ctx, agent, [user('first')])
    const node = textNode('user edit')
    canvas.state.nodes = [node]
    canvas.state.seq = 4
    canvas.state.fingerprint = 'fp-4'
    canvas.state.changes = [
      { seq: 2, origin: { author: 'agent', sessionId: SESSION_ID, callId: 'c' }, kind: 'node_added', nodeId: node.id, summary: 'agent node' },
      { seq: 3, origin: { author: 'plan', planRunId: 'p' }, kind: 'field_changed', nodeId: node.id, field: 'text', summary: 'plan text' },
      { seq: 4, origin: { author: 'person', clientId: 'person-1' }, kind: 'field_changed', nodeId: node.id, field: 'text', summary: 'user edit' },
    ]
    const second = await step(ctx, agent, [user('second')])
    expect(text(factsMessage(messagesOf(second))!)).toContain('user edit')
    expect(text(factsMessage(messagesOf(second))!)).not.toContain('agent node')
    expect(text(factsMessage(messagesOf(second))!)).not.toContain('plan text')

    canvas.state.seq = 5
    canvas.state.fingerprint = 'fp-5'
    canvas.state.changes = [{ seq: 5, origin: { author: 'agent', sessionId: SESSION_ID, callId: 'c2' }, kind: 'field_changed', nodeId: node.id, field: 'text', summary: 'agent only' }]
    const third = await step(ctx, agent, [user('third')])
    expect(messagesOf(third).map(message => text(message))).toEqual(['third'])
    expect(eventsOf(agent.session, 'hua/facts-watermark')).toHaveLength(1)
    expect(eventsOf(agent.session, 'hua/facts-watermark')[0]).toMatchObject({ ignorable: true, data: { seq: 5, fingerprint: 'fp-5' } })
    expect((await agent.session.readEvents()).find(event => event.type === 'hua/facts-watermark'))
      .toMatchObject({ ignorable: true, data: { seq: 5, fingerprint: 'fp-5' } })
  })

  it('restores the latest cursor across interleaved messages and events without audit copies', async () => {
    const { ctx, agent, canvas } = await setup(current => [
      userEvent('before facts', 0),
      factsEvent(current.state.id, 1, 2, 'fp-2'),
      watermarkEvent(current.state.id, 2, 4, 'fp-4'),
      userEvent('after watermark', 3),
      factsEvent(current.state.id, 4, 7, 'fp-7'),
    ])
    canvas.state.seq = 8
    canvas.state.fingerprint = 'fp-8'
    canvas.state.changes = [{
      seq: 8, origin: { author: 'person', clientId: 'person-1' }, kind: 'field_changed', summary: 'new edit',
    }]

    expect((await agent.session.readEvents()).some(event => event.type === 'hua/facts-injected')).toBe(false)
    const decision = await step(ctx, agent, [user('continue')])

    expect(canvas.state.lastSinceSeq).toBe(7)
    expect(text(factsMessage(messagesOf(decision))!)).toContain('new edit')
  })

  it('re-injects an overview after an older reader skips the only watermark', async () => {
    const { ctx, agent } = await setup(current => {
      const events: readonly SessionEvent[] = [
        userEvent('recorded user message', 0),
        watermarkEvent(current.state.id, 1, 5, 'fp-5'),
      ]
      return events.filter(event => event.type !== 'hua/facts-watermark')
    })

    const decision = await step(ctx, agent, [user('continue after restore')])

    expect(text(factsMessage(messagesOf(decision))!)).toContain('Canvas overview:')
    expect(agent.session.deriveMessages().some(message =>
      message.role === 'user' && text(message) === 'recorded user message'))
      .toBe(true)
  })

  it('calls next before reading facts and does not inject after a downstream rejection', async () => {
    const { ctx, agent } = await setup()
    const next = vi.fn(async () => ({ kind: 'reject' as const, reason: { kind: 'cancelled' as const } }))
    const decision = await agentEvents(ctx, agent).waterfall('agent/pre-step', {
      modelSelection: { provider: 'mock', model: 'mock' },
      messages: [user('rejected')],
      turn: 1,
      step: 1,
      signal: new AbortController().signal,
    }, next)
    expect(next).toHaveBeenCalledOnce()
    expect(decision.kind).toBe('reject')
    expect(eventsOf(agent.session, 'hua/facts-injected')).toHaveLength(0)
  })

  it.each([
    { label: 'an empty first step', offered: [], stepNumber: 1 },
    { label: 'input cleared before a request', offered: [user('cleared')], stepNumber: 2 },
  ])('does not read facts for $label', async ({ offered, stepNumber }) => {
    const { ctx, agent, canvas } = await setup()
    const decision = await step(ctx, agent, offered, () => Promise.resolve({ kind: 'enter', messages: [] }), stepNumber)

    expect(messagesOf(decision)).toEqual([])
    expect(canvas.state.lastSinceSeq).toBe(undefined)
    expect(eventsOf(agent.session, 'hua/facts-injected')).toHaveLength(0)
  })

  it('does not read or inject facts after cancellation', async () => {
    const { ctx, agent, canvas } = await setup()
    const controller = new AbortController()
    controller.abort()

    const decision = await step(ctx, agent, [user('cancelled')],
      () => Promise.resolve({ kind: 'enter', messages: [user('cancelled')] }), 1, controller.signal)

    expect(messagesOf(decision).map(text)).toEqual(['cancelled'])
    expect(canvas.state.lastSinceSeq).toBe(undefined)
    expect(eventsOf(agent.session, 'hua/facts-injected')).toHaveLength(0)
  })

  it('adds user canvas changes to the real request after a tool-only continuation', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    const canvas = new FakeCanvas()
    ctx.provide('canvas', canvas as never)
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(TokenMeter)
    apply(ctx, { overviewTokenLimit: 300, changesTokenLimit: 200 })
    const adapter = new FactsMockAdapter([
      toolCallReply('edit-title-call', 'edit_canvas_title', {}),
      textReply('done'),
    ])
    ctx.llm.registerAdapter(['mock'], adapter)
    await mountAgentLoopTestHarness(ctx)
    ctx.tools.register(defineContentToolFixture({
      name: 'edit_canvas_title',
      description: 'Simulate a user canvas edit while a tool is running',
      parameters: {},
      async execute() {
        canvas.state.title = 'User changed title'
        canvas.state.seq = 2
        canvas.state.fingerprint = 'fp-2'
        canvas.state.changes = [{
          seq: 2, origin: { author: 'person', clientId: 'person-1' },
          kind: 'field_changed', field: 'title', summary: 'User changed title',
        }]
        return [{ type: 'text', text: 'title changed' }]
      },
    }))
    const agent = await ctx.agentLoop.create(SESSION_ID, { provider: 'mock', model: 'mock' })

    agent.followup(user('change the title'))
    await agent.whenIdle()

    expect(adapter.requests).toHaveLength(2)
    const continuationUsers = adapter.requests[1]!.messages
      .filter((message): message is UserMessage => message.role === 'user')
      .map(text)
    expect(continuationUsers.some(value => value.includes('User changed title'))).toBe(true)
  })

  it('records a corrective read-error message without advancing the cursor', async () => {
    const { ctx, agent, canvas } = await setup()
    canvas.state.failure = new CanvasError('Canvas storage failed.', 'HUA_CANVAS_STORAGE_FAILED')
    const first = await step(ctx, agent, [user('try canvas')])
    const errorMessage = messagesOf(first).find(message => message.source.kind === 'hua-facts-read-error')!
    expect(text(errorMessage)).toContain('Use canvas_read to retry.')
    expect(errorMessage.source).toMatchObject({ errorCode: 'HUA_CANVAS_STORAGE_FAILED' })
    expect(eventsOf(agent.session, 'hua/facts-read-failed')).toHaveLength(1)
    expect(eventsOf(agent.session, 'hua/facts-watermark')).toHaveLength(0)
  })

  it.each(['HUA_CANVAS_CHANGE_CURSOR_EXPIRED', 'HUA_CANVAS_CHANGE_HISTORY_UNAVAILABLE'] as const)(
    'restores the cursor from the durable facts source and re-sends an overview after %s', async errorCode => {
    const { ctx, agent, canvas } = await setup()
    await step(ctx, agent, [user('first')])
    const firstFacts = factsMessage(messagesOf(await step(ctx, agent, [user('empty change')])))
    expect(firstFacts).toBeUndefined()

    canvas.state.seq = 8
    canvas.state.fingerprint = 'fp-8'
    canvas.state.changes = []
    canvas.state.changeFailure = new CanvasError('Change history is unavailable.', errorCode)
    const expired = await step(ctx, agent, [user('recover')])
    expect(text(factsMessage(messagesOf(expired))!)).toContain('Canvas overview:')
    expect(eventsOf(agent.session, 'hua/facts-injected')).toHaveLength(2)
    },
  )

  it('reports both nodes added in one transaction before advancing the facts cursor', async () => {
    const { ctx, agent, canvas } = await setup()
    await step(ctx, agent, [user('overview')])
    const first = textNode('First')
    const second = textNode('Second')
    const origin = { author: 'person', clientId: 'person-1' } as const
    canvas.state.nodes = [first, second]
    canvas.state.seq = 2
    canvas.state.fingerprint = 'fp-2'
    canvas.state.changes = [
      { seq: 2, origin, kind: 'node_added', nodeId: first.id, summary: 'text First' },
      { seq: 2, origin, kind: 'node_added', nodeId: second.id, summary: 'text Second' },
    ]

    const delta = await ctx.huaFacts.changes(agent.session.id, 1)
    expect(delta.changes).toEqual(canvas.state.changes)
    const fact = factsMessage(messagesOf(await step(ctx, agent, [user('changes')])))!
    expect(text(fact)).toContain(`- Added node ${first.id} (text First).\n- Added node ${second.id} (text Second).`)
    const counts = { seq: 2, fingerprint: 'fp-2', factKind: 'changes', includedCount: 2, collapsedCount: 0 }
    expect(fact.source).toMatchObject(counts)
    expect(eventsOf(agent.session, 'hua/facts-injected').at(-1)?.data).toMatchObject(counts)
    expect(factsMessage(messagesOf(await step(ctx, agent, [user('unchanged')])))).toBeUndefined()
  })

  it('keeps the final field write at its original position among changes with the same seq', async () => {
    const { ctx, agent, canvas } = await setup()
    const nodeId = newNodeId()
    const origin = { author: 'person', clientId: 'person-1' } as const
    const edit = { seq: 2, origin, kind: 'field_changed', nodeId, field: 'text' } as const
    const edge = { seq: 2, origin, kind: 'edge_changed' } as const
    const title = { ...edit, field: 'title', summary: 'Title' }
    const final = { ...edit, summary: 'Final' }
    canvas.state.seq = 2
    canvas.state.changes = [{ ...edit, summary: 'Draft' }, edge, title, final]

    const delta = await ctx.huaFacts.changes(agent.session.id, 1)
    expect(delta.changes).toEqual([edge, title, final])
  })

  it('folds complete change entries under the 200 token budget', async () => {
    const { ctx, agent, canvas } = await setup()
    await step(ctx, agent, [user('first')])
    const node = textNode('a')
    canvas.state.seq = 4
    canvas.state.fingerprint = 'fp-4'
    canvas.state.nodes = [node]
    canvas.state.changes = Array.from({ length: 12 }, (_, index) => ({
      seq: index + 2,
      origin: { author: 'person', clientId: 'person-1' } as const,
      kind: 'field_changed' as const,
      nodeId: node.id,
      field: `field-${index}`,
      summary: `change-${index}-${'x'.repeat(40)}`,
    }))
    canvas.state.seq = 13
    const delta = await step(ctx, agent, [user('many changes')])
    const fact = factsMessage(messagesOf(delta))!
    expect(fact.source).toMatchObject({ factKind: 'changes' })
    expect(text(fact)).toContain('more change')
    expect(text(fact)).toContain('canvas_read')
    expect((fact.source as MessageSourceMap['hua-facts']).collapsedCount).toBeGreaterThan(0)
  })

  it('keeps the last external value for a repeated node field before applying the budget', async () => {
    const { ctx, agent, canvas } = await setup()
    await step(ctx, agent, [user('first')])
    const node = textNode('draft-0')
    canvas.state.seq = 13
    canvas.state.fingerprint = 'fp-13'
    canvas.state.nodes = [node]
    canvas.state.changes = Array.from({ length: 12 }, (_, index) => ({
      seq: index + 2,
      origin: { author: 'person', clientId: 'person-1' } as const,
      kind: 'field_changed' as const,
      nodeId: node.id,
      field: 'title',
      summary: `draft-${index}`,
    }))

    const decision = await step(ctx, agent, [user('latest value')])
    const fact = factsMessage(messagesOf(decision))!

    expect(text(fact)).toContain('draft-11')
    expect(text(fact)).not.toContain('draft-0')
    expect((fact.source as MessageSourceMap['hua-facts']).collapsedCount).toBe(0)
    expect((await ctx.huaFacts.changes(agent.session.id, 1)).changes).toEqual([canvas.state.changes.at(-1)])
  })

  it.each([
    { overviewTokenLimit: 20, changesTokenLimit: 200, kind: 'overview' },
    { overviewTokenLimit: 300, changesTokenLimit: 20, kind: 'changes' },
  ] as const)('keeps the shortest $kind facts message within its reduced token budget', async ({ overviewTokenLimit, changesTokenLimit, kind }) => {
    const { ctx, agent, canvas } = await setup(undefined, { overviewTokenLimit, changesTokenLimit })
    if (kind === 'changes') await step(ctx, agent, [user('first')])
    canvas.state.seq = kind === 'overview' ? 1 : 2
    canvas.state.fingerprint = kind === 'overview' ? 'fp-1' : 'fp-2'
    if (kind === 'changes') {
      canvas.state.changes = [{
        seq: 2,
        origin: { author: 'person', clientId: 'person-1' },
        kind: 'field_changed', field: 'title', summary: 'x'.repeat(500),
      }]
    }

    const decision = await step(ctx, agent, [user('small budget')])
    const fact = factsMessage(messagesOf(decision))!
    const limit = kind === 'overview' ? overviewTokenLimit : changesTokenLimit

    expect(text(fact)).toContain('Use canvas_read.')
    expect(ctx.tokenMeter.estimateMessage(fact)).toBeLessThanOrEqual(limit)
  })

  it('accepts the minimum facts message at its exact estimate and errors below it', async () => {
    const probe = await setup()
    const minimum = probe.ctx.tokenMeter.estimateMessage(minimumFactsMessage(probe.canvas.state.id))
    const exact = await setup(undefined, { overviewTokenLimit: minimum })
    const exactDecision = await step(exact.ctx, exact.agent, [user('exact budget')])
    const fact = factsMessage(messagesOf(exactDecision))!

    expect(exact.ctx.tokenMeter.estimateMessage(fact)).toBe(minimum)

    const below = await setup(undefined, { overviewTokenLimit: minimum - 1 })
    await expect(step(below.ctx, below.agent, [user('below minimum')]))
      .rejects.toMatchObject({ code: 'HUA_FACTS_BUDGET_UNSATISFIABLE' })
  })

  it('surfaces token estimation failures as request errors', async () => {
    const { ctx, agent } = await setup()
    const failure = new Error('token meter unavailable')
    vi.spyOn(ctx.tokenMeter, 'estimateMessage').mockImplementation(() => { throw failure })

    await expect(step(ctx, agent, [user('estimate this')])).rejects.toBe(failure)
    expect(eventsOf(agent.session, 'hua/facts-read-failed')).toHaveLength(0)
    expect(eventsOf(agent.session, 'hua/facts-injected')).toHaveLength(0)
  })

  it('includes other sessions but filters own and plan origins', async () => {
    const { ctx, agent, canvas } = await setup()
    const service = ctx.huaFacts
    const nodeId = newNodeId()
    canvas.state.changes = [
      { seq: 2, origin: { author: 'agent', sessionId: 's', callId: 'c' }, kind: 'node_added' },
      { seq: 3, origin: { author: 'plan', planRunId: 'p' }, kind: 'node_removed' },
      { seq: 4, origin: { author: 'person', clientId: 'p' }, kind: 'field_changed', nodeId, field: 'title', summary: 'draft' },
      { seq: 5, origin: { author: 'person', clientId: 'p' }, kind: 'field_changed', nodeId, field: 'title', summary: 'final' },
      { seq: 6, origin: { author: 'person', clientId: 'p' }, kind: 'edge_changed' },
    ]
    const result = await service.changes(agent.session.id, 1)
    expect(result.changes.map(change => change.seq)).toEqual([2, 5, 6])
    expect(result.changes[1]?.summary).toBe('final')
  })
})
